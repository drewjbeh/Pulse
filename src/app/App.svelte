<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { ANALYSIS_SAMPLE_RATE } from '../core/analysis/engine'
  import { defaultAccent, METER_CONFIDENCE_MIN } from '../core/analysis/post/build'
  import { retrackAtTempo } from '../core/analysis/post/hint'
  import {
    addBeat,
    deleteBeat,
    mergeReanalysis,
    moveBeat,
    setMode,
    type Range,
  } from '../core/beatmap/edit'
  import { EditHistory } from '../core/beatmap/history'
  import { bpmAtSpeed, MAX_SPEED, MIN_SPEED, stepSpeed } from '../core/beatmap/timing'
  import type { BeatMap, ClickSound, PracticeSettings, TempoMode } from '../core/beatmap/types'
  import { clickEvents, playedBeats } from '../core/click/events'
  import type { DecodedSong } from '../core/decode/sink'
  import { computePeaks, type Peaks } from '../core/waveform/peaks'
  import { beatsExport } from '../core/export/beats-json'
  import { exportName, fileName, isAudio } from '../core/export/file-name'
  import { audacityLabels, beatsCsv } from '../core/export/markers'
  import { encodeMidi } from '../core/export/midi'
  import {
    EXPORT_DEFAULTS,
    exportRate,
    exportSpeed,
    planExport,
    type ExportOptions,
  } from '../core/export/plan'
  import {
    loopFrom,
    loopLength,
    loopPoints,
    snapLoop,
    startPlan,
    type LoopRegion,
  } from '../core/practice/loop'
  import { Autosave } from '../core/session/autosave'
  import {
    sessionRecords,
    type SessionAnalysis,
    type SessionSummary,
    type SongSettings,
    type StorageUse,
  } from '../core/session/session'
  import { formatTime } from '../core/waveform/view'
  import EditPanel from './editor/EditPanel.svelte'
  import Waveform from './editor/Waveform.svelte'
  import { reloadWithUpdate, updateReady } from '../platform/service-worker'
  import { AnalysisClient } from './analysis-client'
  import type { ReanalyzeOptions } from './editor/types'
  import { releaseEngine, takeEngine, warmEngine } from './engine-warmup'
  import { collectDiagnostics, type DiagnosticGroup } from './diagnostics'
  import { renderAudio } from './export-client'
  import ExportPanel from './ExportPanel.svelte'
  import { importAudio } from './import'
  import { Player } from './player'
  import { chooseTarget } from './save'
  import SessionList from './sessions/SessionList.svelte'
  import { onBack } from '../platform/back'
  import { ownFile } from '../platform/picked-file'
  import {
    deleteSession,
    describeFile,
    dropDraft,
    findSession,
    holdSong,
    keepDraft,
    keepStorage,
    listSessions,
    loadSession,
    readAudio,
    renameSession,
    saveSession,
    storageUse,
    storeAudio,
  } from './sessions/store'

  /** A mastered song is loud: the click has to stand out against it. */
  const DEFAULT_MUSIC_DB = -3
  const DEFAULT_CLICK_DB = 0

  type Stage =
    | { kind: 'idle' }
    | { kind: 'closing' }
    | { kind: 'decoding'; name: string; progress: number | null }
    | { kind: 'analyzing'; name: string }
    | { kind: 'ready' }
    | { kind: 'error'; message: string }

  let stage = $state<Stage>({ kind: 'idle' })
  /** A song is being opened or closed: nothing else may start. */
  const busy = $derived(
    stage.kind === 'closing' || stage.kind === 'decoding' || stage.kind === 'analyzing',
  )
  let groups = $state<DiagnosticGroup[] | null>(null)
  let diagnosticsFailure = $state<string | null>(null)
  let dragging = $state(false)

  // The open song.
  let title = $state('')
  let format = $state('')
  let song = $state.raw<DecodedSong | null>(null)
  let beatMap = $state.raw<BeatMap | null>(null)
  let peaks = $state.raw<Peaks | null>(null)
  let player = $state.raw<Player | null>(null)
  let playing = $state(false)
  let position = $state(0)

  // Editing (SPEC §4.3): every change is one step of the history; beatMap is its current map.
  let history = $state.raw<EditHistory | null>(null)
  let historyStep = $state(0) // bumped on each change, for the undo and redo buttons
  let selection = $state.raw<Range | null>(null)
  let selectedBeat = $state<number | null>(null)
  // What a touch on the waveform does: move the playhead (beats can't be grabbed by mistake),
  // edit beats (Follow mode) or select a range.
  let touch = $state<'playhead' | 'beats' | 'select'>('playhead')
  // Beats are edited in Follow mode only: in Fixed mode (also after an undo) a touch moves the playhead.
  const touchNow = $derived(touch === 'beats' && beatMap?.mode !== 'follow' ? 'playhead' : touch)
  let editMessage = $state<string | null>(null)
  // Re-analysis (FR-E3, FR-A6) decodes the file again: it is kept while the song is open.
  let sourceFile = $state.raw<File | null>(null)
  // The engine's output of the latest analysis: with Beat This!'s frame activations (about
  // 0.6 KB per second of audio), a tempo chip re-tracks without running the model again.
  let analyzed: SessionAnalysis | null = null
  let reanalysis: AnalysisClient | null = null
  let reanalyzing = $state<string | null>(null)
  let reanalyzeMessage = $state<string | null>(null)

  // Click and mix settings.
  let accent = $state(true)
  let subdivision = $state<1 | 2 | 3 | 4>(1)
  let sound = $state<ClickSound>('woodblock')
  let musicDb = $state(DEFAULT_MUSIC_DB)
  let clickDb = $state(DEFAULT_CLICK_DB)
  let exportOptions = $state<ExportOptions>({ ...EXPORT_DEFAULTS })
  // Practice (SPEC §4.4). The chosen region is kept as it is; what plays is snapped to the bars.
  let speed = $state(1)
  let countInBars = $state<PracticeSettings['countInBars']>(0)
  let loopRegion = $state.raw<LoopRegion | null>(null)
  let loopOn = $state(false)
  let playMessage = $state<string | null>(null)
  /** The export that runs, for the open song. */
  let exporting = $state<{ progress: number; abort: AbortController } | null>(null)
  let exportMessage = $state<{ text: string; warn: boolean } | null>(null)

  // Saved songs (SPEC §4.7): the home screen's list, and the open song's session. Every change of
  // the open song is saved a moment later, or at once when the page is hidden or closed.
  let sessions = $state.raw<SessionSummary[]>([])
  let storage = $state.raw<StorageUse | null>(null)
  let homeMessage = $state<{ text: string; warn: boolean } | null>(null)
  let session = $state.raw<SessionSummary | null>(null)
  let autosave: Autosave | null = null
  let saved = $state(false)
  let saveMessage = $state<string | null>(null) // why saving fails; null: it doesn't
  let audioMessage = $state<string | null>(null)
  let copying = $state.raw<string[]>([]) // songs whose audio is being copied, by id
  // What the user wanted to do when the open song couldn't be saved.
  let leaving = $state.raw<(() => Promise<void>) | null>(null)
  let releaseHold: (() => void) | null = null

  const levels = { downbeat: 0, beat: -4, subdivision: -10 }

  const played = $derived(beatMap ? playedBeats(beatMap) : [])
  const events = $derived(clickEvents(played, { subdivision, accentDownbeat: accent }))
  const undoState = $derived.by(() => {
    void historyStep
    return {
      undo: history?.canUndo ? history.undoLabel : null,
      redo: history?.canRedo ? history.redoLabel : null,
    }
  })
  const meterLabel = $derived.by(() => {
    const meter = beatMap?.sections[0]?.meter
    return meter ? `${meter.num}/${meter.den}` : 'beats only'
  })

  $effect(() => player?.setClick({ events, sound, levels }))
  $effect(() => player?.setVolumes(musicDb, clickDb))

  const points = $derived(
    song && beatMap ? loopPoints(beatMap, played, song.frames / song.sourceRate) : [],
  )
  const loop = $derived(loopRegion && snapLoop(points, loopRegion))
  const beatsOnly = $derived(played.every((beat) => beat.barPos === null))

  $effect(() => {
    if (!player || player.setPractice({ speed, loop: loopOn ? loop : null })) return
    // Changed during the count-in: count in again, at the new speed.
    untrack(() => void play())
  })

  // The playhead follows playback.
  $effect(() => {
    if (!playing || !player) return
    const current = player
    let frame = requestAnimationFrame(function tick() {
      position = current.position
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  })

  /** Never empty: Chrome's own error for a full disk has no message. */
  function messageOf(error: unknown): string {
    if (!(error instanceof Error)) return String(error)
    if (error.name === 'QuotaExceededError') return 'not enough storage'
    return error.message || error.name || 'unknown error'
  }
  /** The same, to go inside a sentence. */
  const reasonOf = (error: unknown) => messageOf(error).replace(/\.+$/, '')

  const settings = (): SongSettings => ({
    click: { sound, levels, subdivision, accentDownbeat: accent },
    export: { ...exportOptions, musicGainDb: musicDb, clickGainDb: clickDb },
    practice: { ...(loopRegion && { loop: loopRegion }), loopOn, speed, countInBars },
  })

  $effect(() => {
    if (!session || !beatMap) return
    settings() // read here, so that changing one of them saves too
    autosave?.changed()
  })

  /** Whether any edit was made (or undone) since the song was opened. */
  const editedNow = () => Boolean(history?.canUndo || history?.canRedo)

  /**
   * Starts saving the open song. `file` is kept as the song's audio copy once the song itself is
   * saved, unless there is a copy already (null). `unsure`: whether the song had a session couldn't
   * be read, so that is checked before a second one is made.
   */
  function startSaving(summary: SessionSummary, file: File | null, unsure = false) {
    let check = unsure
    const write = async () => {
      if (!session || !history) return
      if (check) {
        if (await findSession(summary.file.fingerprint))
          throw new Error(
            'it has older saved edits that could not be read when it was opened; open it again from All songs',
          )
        check = false
      }
      const { summary: row, body } = sessionRecords(session, history, settings())
      await saveSession(row, body, analyzed)
    }
    const report = (error: unknown) => {
      saveMessage = error === null ? null : reasonOf(error)
      if (error !== null) return
      leaving = null
      dropDraft(summary.id)
      if (saved) return
      saved = true
      void keepStorage()
      const audio = file
      file = null // the copy takes its place: don't hold on to it
      if (audio) void keepAudio(summary, audio)
    }
    autosave = new Autosave(write, report)
    keepUnsaved = () => {
      if (check || !autosave?.pending || !session || !history) return
      keepDraft(sessionRecords(session, history, settings()))
      void autosave.flush()
    }
    session = summary // the effect above now saves it
  }

  /** The page is hidden or closes: keeps what isn't saved yet, whatever becomes of the page. */
  let keepUnsaved = () => {}

  /** Saves the open song; false if that failed and edits would be lost. */
  async function allSaved(): Promise<boolean> {
    if (!autosave) return saveMessage === null || !editedNow()
    await tick() // a change made just now
    return (await autosave.flush()) || (await autosave.flush()) || !editedNow()
  }

  async function refreshList() {
    try {
      sessions = await listSessions()
    } catch (error) {
      homeMessage = { text: `Songs can't be saved here: ${reasonOf(error)}`, warn: true }
    }
    storage = await storageUse()
  }

  async function keepAudio(summary: SessionSummary, file: File) {
    const { id } = summary
    copying = [...copying, id]
    try {
      await storeAudio(id, file)
      if (session?.id === id) {
        session = { ...session, audio: true }
        audioMessage = null
        // From here on the copy is used: the user may delete or move the file.
        const copy = await readAudio(session)
        if (copy && session?.id === id) sourceFile = copy
      }
    } catch (error) {
      if (session?.id === id) audioMessage = reasonOf(error)
      else await refreshList() // the list may be from before this song
      if (session?.id !== id && sessions.some((row) => row.id === id))
        homeMessage = {
          text: `The audio of “${summary.title}” wasn't saved: ${reasonOf(error)}. To come back to this song, open its file again.`,
          warn: true,
        }
    } finally {
      if (session?.id !== id) await refreshList()
      copying = copying.filter((other) => other !== id)
    }
  }

  /** Changes a song on the home screen, unless it is open in another tab. */
  async function changeSong(target: SessionSummary, done: string, action: () => Promise<unknown>) {
    try {
      const release = await holdSong(target.file.fingerprint)
      if (!release) throw new Error('it is open in another tab')
      await action().finally(release)
      homeMessage = { text: done, warn: false }
    } catch (error) {
      homeMessage = { text: `“${target.title}” wasn't changed: ${reasonOf(error)}`, warn: true }
    }
    await refreshList()
  }

  const renameSong = (target: SessionSummary, to: string) =>
    changeSong(target, `Renamed to “${to}”`, () => renameSession(target.id, to))

  async function deleteSong(target: SessionSummary) {
    await changeSong(target, `Deleted “${target.title}”`, () => deleteSession(target.id))
    await focusOn('songs-title', 'open-file')
  }

  /** Moves the focus to the first of these elements that exists, if what had it is gone. */
  async function focusOn(...ids: string[]) {
    await tick()
    if (document.activeElement && document.activeElement !== document.body) return
    for (const id of ids) {
      const element = document.getElementById(id)
      if (element) return element.focus()
    }
  }

  function edit(label: string, command: (map: BeatMap) => BeatMap) {
    if (!history || busy) return
    editMessage = null
    try {
      beatMap = history.apply(label, command)
      historyStep++
    } catch (error) {
      editMessage = error instanceof Error ? error.message : String(error)
    }
  }

  function undo() {
    if (!history?.canUndo || busy) return
    beatMap = history.undo()
    historyStep++
    selectedBeat = null
  }

  function redo() {
    if (!history?.canRedo || busy) return
    beatMap = history.redo()
    historyStep++
    selectedBeat = null
  }

  function chooseMode(mode: TempoMode) {
    edit(mode === 'fixed' ? 'Fixed grid' : 'Follow', (m) => setMode(m, mode))
    selectedBeat = null
    if (mode === 'fixed' && touch === 'beats') touch = 'playhead'
  }

  const engineName = (id: string) =>
    id.startsWith('beatthis') ? 'Beat This!' : `Essentia ${id.replace('essentia-', '')}`

  /**
   * Re-analyzes the open song (FR-E3): decodes only the analysis copy again (the playback copy
   * stays as it is), runs the chosen engine with the tap-tempo hint if one is given (FR-A6), and
   * applies the result as one undo step, keeping edited beats if asked (FR-E6).
   */
  async function reanalyze({ method, tempoHint, keepEdits }: ReanalyzeOptions) {
    if (!sourceFile || !history || reanalyzing || busy) return
    if (exporting) {
      // Both at once would take a long song over NFR-6.
      reanalyzeMessage = 'An export is running: wait for it or cancel it first.'
      return
    }
    const file = sourceFile
    reanalyzeMessage = null
    reanalyzing = 'Decoding …'
    // Playback pauses: its float buffer would push a long song over NFR-6 (Player.releaseAudio).
    player?.releaseAudio()
    playing = false
    const started = performance.now()
    const client = new AnalysisClient()
    reanalysis = client
    const current = () => reanalysis === client // the song wasn't closed meanwhile
    const ready = client.load(method).catch(() => undefined) // a failed load shows in analyze
    try {
      const imported = await importAudio(file, { analysisOnly: true })
      if (!current()) return
      reanalyzing = 'Detecting beats …'
      await ready
      if (!current()) return
      const result = await client.analyze(imported.song.analysis, {
        method,
        ...(tempoHint && { tempoHint }),
        sourceSampleRate: imported.song.sourceRate,
        durationSec: imported.durationSec,
      })
      if (!current()) return
      if (!result.beatMap.beats.length) throw new Error('no beat was found')
      const fresh = result.beatMap
      const id = analyzed?.id ?? session?.id
      if (id && peaks) analyzed = { id, engine: result.engine, raw: result.raw, peaks }
      const hint = tempoHint ? `, hint ${tempoHint} BPM` : ''
      edit(`Re-analyze (${engineName(result.engine)}${hint})`, (m) =>
        mergeReanalysis(keepEdits ? m : { ...m, beats: [] }, fresh),
      )
      selectedBeat = null
      const seconds = ((performance.now() - started) / 1000).toFixed(1)
      reanalyzeMessage = `Re-analyzed with ${engineName(result.engine)} in ${seconds} s: ${fresh.globalBpm.toFixed(1)} BPM. Undo goes back.`
    } catch (error) {
      if (current()) reanalyzeMessage = `Re-analysis failed: ${messageOf(error)}`
    } finally {
      client.dispose()
      if (current()) {
        reanalysis = null
        reanalyzing = null
      }
    }
  }

  /**
   * A ×2/3 or ×3/2 tempo chip (FR-E3): the latest analysis post-processed again with the chip as
   * the hint, as one undo step that keeps edited beats, the nudge and the mode (FR-E6). Null
   * without Beat This!'s activations, or when the map is from another engine (an undone
   * re-analysis): the chip then sets a Fixed grid.
   */
  function retrackTempo(map: BeatMap, bpm: number): BeatMap | null {
    if (analyzed?.engine !== map.engine) return null
    const fresh = retrackAtTempo(analyzed.raw, map, bpm)
    return fresh && mergeReanalysis(map, fresh)
  }

  /** Display time (nudge included) to the time of the tracked beat. */
  const trackedTime = (t: number) => t - (beatMap?.offsetMs ?? 0) / 1000

  function seek(t: number) {
    player?.seek(t)
    position = player?.position ?? t
  }

  /** Turns the loop on or off: first the selection, then the last loop, then 4 bars from here. */
  function toggleLoop() {
    if (loopOn) loopOn = false
    else setLoop(selection ? { start: selection[0], end: selection[1] } : loopRegion)
  }

  function setLoop(region: LoopRegion | null) {
    loopRegion = region ?? loopFrom(points, position)
    loopOn = loopRegion !== null
    if (loopOn) selection = null
  }

  const changeSpeed = (steps: number) => (speed = stepSpeed(speed, steps))

  function shortcut(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null
    const field = target?.closest('input, select, textarea')
    const type = field instanceof HTMLInputElement ? field.type : null
    // Sliders, checkboxes and radio buttons take no text.
    if (busy || (field && !['range', 'checkbox', 'radio'].includes(type ?? ''))) return
    const mod = event.ctrlKey || event.metaKey
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
    } else if (mod && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      redo()
    } else if (mod || event.altKey || !player) {
      return
    } else if (event.key === ' ' && !target?.closest('button') && (!field || type === 'range')) {
      event.preventDefault()
      void toggle()
    } else if (event.key.toLowerCase() === 'l' && !event.repeat) toggleLoop()
    else if (event.key === ',') changeSpeed(-1)
    else if (event.key === '.') changeSpeed(1)
  }

  onMount(() => {
    collectDiagnostics()
      .then((result) => (groups = result))
      .catch(
        (error: unknown) =>
          (diagnosticsFailure = error instanceof Error ? error.message : String(error)),
      )
    void refreshList().then(warmForNew)
    const offBack = onBack(() => {
      if (stage.kind === 'ready') void goHome()
      return stage.kind === 'ready' || stage.kind === 'closing'
    })
    return () => {
      offBack()
      releaseEngine()
      void player?.close()
    }
  })

  /**
   * Without songs in the list the next thing is picking a file. Otherwise it may be a saved song,
   * which needs the memory and not the engine: that one loads when the user reaches for a file.
   */
  function warmForNew() {
    if (stage.kind === 'idle' && !sessions.length) warmEngine()
  }

  /**
   * Closes the open song, then goes on with `next`. If the song's edits can't be saved it stays
   * open, and the user decides (`leaving`).
   */
  async function leaveSong(next: () => Promise<void>, discard = false) {
    if (busy) return
    const before = stage
    stage = { kind: 'closing' }
    try {
      if (!discard && !(await allSaved())) {
        leaving = next
        stage = before
        return
      }
      if (discard && session) dropDraft(session.id)
      await closeSong()
      await next()
    } catch (error) {
      failed(error)
    }
  }

  async function closeSong() {
    autosave?.stop()
    autosave = null
    keepUnsaved = () => {} // it holds on to the song
    session = null
    reanalysis?.dispose()
    reanalysis = null
    reanalyzing = null
    const closing = player
    player = null
    playing = false
    song = null
    beatMap = null
    peaks = null
    history = null
    selection = null
    selectedBeat = null
    position = 0
    speed = 1
    countInBars = 0
    loopRegion = null
    loopOn = false
    playMessage = null
    editMessage = null
    exporting?.abort.abort(new Error('the song was closed'))
    exporting = null
    exportMessage = null
    // The kind of file is a habit; what goes into it belongs to the song.
    exportOptions = { ...exportOptions, range: 'full', applySpeed: null, countInBars: 0 }
    reanalyzeMessage = null
    saved = false
    saveMessage = null
    audioMessage = null
    leaving = null
    homeMessage = null
    sourceFile = null
    analyzed = null
    releaseHold?.()
    releaseHold = null
    await closing?.close()
  }

  /** Back to the home screen. */
  const goHome = () =>
    leaveSong(async () => {
      stage = { kind: 'idle' }
      await refreshList()
      warmForNew()
      await focusOn('songs-title', 'open-file')
    })

  const onProgress = (decoded: number, total: number | null) => {
    if (stage.kind === 'decoding') stage = { ...stage, progress: total ? decoded / total : null }
  }

  function startPlayer(imported: DecodedSong) {
    song = imported
    const next = new Player(imported)
    next.onEnded = () => {
      playing = false
      position = 0
    }
    next.onFailed = (message) => {
      playing = false
      position = next.position
      playMessage = `Playback stopped: ${message}`
    }
    player = next
  }

  function failed(error: unknown) {
    releaseHold?.()
    releaseHold = null
    stage = { kind: 'error', message: messageOf(error) }
    void refreshList().then(() => focusOn('songs-title', 'open-file'))
  }

  /** Claims the song for this tab until it is closed. */
  async function hold(fingerprint: string, name: string) {
    releaseHold = await holdSong(fingerprint)
    if (!releaseHold) throw new Error(`“${name}” is already open in another tab.`)
  }

  const open = (file: File) => leaveSong(() => openFile(file))

  /** Opens a file: a song Pulse knows continues where it was, a new one is analyzed. */
  async function openFile(picked: File) {
    stage = { kind: 'decoding', name: picked.name, progress: null }
    const file = await ownFile(picked)
    const identity = await describeFile(file).catch(() => null) // unreadable: the import says why
    let unsure = false
    if (identity) {
      await hold(identity.fingerprint, file.name)
      const find = () => findSession(identity.fingerprint)
      const known = await find()
        .catch(find) // a lost connection is opened again
        .catch(() => {
          unsure = true
          return null
        })
      if (known) return resume(known, file)
    }
    sourceFile = file
    title = file.name.replace(/\.[^.]+$/, '')
    // The engine warmed up when the app opened or the user reached for a file (engine-warmup.ts);
    // if not, it loads now, while the song decodes.
    const { client: analysis, ready: engineReady } = takeEngine()
    try {
      const imported = await importAudio(file, { onProgress })
      const channels = imported.song.sourceChannels === 1 ? 'mono' : 'stereo'
      format = `${imported.format}, ${(imported.song.sourceRate / 1000).toFixed(1)} kHz, ${channels}`
      stage = { kind: 'analyzing', name: file.name }
      await engineReady
      let map: BeatMap
      try {
        // The analysis copy moves to the worker; playback keeps its own copy.
        const result = await analysis.analyze(imported.song.analysis, {
          sourceSampleRate: imported.song.sourceRate,
          durationSec: imported.durationSec,
        })
        map = result.beatMap
        peaks = result.peaks
        analyzed = {
          id: crypto.randomUUID(),
          engine: result.engine,
          raw: result.raw,
          peaks: result.peaks,
        }
      } finally {
        analysis.dispose() // the WASM heap never shrinks: a fresh worker per song (SPEC §6.4)
      }
      history = new EditHistory(map)
      beatMap = map
      musicDb = DEFAULT_MUSIC_DB // not the levels of the song that was open before
      clickDb = DEFAULT_CLICK_DB
      accent = defaultAccent(map) // FR-C5: on only when meter and downbeat are both clear
      if (!map.beats.length) throw new Error('No beat was found in this song.')
      startPlayer(imported.song)
      stage = { kind: 'ready' }
      if (!identity) {
        saveMessage = 'the file could not be read again'
        return
      }
      const now = Date.now()
      startSaving(
        {
          id: analyzed.id,
          title,
          file: identity,
          format,
          durationSec: imported.durationSec,
          audio: false,
          createdAt: now,
          openedAt: now,
          bpm: 0, // these two come from the beat map with each save
          meter: null,
        },
        file,
        unsure,
      )
    } catch (error) {
      failed(error)
    } finally {
      analysis.dispose() // also when decoding failed: the engine's memory goes with the worker
    }
  }

  const openSaved = (row: SessionSummary) =>
    leaveSong(async () => {
      stage = { kind: 'decoding', name: row.title, progress: null }
      await hold(row.file.fingerprint, row.title)
      await resume(row, null)
      await focusOn('song-title')
    })

  /**
   * Continues a saved song, from `file` if it was just opened, else from Pulse's copy. Only the
   * audio is decoded again; the analysis comes from the session.
   */
  async function resume({ id, title: name }: SessionSummary, file: File | null) {
    releaseEngine() // not needed: its memory goes to the song
    const stored = await loadSession(id)
    if (!stored) throw new Error(`“${name}” can't be read. Delete it and open its file again.`)
    const { summary, body } = stored
    const copy = await readAudio(summary)
    const audio = file ?? copy
    if (!audio)
      throw new Error(
        `Pulse has no copy of this song's audio. Open the file “${summary.file.name}” again: your edits are kept.`,
      )
    const imported = await importAudio(audio, { onProgress })
    sourceFile = copy ?? audio // the file may be deleted while the song is open
    title = summary.title
    format = summary.format
    analyzed = stored.analysis
    // Without the analysis record the edits are still good: only the tempo chips can't re-track.
    peaks = analyzed?.peaks ?? computePeaks(imported.song.analysis, ANALYSIS_SAMPLE_RATE)
    sound = body.click.sound
    subdivision = body.click.subdivision
    accent = body.click.accentDownbeat
    const { musicGainDb, clickGainDb, ...options } = body.export
    musicDb = musicGainDb
    clickDb = clickGainDb
    exportOptions = { ...EXPORT_DEFAULTS, ...options }
    const { practice } = body
    speed = stepSpeed(practice?.speed ?? 1, 0)
    countInBars = practice?.countInBars ?? 0
    loopRegion = practice?.loop ?? null
    loopOn = practice?.loopOn ?? false
    history = new EditHistory(body.beatMap, { original: body.original, steps: body.edits })
    beatMap = body.beatMap
    startPlayer(imported.song)
    stage = { kind: 'ready' }
    startSaving(
      {
        ...summary,
        // The file may have been renamed since.
        file: { ...summary.file, name: audio.name, type: audio.type },
        audio: copy !== null,
        openedAt: Date.now(),
      },
      copy ? null : audio,
    )
  }

  function picked(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = '' // so picking the same file again reopens it
    if (file) void open(file)
  }

  function dropped(event: DragEvent) {
    event.preventDefault()
    dragging = false
    const file = event.dataTransfer?.files[0]
    if (file) void open(file)
  }

  async function toggle() {
    if (!player || reanalyzing || busy) return
    if (!player.playing) return play()
    player.stop()
    playing = false
    position = player.position
  }

  async function play() {
    if (!player) return
    const current = player
    playMessage = null
    try {
      await current.play((from) =>
        beatMap
          ? startPlan(from, { countInBars }, loopOn ? loop : null, beatMap, played, accent)
          : { from, countIn: [] },
      )
    } catch (error) {
      if (player === current) playMessage = `This song can't be played: ${messageOf(error)}`
    }
    if (player !== current) return
    playing = current.playing
    position = current.position
  }

  /** Exports what the panel says (SPEC §4.6): where to first, then the file. */
  async function exportSong() {
    if (!song || !beatMap || exporting || reanalyzing || busy) return
    // The export is of this moment, whatever changes while it runs.
    const exported = song
    const options = { ...exportOptions }
    const { format, mode } = options
    const used = exportSpeed(options.applySpeed, speed)
    const range = options.range === 'loop' ? loop : null
    const rate = exported.sourceRate
    const plan = planExport({
      map: beatMap,
      played,
      clicks: events,
      accentDownbeat: accent,
      rate,
      songFrames: exported.frames,
      loop: range,
      speed: used,
      countInBars: options.countInBars,
    })
    const mix = {
      mode,
      splitClickSide: options.splitClickSide,
      musicGainDb: musicDb,
      clickGainDb: clickDb,
      levels,
    }
    const usedSound = sound
    const name = exportName(title, options, { loop: range !== null, speed: used })
    const render = async (signal: AbortSignal): Promise<Blob> => {
      if (isAudio(format)) {
        const request = {
          plan,
          playback: mode === 'click' ? [] : exported.playback,
          sound: usedSound,
          mix,
          format,
          mp3Kbps: options.mp3Kbps,
          rate: exportRate(options, rate),
        }
        const onProgress = (done: number) => exporting && (exporting.progress = done)
        return renderAudio(request, { signal, onProgress })
      }
      if (format === 'csv') return new Blob([beatsCsv(plan.beats)], { type: 'text/csv' })
      if (format === 'audacity') return new Blob([audacityLabels(plan.beats)])
      const midi = encodeMidi({
        title,
        beats: [...plan.countIn, ...plan.beats],
        closing: plan.closing,
        clicks: plan.clicks,
        durationSec: plan.frames / rate,
        sound: usedSound,
        levels,
      })
      return new Blob([midi], { type: 'audio/midi' })
    }
    await saveExport(name, render)
  }

  /**
   * The beat map as JSON (FR-X3), with the clicks as played, what the analysis found and the
   * edits since: the ground truth for gate B (plan M3).
   */
  async function exportBeats() {
    if (!history || !sourceFile || exporting) return
    const data = beatsExport(
      {
        title,
        fileName: session?.file.name ?? sourceFile.name,
        fingerprint: session?.file.fingerprint,
      },
      history,
      new Date(),
    )
    const text = JSON.stringify(data, null, 1)
    await saveExport(
      fileName(title, ' – beats.json'),
      async () => new Blob([text], { type: 'application/json' }),
    )
  }

  /**
   * Asks where to save `name`, then makes the file and saves it. Closing the song or Cancel ends
   * it; what happened is said where the user is by then.
   */
  async function saveExport(name: string, render: (signal: AbortSignal) => Promise<Blob>) {
    const abort = new AbortController()
    const { signal } = abort
    const from = song
    const say = (text: string, warn = false) => {
      if (song === from) exportMessage = { text, warn }
      else homeMessage = { text, warn }
    }
    exporting = { progress: 0, abort }
    exportMessage = null
    try {
      const target = await chooseTarget(name)
      if (!target) return
      try {
        const file = await render(signal)
        signal.throwIfAborted()
        if (await target.save(file, signal)) say(`Exported “${name}” (${size(file.size)}).`)
        else say('The share sheet was closed.')
      } catch (error) {
        const removed = (await target.discard()) ? ' The empty file was removed.' : ''
        if (signal.reason === CANCELLED) say(`Export cancelled.${removed}`)
        else say(`Exporting “${name}” failed: ${reasonOf(error)}.${removed}`, true)
      }
    } catch (error) {
      say(`Exporting “${name}” failed: ${reasonOf(error)}.`, true) // no dialog
    } finally {
      // Not the export of a song opened since.
      if (exporting?.abort === abort) exporting = null
    }
  }

  const CANCELLED = new Error('cancelled')
  const size = (bytes: number) =>
    bytes < 1e5 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`

  /** Reloads into the new version, unless that would lose edits: the page then says so. */
  async function updateApp() {
    if (await allSaved()) await reloadWithUpdate()
    else leaving = reloadWithUpdate
  }

  /** Closing the page with edits that can't be saved, or during an export: the browser asks first. */
  function beforeUnload(event: BeforeUnloadEvent) {
    if (exporting || (saveMessage !== null && editedNow())) event.preventDefault()
  }

  const percent = $derived(Math.round(speed * 100))

  const minutes = (sec: number) =>
    `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`
</script>

<!-- The live region is always in the DOM so screen readers announce content added to it. -->
<div class="update" class:visible={$updateReady} role="status">
  {#if $updateReady}
    A new version of Pulse is ready.
    <button type="button" onclick={() => void updateApp()} disabled={exporting !== null}>
      Reload
    </button>
  {/if}
</div>

<svelte:window
  onkeydown={shortcut}
  onpagehide={() => keepUnsaved()}
  onbeforeunload={beforeUnload}
/>
<svelte:document
  onvisibilitychange={() => {
    if (document.visibilityState === 'hidden') keepUnsaved()
  }}
/>

<main
  ondragover={(event) => {
    event.preventDefault()
    dragging = true
  }}
  ondragenter={() => warmEngine()}
  ondragleave={() => (dragging = false)}
  ondrop={dropped}
  class:dragging
>
  <header>
    <img src="/pulse.svg" alt="" width="48" height="48" />
    <div>
      <h1>Pulse</h1>
      <p class="tagline">Smart metronome: finds the beat in a song and builds a click track.</p>
    </div>
  </header>

  <section class="open">
    <!-- Not on focus: that comes back by itself with the window, after the picker is cancelled. -->
    <label class="button" onpointerdown={() => warmEngine()}>
      Open audio file
      <input
        id="open-file"
        type="file"
        accept="audio/*,.mp3,.m4a,.aac,.wav,.aif,.aiff,.aifc,.flac,.ogg,.opus,.webm"
        onchange={picked}
        onkeydown={(event) => (event.key === 'Enter' || event.key === ' ') && warmEngine()}
        oncancel={() => (stage.kind !== 'idle' || sessions.length) && releaseEngine()}
        disabled={busy}
      />
    </label>
    <p class="hint">
      Or drop a file here. WAV, AIFF, MP3, M4A, FLAC, Ogg Vorbis or Opus, up to 15 minutes.
    </p>
  </section>

  <p class="stage" role="status" aria-live="polite">
    {#if stage.kind === 'decoding'}
      Decoding {stage.name}{stage.progress !== null
        ? ` … ${Math.round(stage.progress * 100)}%`
        : ' …'}
    {:else if stage.kind === 'analyzing'}
      Detecting beats and bars in {stage.name} …
    {:else if stage.kind === 'closing'}
      Saving …
    {:else if stage.kind === 'error'}
      <span class="warn">{stage.message}</span>
    {/if}
  </p>

  <!-- Always in the DOM, like the update notice: it announces what is put into it. -->
  <p class={homeMessage?.warn ? 'warn' : 'hint'} role="status">{homeMessage?.text ?? ''}</p>
  {#if stage.kind === 'idle' || stage.kind === 'error'}
    {#if sessions.length}
      <SessionList
        {sessions}
        {storage}
        {copying}
        onopen={(saved) => void openSaved(saved)}
        onrename={(saved, to) => void renameSong(saved, to)}
        ondelete={(saved) => void deleteSong(saved)}
      />
    {/if}
  {/if}

  <!-- Still shown while it is being saved and closed: it stays if that fails. -->
  {#if (stage.kind === 'ready' || stage.kind === 'closing') && beatMap && player}
    <section class="song" aria-labelledby="song-title">
      <div class="heading">
        <h2 id="song-title" tabindex="-1">{title}</h2>
        <button type="button" class="ghost" onclick={() => void goHome()}>All songs</button>
      </div>
      <p class="hint">{format}, {minutes(player.duration)}</p>
      {#if saveMessage !== null}
        <div class="warn" role="alert">
          <p>
            Your edits aren't being saved: {saveMessage}. Pulse keeps trying. Export the beats
            (JSON) to keep them.
          </p>
          {#if leaving}
            <button
              type="button"
              class="ghost"
              onclick={() => leaving && void leaveSong(leaving, true)}
            >
              Leave without saving
            </button>
          {/if}
        </div>
      {:else}
        <p class={audioMessage ? 'warn' : 'hint'} role="status">
          {#if audioMessage}
            Your edits are saved, but not the audio: {audioMessage}. To come back to this song, open
            its file again.
          {:else}
            {saved ? 'Saved on this device' : 'Saving …'}
          {/if}
        </p>
      {/if}
      <dl class="readout">
        <dt>Tempo</dt>
        <dd>
          {beatMap.globalBpm.toFixed(1)} BPM{beatMap.mode === 'fixed' && beatMap.sections.length > 1
            ? ` (${beatMap.sections.length} tempo sections)`
            : ''}
          {#if speed !== 1}
            <span class="hint">
              ({bpmAtSpeed(beatMap.globalBpm, speed).toFixed(1)} BPM at {percent}%)
            </span>
          {/if}
        </dd>
        <dt>Meter</dt>
        <dd>
          {meterLabel}
          <span class="hint">
            {beatMap.sections[0]?.meter && beatMap.phaseConfidence < METER_CONFIDENCE_MIN
              ? '(downbeat uncertain: accent off; shift it if beat 1 is elsewhere)'
              : `(confidence ${Math.round(Math.min(beatMap.meterConfidence, beatMap.phaseConfidence) * 100)}%)`}
          </span>
        </dd>
        <dt>Beats</dt>
        <dd>
          {beatMap.beats.length}
          <span class="hint">
            ({beatMap.engine === 'beatthis-small0' ? 'Beat This!' : 'Essentia'})
          </span>
        </dd>
      </dl>

      <div class="controls">
        <button type="button" class="play" onclick={toggle} disabled={reanalyzing !== null}>
          {playing ? 'Stop' : 'Play'}
        </button>
        <span class="time" aria-label="Playhead">{formatTime(position, 0.1)}</span>

        <button
          type="button"
          class="ghost toggle"
          aria-pressed={loopOn}
          disabled={!loopOn && points.length < 2}
          title="Loop on or off (L)"
          onclick={toggleLoop}
        >
          Loop
        </button>

        <div class="speed" role="group" aria-label="Speed">
          <button
            type="button"
            class="ghost"
            aria-label="5% slower"
            title="5% slower (,)"
            aria-disabled={speed <= MIN_SPEED}
            onclick={() => changeSpeed(-1)}
          >
            −5%
          </button>
          <label>
            Speed <output>{percent}%</output>
            <input
              type="range"
              min={MIN_SPEED * 100}
              max={MAX_SPEED * 100}
              step="5"
              value={percent}
              oninput={(event) => (speed = stepSpeed(event.currentTarget.valueAsNumber / 100, 0))}
            />
          </label>
          <button
            type="button"
            class="ghost"
            aria-label="5% faster"
            title="5% faster (.)"
            aria-disabled={speed >= MAX_SPEED}
            onclick={() => changeSpeed(1)}
          >
            +5%
          </button>
        </div>

        <label>
          Count-in
          <select bind:value={countInBars}>
            <option value={0}>Off</option>
            <option value={1}>{beatsOnly ? '4 beats' : '1 bar'}</option>
            <option value={2}>{beatsOnly ? '8 beats' : '2 bars'}</option>
          </select>
        </label>
      </div>
      {#if loop}
        <div class="controls">
          <p class="hint">
            Loop {loopOn ? '' : 'off: '}{formatTime(loop.start, 0.1)}–{formatTime(loop.end, 0.1)}
            ({loopLength(played, loop)})
          </p>
          <button
            type="button"
            class="ghost"
            title="Moves the loop to the playhead"
            onclick={() => setLoop(null)}
          >
            {beatsOnly ? '4 beats' : '4 bars'} from here
          </button>
        </div>
      {/if}
      {#if playMessage}<p class="warn" role="alert">{playMessage}</p>{/if}

      <div class="controls settings">
        <fieldset>
          <legend>Tempo mode</legend>
          {#each ['fixed', 'follow'] as const as option (option)}
            <label>
              <input
                type="radio"
                name="mode"
                value={option}
                checked={beatMap.mode === option}
                onchange={() => chooseMode(option)}
              />
              {option === 'fixed' ? 'Fixed grid' : 'Follow'}{beatMap.suggestedMode === option
                ? ' (suggested)'
                : ''}
            </label>
          {/each}
        </fieldset>

        <label class="switch">
          <input type="checkbox" bind:checked={accent} />
          Accent beat 1
        </label>

        <label>
          Subdivision
          <select bind:value={subdivision}>
            <option value={1}>None</option>
            <option value={2}>8ths</option>
            <option value={3}>Triplets</option>
            <option value={4}>16ths</option>
          </select>
        </label>

        <label>
          Sound
          <select bind:value={sound}>
            <option value="woodblock">Woodblock</option>
            <option value="beep">Beep</option>
            <option value="sidestick">Sidestick</option>
            <option value="cowbell">Cowbell</option>
          </select>
        </label>

        <label>
          Music {musicDb} dB
          <input type="range" min="-30" max="6" step="1" bind:value={musicDb} />
        </label>
        <label>
          Click {clickDb} dB
          <input type="range" min="-30" max="6" step="1" bind:value={clickDb} />
        </label>
      </div>

      <h3>Edit</h3>
      <div class="controls">
        <button
          type="button"
          class="ghost"
          disabled={!undoState.undo}
          onclick={undo}
          title={undoState.undo ? `Undo ${undoState.undo}` : undefined}
        >
          Undo
        </button>
        <button
          type="button"
          class="ghost"
          disabled={!undoState.redo}
          onclick={redo}
          title={undoState.redo ? `Redo ${undoState.redo}` : undefined}
        >
          Redo
        </button>
        <fieldset>
          <legend>Touch</legend>
          {#each [['playhead', 'Playhead'], ['beats', 'Edit beats'], ['select', 'Select range']] as const as [value, label] (value)}
            <label
              title={value === 'beats' && beatMap.mode !== 'follow'
                ? 'Beats are edited in Follow mode'
                : undefined}
            >
              <input
                type="radio"
                name="touch"
                {value}
                checked={touchNow === value}
                disabled={value === 'beats' && beatMap.mode !== 'follow'}
                onchange={() => {
                  touch = value
                  if (value !== 'beats') selectedBeat = null
                }}
              />
              {label}
            </label>
          {/each}
        </fieldset>
        {#if selection}
          <span class="hint">
            Selected {formatTime(selection[0], 0.1)}–{formatTime(selection[1], 0.1)}
          </span>
          <button
            type="button"
            class="ghost"
            disabled={points.length < 2}
            onclick={() => selection && setLoop({ start: selection[0], end: selection[1] })}
          >
            Loop selection
          </button>
          <button type="button" class="ghost" onclick={() => (selection = null)}>Clear</button>
        {/if}
      </div>
      {#if editMessage}<p class="warn" role="status">{editMessage}</p>{/if}

      {#if peaks}
        <Waveform
          {peaks}
          duration={player.duration}
          beats={played}
          sections={beatMap.sections}
          {position}
          {playing}
          editable={touchNow === 'beats'}
          selectMode={touchNow === 'select'}
          {selection}
          {loop}
          {loopOn}
          {selectedBeat}
          onseek={seek}
          onselectbeat={(index) => (selectedBeat = index)}
          onmovebeat={(index, t) => edit('Move beat', (m) => moveBeat(m, index, trackedTime(t)))}
          onaddbeat={(t) => {
            edit('Add beat', (m) => addBeat(m, trackedTime(t)))
            selectedBeat = null
          }}
          ondeletebeat={(index) => {
            edit('Delete beat', (m) => deleteBeat(m, index))
            selectedBeat = null
          }}
          onselect={(range) => (selection = range)}
        />
      {/if}

      <EditPanel
        map={beatMap}
        {selection}
        {selectedBeat}
        {position}
        onedit={edit}
        onmeterset={() => (accent = true)}
        onreanalyze={(options) => void reanalyze(options)}
        {retrackTempo}
        {reanalyzing}
        {reanalyzeMessage}
        onselectbeat={(index) => (selectedBeat = index)}
      />

      <ExportPanel
        bind:options={exportOptions}
        {loop}
        {speed}
        songRate={song?.sourceRate ?? 44_100}
        {beatsOnly}
        progress={exporting?.progress ?? null}
        blocked={reanalyzing !== null}
        message={exportMessage}
        onexport={() => void exportSong()}
        oncancel={() => exporting?.abort.abort(CANCELLED)}
        onexportbeats={() => void exportBeats()}
      />
    </section>
  {/if}

  <details>
    <summary>System check</summary>
    {#if diagnosticsFailure}
      <p class="warn">System check failed: {diagnosticsFailure}</p>
    {:else if !groups}
      <p class="hint">Checking this device…</p>
    {:else}
      {#each groups as group (group.title)}
        <h3>{group.title}</h3>
        <dl>
          {#each group.rows as row (row.label)}
            <dt>{row.label}</dt>
            <dd class={row.status}>{row.value}</dd>
          {/each}
        </dl>
      {/each}
    {/if}
  </details>
</main>

<style>
  main {
    max-width: 44rem;
    min-height: 100dvh;
    margin: 0 auto;
    padding: max(1.5rem, env(safe-area-inset-top)) 1.25rem 3rem;
  }

  main.dragging {
    outline: 2px dashed var(--accent);
    outline-offset: -0.5rem;
  }

  header {
    display: flex;
    gap: 1rem;
    align-items: center;
  }

  h1 {
    margin: 0;
    font-size: 2rem;
    letter-spacing: -0.02em;
  }

  .tagline,
  .hint {
    margin: 0.25rem 0 0;
    color: var(--text-muted);
  }

  .open {
    margin: 2rem 0 1rem;
  }

  /* A label styled as the button, so the native file input does the picking. */
  .button {
    position: relative;
    display: inline-flex;
    align-items: center;
    min-height: 3rem;
    padding: 0 1.5rem;
    border-radius: 0.5rem;
    background: var(--accent);
    color: var(--on-accent);
    cursor: pointer;
  }

  .button input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
  }

  .button:focus-within {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }

  .stage {
    min-height: 1.5rem;
  }

  .song {
    padding: 1rem 1.25rem 1.25rem;
    border-radius: 0.75rem;
    background: var(--surface);
  }

  .song h2 {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .heading {
    display: flex;
    gap: 1rem;
    align-items: start;
    justify-content: space-between;
  }

  #song-title:focus {
    outline: none;
  }

  .heading .ghost {
    flex: none;
  }

  .readout {
    margin: 1rem 0;
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem 1.25rem;
    align-items: center;
  }

  .controls label {
    display: inline-flex;
    gap: 0.4rem;
    align-items: center;
  }

  .time {
    min-width: 4.5rem;
    font-variant-numeric: tabular-nums;
  }

  .ghost {
    min-height: 2.25rem;
    padding: 0 0.75rem;
    background: transparent;
    color: var(--text);
    border: 1px solid var(--text-muted);
  }

  .ghost:disabled,
  .ghost[aria-disabled='true'] {
    opacity: 0.45;
  }

  .settings {
    margin-top: 1rem;
  }

  /* The label says whether it is on to a screen reader; the check mark says it to the eye. */
  .toggle[aria-pressed='true'] {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--on-accent);
  }

  .toggle[aria-pressed='true']::before {
    content: '✓ ';
    content: '✓ ' / '';
  }

  .speed {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }

  .speed output {
    min-width: 3rem;
    font-variant-numeric: tabular-nums;
  }

  .play {
    min-width: 6rem;
    min-height: 3rem;
    font-size: 1.1rem;
  }

  fieldset {
    display: inline-flex;
    gap: 0.75rem;
    margin: 0;
    padding: 0.25rem 0.75rem 0.5rem;
    border: 1px solid var(--text-muted);
    border-radius: 0.5rem;
  }

  details {
    margin-top: 2.5rem;
  }

  summary {
    cursor: pointer;
    color: var(--text-muted);
  }

  h3 {
    margin: 1.5rem 0 0.5rem;
    font-size: 0.85rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
  }

  dl {
    display: grid;
    grid-template-columns: minmax(10rem, 1fr) 2fr;
    gap: 0.35rem 1rem;
    margin: 0;
  }

  dt {
    color: var(--text-muted);
  }

  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }

  /* Status is shown by a symbol as well as colour (SPEC NFR-10: no colour-only meaning). */
  dd.ok::before {
    content: '✓ ';
    color: var(--ok);
  }

  dd.warn::before {
    content: '! ';
    color: var(--warn);
  }

  .warn {
    color: var(--warn);
  }

  /* No display:none when hidden: that would remove the live region from the accessibility tree.
     Empty and unstyled, it takes no space. */
  .update.visible {
    display: flex;
    gap: 1rem;
    align-items: center;
    justify-content: center;
    padding: 0.75rem 1rem;
    background: var(--accent);
    color: var(--on-accent);
  }
</style>
