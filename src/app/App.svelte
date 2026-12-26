<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import { ANALYSIS_SAMPLE_RATE } from '../core/analysis/engine'
  import { defaultAccent, METER_CONFIDENCE_MIN } from '../core/analysis/post/build'
  import { retrackAtTempo } from '../core/analysis/post/hint'
  import {
    addBeat,
    deleteBeat,
    mergeReanalysis,
    moveBeat,
    sectionAt,
    setMode,
    toggleDownbeat,
    type Range,
  } from '../core/beatmap/edit'
  import { EditHistory } from '../core/beatmap/history'
  import { bpmAtSpeed, stepSpeed } from '../core/beatmap/timing'
  import type { BeatMap, ClickSound, PracticeSettings, TempoMode } from '../core/beatmap/types'
  import { clickEvents, playedBeats, trackedBeat } from '../core/click/events'
  import type { DecodedSong } from '../core/decode/sink'
  import { computePeaks, type Peaks } from '../core/waveform/peaks'
  import { beatsExport } from '../core/export/beats-json'
  import { exportName, fileName, isAudio } from '../core/export/file-name'
  import { audacityLabels, beatsCsv } from '../core/export/markers'
  import { encodeMidi } from '../core/export/midi'
  import {
    EXPORT_DEFAULTS,
    exportBytes,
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
    unevenBars,
    type LoopRegion,
  } from '../core/practice/loop'
  import { beatAt, beatsInBar } from '../core/practice/now'
  import { Autosave } from '../core/session/autosave'
  import {
    sessionRecords,
    type SessionAnalysis,
    type SessionSummary,
    type SongSettings,
    type StorageUse,
  } from '../core/session/session'
  import { barNumbers, formatTime, lowerBound, nearestBeat } from '../core/waveform/view'
  import EditPanel from './editor/EditPanel.svelte'
  import Waveform from './editor/Waveform.svelte'
  import { reloadWithUpdate, updateReady } from '../platform/service-worker'
  import { AnalysisClient } from './analysis-client'
  import type { EditPart, ReanalyzeOptions } from './editor/types'
  import { releaseEngine, takeEngine, warmEngine } from './engine-warmup'
  import { collectDiagnostics, type DiagnosticGroup } from './diagnostics'
  import { renderAudio } from './export-client'
  import ExportPanel from './ExportPanel.svelte'
  import { importAudio } from './import'
  import { Player } from './player'
  import Practice from './Practice.svelte'
  import { chooseTarget } from './save'
  import SessionList from './sessions/SessionList.svelte'
  import SoundPanel from './SoundPanel.svelte'
  import StageView from './StageView.svelte'
  import SystemCheck from './SystemCheck.svelte'
  import Icon from './ui/Icon.svelte'
  import Overview from './ui/Overview.svelte'
  import Tabs from './ui/Tabs.svelte'
  import { onBack } from '../platform/back'
  import { declineShared, discardShared, onSharedFile } from '../platform/open-with'
  import { ownFile } from '../platform/picked-file'
  import { readShared, type SharedFile } from '../platform/shared-file'
  import { keepScreenOn } from '../platform/wake-lock'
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
  /** No song is open, or being opened. */
  const atHome = $derived(stage.kind === 'idle' || stage.kind === 'error')
  let groups = $state<DiagnosticGroup[] | null>(null)
  let diagnosticsFailure = $state<string | null>(null)
  let dragging = $state(false)

  // What shows. On a phone one view at a time, with tabs below; with more room the list of songs is
  // on the left, practice in the middle, and one of the other views on the right.
  type View = 'practice' | 'edit' | 'sound' | 'export'
  const wide = new MediaQuery('(min-width: 60rem) and (min-height: 30rem)')
  let view = $state<View>('practice')
  /** The view beside practice, or instead of it. */
  const panel = $derived(wide.current && view === 'practice' ? 'edit' : view)
  let editPart = $state<EditPart>('tempo')
  /** The stage view covers all of it. */
  let onStage = $state(false)
  let check = $state<SystemCheck>()
  let waveform = $state<Waveform>()

  // The open song.
  let title = $state('')
  let format = $state('')
  let song = $state.raw<DecodedSong | null>(null)
  let beatMap = $state.raw<BeatMap | null>(null)
  let peaks = $state.raw<Peaks | null>(null)
  let player = $state.raw<Player | null>(null)
  let playing = $state(false)
  let position = $state(0)
  /** Clicks of the count-in that have sounded; null when there is none (any more). */
  let counted = $state<number | null>(null)
  /** What to count in the count-in of the last play, click by click. */
  let countIn: number[] = []

  // Editing (SPEC §4.3): every change is one step of the history; beatMap is its current map.
  let history = $state.raw<EditHistory | null>(null)
  let historyStep = $state(0) // bumped on each change, for the undo and redo buttons
  let selection = $state.raw<Range | null>(null)
  let selectedBeat = $state<number | null>(null)
  // What a touch on the waveform does: move the playhead (beats can't be grabbed by mistake),
  // set beat 1, edit beats (Follow mode) or select a range.
  let touch = $state<'playhead' | 'bars' | 'beats' | 'select'>('playhead')
  // Beats are edited in Follow mode only: in Fixed mode (also after an undo) a touch moves the playhead.
  const touchNow = $derived(
    (view === 'practice' && !wide.current) || (touch === 'beats' && beatMap?.mode !== 'follow')
      ? 'playhead'
      : touch,
  )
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

  /** What an export or a re-analysis came to, while its own panel doesn't show. */
  let notice = $state<{ text: string; warn: boolean } | null>(null)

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

  /** What another app sent to be opened, until it is; the latest, if there are several. */
  let shared = $state.raw<SharedFile | null>(null)
  /** Not opened by itself: only when the user says so. */
  let sharedAsk = $state(false)
  /** A file from another app that takes a while to arrive. */
  let receiving = $state.raw<{ name: string | null } | null>(null)
  /** Why there is none, until the user has seen it. */
  let sharedProblem = $state<string | null>(null)
  /** What `leaving` is when it would open the shared file. */
  let sharedLeaving: (() => Promise<void>) | null = null
  /** Opening another song would end this. */
  const working = $derived(exporting ? 'export' : reanalyzing !== null ? 'analysis' : null)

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
    const meter = beatMap?.sections[sectionNow]?.meter
    return meter ? `${meter.num}/${meter.den}` : 'beats only'
  })

  // Where the song is. Read on every frame, these change with the beat.
  const times = $derived(played.map((beat) => beat.t))
  const bars = $derived(barNumbers(played))
  /** The beat that the tools for beat 1 change: the selected one, else the one at the playhead. */
  const beatHere = $derived(selectedBeat ?? nearestBeat(times, position, Infinity))
  const uneven = $derived(beatMap ? unevenBars(beatMap, played) : [])
  const sectionNow = $derived(beatMap ? sectionAt(beatMap, position) : 0)
  const bar = $derived(bars[lowerBound(times, position + 1e-3) - 1] || null)
  const beatIndex = $derived(beatAt(times, position))
  const beatCount = $derived.by(() => {
    if (counted !== null) return Math.max(1, ...countIn)
    const usual = beatMap?.sections[sectionNow]?.meter?.num ?? 1
    return beatIndex < 0 ? usual : beatsInBar(played, beatIndex, usual)
  })
  /** The beat to show, from 1; null while nothing sounds. Without bars it blinks. */
  const beatNow = $derived.by(() => {
    if (!playing) return null
    if (counted !== null) return countIn[counted - 1] ?? null
    const beat = played[beatIndex]
    if (!beat || beat.barPos !== null) return beat?.barPos ?? null
    const next = times[beatIndex + 1] ?? beat.t + 0.5
    return position < (beat.t + next) / 2 ? 1 : null
  })

  $effect(() => player?.setClick({ events, sound, levels }))
  $effect(() => player?.setVolumes(musicDb, clickDb))

  const points = $derived(
    song && beatMap ? loopPoints(beatMap, played, song.frames / song.sourceRate) : [],
  )
  const loop = $derived(loopRegion && snapLoop(points, loopRegion))
  const beatsOnly = $derived(played.every((beat) => beat.barPos === null))
  const loopText = $derived(loop && loopLength(played, loop))
  const noLoop = $derived(!loopOn && points.length < 2)
  /** The bars are clear, but not where they begin: said until the user has decided (FR-C5). */
  const unsure = $derived(
    !accent &&
      Boolean(beatMap?.sections[0]?.meter) &&
      (beatMap?.phaseConfidence ?? 1) < METER_CONFIDENCE_MIN,
  )
  const exportSeen = $derived(panel === 'export' && !onStage)
  const analysisSeen = $derived(
    panel === 'edit' && (wide.current || editPart === 'analysis') && !onStage,
  )
  /** What runs out of sight; the numbers aren't announced. */
  const running = $derived(
    reanalyzing !== null && !analysisSeen
      ? `Analyzing again: ${reanalyzing}`
      : exporting && !exportSeen
        ? `Exporting … ${Math.round(exporting.progress * 100)}%`
        : null,
  )
  // Seen in its panel, it needn't be said again.
  $effect(() => {
    if (exportSeen || analysisSeen) notice = null
  })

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
      counted = current.counted
      frame = requestAnimationFrame(tick)
    })
    return () => {
      cancelAnimationFrame(frame)
      counted = null
    }
  })

  // Nobody can touch the screen with sticks in their hands.
  $effect(() => (playing ? keepScreenOn() : undefined))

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
      void refreshList() // it may show beside the song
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
      await refreshList()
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

  /** Beats get other indices when some are added or taken away: the same one stays selected. */
  function keepSelected(): () => void {
    const at = selectedBeat === null ? undefined : times[selectedBeat]
    const offset = beatMap?.offsetMs ?? 0
    return () => {
      if (at === undefined || !beatMap) return
      const index = nearestBeat(times, at + (beatMap.offsetMs - offset) / 1000, 0.03)
      selectedBeat = index < 0 ? null : index
    }
  }

  function edit(label: string, command: (map: BeatMap) => BeatMap) {
    if (!history || busy) return
    editMessage = null
    const reselect = keepSelected()
    try {
      beatMap = history.apply(label, command)
      historyStep++
      reselect()
    } catch (error) {
      editMessage = error instanceof Error ? error.message : String(error)
    }
  }

  function undo() {
    if (!history?.canUndo || busy) return
    const reselect = keepSelected()
    beatMap = history.undo()
    historyStep++
    reselect()
  }

  function redo() {
    if (!history?.canRedo || busy) return
    const reselect = keepSelected()
    beatMap = history.redo()
    historyStep++
    reselect()
  }

  function chooseMode(mode: TempoMode) {
    edit(mode === 'fixed' ? 'Fixed grid' : 'Follow', (m) => setMode(m, mode))
    selectedBeat = null
    if (mode === 'fixed' && touch === 'beats') touch = 'playhead'
  }

  /** Changes the bars from the beat at `beatHere` on (FR-E8); a beat 1 set by hand is heard. */
  function editBars(label: string, command: (map: BeatMap, index: number) => BeatMap) {
    const beat = played[beatHere]
    if (!beat || !beatMap) return
    const index = trackedBeat(beatMap, beat.t)
    if (index < 0) {
      editMessage =
        'No beat was found at this click of the grid. Choose one beside it, or let the click follow the song.'
      return
    }
    const before = beatMap
    edit(label, (m) => command(m, index))
    if (beatMap === before) return
    accent = true
    announceBeat()
  }

  /** The beat the user went to or changed, for screen readers. */
  let beatSaid = $state('')
  const announceBeat = () => (beatSaid = played[beatHere] ? beatName(beatHere) : '')

  function toggleBeat1() {
    const down = played[beatHere]?.barPos === 1
    editBars(down ? 'Remove beat 1' : 'Set beat 1', toggleDownbeat)
  }

  /** Selects a beat, and takes the playhead along unless the song plays. */
  function goToBeat(index: number) {
    const beat = played[index]
    if (!beat) return
    selectedBeat = index
    // Not `seek`: only a tap elsewhere ends a loop that is off (FR-P1).
    if (!playing) movePlayhead(Math.max(0, beat.t))
    waveform?.showBeat(index)
    announceBeat()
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
      if (!analysisSeen) notice = { text: reanalyzeMessage, warn: false }
    } catch (error) {
      if (current()) {
        reanalyzeMessage = `Re-analysis failed: ${messageOf(error)}`
        if (!analysisSeen) notice = { text: reanalyzeMessage, warn: true }
      }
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

  /** A tap on the waveform. Like a selection, a loop that is off ends with a tap elsewhere. */
  function seek(t: number) {
    if (!loopOn && loop && (t < loop.start || t > loop.end)) loopRegion = null
    movePlayhead(t)
  }

  function movePlayhead(t: number) {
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
    if (!loopOn) return
    selection = null
    void tick().then(() => loop && waveform?.reveal(loop))
  }

  const cycleCountIn = () =>
    (countInBars = ((countInBars + 1) % 3) as PracticeSettings['countInBars'])

  /** To or from the stage view; the focus goes along. */
  async function stageView(on: boolean) {
    onStage = on
    if (!on) await focusOn('open-stage')
  }

  function show(next: View) {
    view = next
    if (next !== 'edit' && !wide.current) selectedBeat = null
  }

  /** What Android's Back closes before it closes the song; false if there is nothing. */
  function stepBack(): boolean {
    if (check?.close()) return true
    if (onStage) void stageView(false)
    else if (view !== 'practice' && !wide.current) show('practice')
    else return false
    return true
  }

  const changeSpeed = (steps: number) => (speed = stepSpeed(speed, steps))

  function shortcut(event: KeyboardEvent) {
    if (document.querySelector('dialog[open]')) return
    if (event.key === 'Escape' && onStage) return void stageView(false)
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
      if (stepBack()) return true
      if (stage.kind === 'ready') void goHome()
      return stage.kind === 'ready' || stage.kind === 'closing'
    })
    const offShared = onSharedFile({
      onpending: (name) => {
        forgetShared()
        receiving = { name }
      },
      onfile: (file, soon) => {
        forgetShared()
        shared = file
        sharedAsk = !soon // the user may have turned to something else by now
      },
      onproblem: (text) => {
        forgetShared()
        sharedProblem = text
      },
    })
    return () => {
      offShared()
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
    view = 'practice'
    onStage = false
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
    notice = null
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

  const openPicked = (file: File) =>
    leaveSong(async () => {
      await openFile(file.name, () => ownFile(file))
      if (stage.kind === 'ready') await focusOn('song-title')
    })

  /** Opens the file another app sent; the latest one, if another comes while the song closes. */
  async function openShared() {
    if (!shared || busy) return
    sharedAsk = true // should the open song have to stay, the user decides
    check?.close()
    const opener = async () => {
      const file = shared
      if (!file) {
        stage = { kind: 'idle' } // withdrawn meanwhile, for one that is still on its way
        return refreshList()
      }
      shared = null
      await openFile(file.name, () => readShared(file).finally(() => discardShared(file)))
      if (stage.kind === 'ready') await focusOn('song-title')
    }
    await leaveSong(opener)
    if (leaving !== opener) return
    if (shared) sharedLeaving = opener
    else leaving = null
  }

  /** Another file has come, or the user doesn't want this one. */
  function forgetShared() {
    receiving = null
    sharedProblem = null
    if (shared) discardShared(shared)
    shared = null
    // Leaving the song without saving would still open it.
    if (leaving && leaving === sharedLeaving) leaving = null
    sharedLeaving = null
  }

  function declineFile() {
    if (receiving) declineShared()
    forgetShared()
  }

  // At once if nothing goes on. Else the user is asked: what goes on may have something to say.
  $effect(() => {
    if (!shared || sharedAsk || stage.kind === 'closing') return
    if (busy || working) sharedAsk = true
    else untrack(() => void openShared())
  })

  /** Opens a file: a song Pulse knows continues where it was, a new one is analyzed. */
  async function openFile(name: string, read: () => Promise<File>) {
    stage = { kind: 'decoding', name, progress: null }
    const file = await read()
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
    row.id !== session?.id &&
    leaveSong(async () => {
      stage = { kind: 'decoding', name: row.title, progress: null }
      await hold(row.file.fingerprint, row.title)
      await resume(row, null)
      // Also where the list stays: Space would press the song's row there, instead of playing.
      await tick()
      document.getElementById('song-title')?.focus()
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
    if (file) void openPicked(file)
  }

  function dropped(event: DragEvent) {
    event.preventDefault()
    dragging = false
    const file = event.dataTransfer?.files[0]
    if (file) void openPicked(file)
  }

  async function toggle() {
    if (!player || reanalyzing || busy) return
    if (!player.playing) {
      // The tools for the bars go along with the playhead again.
      if (touchNow !== 'beats') selectedBeat = null
      return play()
    }
    player.stop()
    playing = false
    position = player.position
  }

  async function play() {
    if (!player) return
    const current = player
    playMessage = null
    try {
      await current.play((from) => {
        if (!beatMap) return { from, countIn: [], numbers: [] }
        const plan = startPlan(from, { countInBars }, loopOn ? loop : null, beatMap, played, accent)
        countIn = plan.numbers
        return plan
      })
    } catch (error) {
      if (player === current) playMessage = `This song can't be played: ${messageOf(error)}`
    }
    if (player !== current) return
    playing = current.playing
    position = current.position
  }

  /** What the export panel says would be exported now. */
  function currentPlan(from: DecodedSong, map: BeatMap) {
    const used = exportSpeed(exportOptions.applySpeed, speed)
    const plan = planExport({
      map,
      played,
      clicks: events,
      accentDownbeat: accent,
      rate: from.sourceRate,
      songFrames: from.frames,
      loop: exportOptions.range === 'loop' ? loop : null,
      speed: used,
      countInBars: exportOptions.countInBars,
    })
    return { plan, used }
  }

  const estimate = $derived.by(() => {
    if (panel !== 'export' || !song || !beatMap) return null
    const { plan } = currentPlan(song, beatMap)
    const seconds = plan.frames / plan.rate
    const bytes = exportBytes(exportOptions, seconds, exportRate(exportOptions, song.sourceRate))
    if (bytes === null) return `${minutes(seconds)} long`
    const size =
      bytes < 9.5e5 ? `${Math.ceil(bytes / 1e4) * 10} KB` : `${Math.round(bytes / 1e6)} MB`
    return `${minutes(seconds)} long, about ${size}`
  })

  /** Exports what the panel says (SPEC §4.6): where to first, then the file. */
  async function exportSong() {
    if (!song || !beatMap || exporting || reanalyzing || busy) return
    // The export is of this moment, whatever changes while it runs.
    const exported = song
    const options = { ...exportOptions }
    const { format, mode } = options
    const range = options.range === 'loop' ? loop : null
    const rate = exported.sourceRate
    const { plan, used } = currentPlan(exported, beatMap)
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
      if (song !== from) homeMessage = { text, warn }
      else {
        exportMessage = { text, warn }
        if (!exportSeen) notice = exportMessage
      }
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

  function beatName(index: number): string {
    const { t, barPos } = played[index]!
    return `${barPos === null ? 'Beat' : `Bar ${bars[index]}, beat ${barPos}`} at ${formatTime(t, 0.001)}`
  }

  const tabPanel = (id: View) =>
    ({ role: 'tabpanel', 'aria-labelledby': `tab-panel-${id}` }) as const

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

{#snippet time()}
  <span class="time" aria-label="Playhead">{formatTime(position, 0.1)}</span>
{/snippet}

{#snippet zoom()}
  <span class="zoom">
    <!-- Little room in the phone's practice view: there it takes a pinch. -->
    {#if wide.current || view === 'edit'}
      <button type="button" class="icon" aria-label="Zoom out" onclick={() => waveform?.zoom(0.5)}>
        <Icon name="minus" />
      </button>
      <button type="button" class="icon" aria-label="Zoom in" onclick={() => waveform?.zoom(2)}>
        <Icon name="plus" />
      </button>
    {/if}
    <button
      type="button"
      class="icon"
      aria-label="Whole song"
      title="Shows the whole song"
      onclick={() => waveform?.fit()}
    >
      <Icon name="whole" />
    </button>
  </span>
{/snippet}

<main
  ondragover={(event) => {
    event.preventDefault()
    dragging = true
  }}
  ondragenter={() => warmEngine()}
  ondragleave={() => (dragging = false)}
  ondrop={dropped}
  class:dragging
  class:wide={wide.current}
>
  <div class="library" hidden={onStage || (!wide.current && !atHome)}>
    <header>
      <img src="/pulse.svg" alt="" width="32" height="32" />
      <h1>Pulse</h1>
      <button type="button" class="icon" aria-label="System check" onclick={() => check?.open()}>
        <Icon name="info" />
      </button>
    </header>
    <div class="open">
      <!-- Not on focus: that comes back by itself with the window, after the picker is cancelled. -->
      <label class="button primary" onpointerdown={() => warmEngine()}>
        <Icon name="plus" />Open audio file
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
      <p class="hint">WAV, AIFF, MP3, M4A, FLAC, Ogg Vorbis or Opus, up to 15 minutes</p>
    </div>
    <div class="songs">
      {#if sessions.length}
        <SessionList
          {sessions}
          {storage}
          {copying}
          current={session &&
            beatMap && {
              id: session.id,
              bpm: beatMap.globalBpm,
              meter: beatMap.sections[0]?.meter ?? null,
              audio: session.audio,
            }}
          onopen={(saved) => void openSaved(saved)}
          onrename={(saved, to) => void renameSong(saved, to)}
          ondelete={(saved) => void deleteSong(saved)}
        />
      {:else if !wide.current}
        {@render welcome()}
      {/if}
    </div>
  </div>

  <div class="work" class:home={atHome}>
    <!-- These two are always in the DOM, like the update notice: what is put into them is announced. -->
    <p class="stage" class:warn={stage.kind === 'error'} role="status" aria-live="polite">
      {#if stage.kind === 'decoding'}
        Decoding {stage.name}{stage.progress !== null
          ? ` … ${Math.round(stage.progress * 100)}%`
          : ' …'}
      {:else if stage.kind === 'analyzing'}
        Detecting beats and bars in {stage.name} …
      {:else if stage.kind === 'closing'}
        Saving …
      {:else if stage.kind === 'error'}
        {stage.message}
      {/if}
    </p>
    <p class="home-message" class:warn={homeMessage?.warn} role="status">
      {homeMessage?.text ?? ''}
    </p>
    <p class="unseen" role="status">{beatSaid}</p>
    <!-- What another app sent; in every view, as it can come at any time. -->
    <div class="alert shared" class:warn={sharedProblem !== null} role="status">
      {#if sharedProblem !== null}
        <p>{sharedProblem}</p>
        <button type="button" onclick={() => (sharedProblem = null)}>OK</button>
      {:else if receiving}
        <p>Waiting for {receiving.name ? `“${receiving.name}”` : 'a file'} from the other app …</p>
        <button type="button" onclick={declineFile}>Don't open</button>
      {:else if shared && sharedAsk && stage.kind !== 'closing'}
        <p>
          {#if busy}
            “{shared.name}” can be opened after this.
          {:else if working}
            Opening “{shared.name}” now would stop the {working}.
          {:else}
            Open “{shared.name}”?
          {/if}
        </p>
        {#if !busy}
          <button type="button" class="primary" onclick={() => void openShared()}>
            {working ? 'Open now' : 'Open'}
          </button>
        {/if}
        <button type="button" onclick={declineFile}>Don't open</button>
      {/if}
    </div>

    {#if stage.kind === 'decoding' || stage.kind === 'analyzing'}
      <div class="busy">
        <progress
          value={stage.kind === 'decoding' ? (stage.progress ?? undefined) : undefined}
          aria-label="Opening the song"
        ></progress>
      </div>
    {:else if atHome && wide.current}
      {@render welcome()}
    {/if}

    <!-- Still shown while it is being saved and closed: it stays if that fails. -->
    {#if (stage.kind === 'ready' || stage.kind === 'closing') && beatMap && player}
      {#if onStage}
        <StageView
          {title}
          bpm={bpmAtSpeed(beatMap.globalBpm, speed)}
          {bar}
          {beatCount}
          beat={beatNow}
          counting={playing && counted !== null}
          {beatsOnly}
          {playing}
          blocked={reanalyzing !== null}
          {speed}
          {loopOn}
          {noLoop}
          {loop}
          loopText={loopText ?? ''}
          countInText={countInBars === 0
            ? 'off'
            : beatsOnly
              ? `${4 * countInBars} beats`
              : `${countInBars} ${countInBars === 1 ? 'bar' : 'bars'}`}
          countInOn={countInBars > 0}
          {peaks}
          duration={player.duration}
          {position}
          message={playMessage ?? notice?.text ?? null}
          {running}
          onleave={() => void stageView(false)}
          ontoggle={() => void toggle()}
          onspeed={changeSpeed}
          onloop={toggleLoop}
          oncountin={cycleCountIn}
        />
      {/if}
      <section class="song {view}" aria-labelledby="song-title" hidden={onStage}>
        <div class="main">
          <div class="head">
            <button
              type="button"
              class="icon"
              aria-label="All songs"
              title="Closes the song"
              onclick={() => void goHome()}
            >
              <Icon name="back" />
            </button>
            <div class="name">
              <h2 id="song-title" tabindex="-1">{title}</h2>
              <p class="hint">
                {minutes(player.duration)}<span role="status">
                  {saveMessage === null && !audioMessage
                    ? ` · ${saved ? 'Saved on this device' : 'Saving …'}`
                    : ''}
                </span>
              </p>
            </div>
            {#if wide.current || view === 'edit'}
              <button
                type="button"
                class="icon"
                aria-label="Undo"
                disabled={!undoState.undo}
                onclick={undo}
                title={undoState.undo ? `Undo ${undoState.undo}` : undefined}
              >
                <Icon name="undo" />
              </button>
              <button
                type="button"
                class="icon"
                aria-label="Redo"
                disabled={!undoState.redo}
                onclick={redo}
                title={undoState.redo ? `Redo ${undoState.redo}` : undefined}
              >
                <Icon name="redo" />
              </button>
            {/if}
            {#if !wide.current && view !== 'edit'}
              <button
                type="button"
                class="icon"
                aria-label="Click sound"
                aria-pressed={view === 'sound'}
                onclick={() => show(view === 'sound' ? 'practice' : 'sound')}
              >
                <Icon name="sound" />
              </button>
            {/if}
            {#if wide.current || view === 'practice'}
              <button
                type="button"
                class="icon"
                id="open-stage"
                aria-label="Stage view"
                title="Stage view: the beat in large, to read from the drum kit"
                onclick={() => void stageView(true)}
              >
                <Icon name="stage" />
              </button>
            {/if}
          </div>

          <div class="alerts">
            {#if saveMessage !== null}
              <div class="alert warn" role="alert">
                <p>
                  Your edits aren't being saved: {saveMessage}. Pulse keeps trying. Export the beats
                  (JSON) to keep them.
                </p>
                {#if leaving}
                  <button type="button" onclick={() => leaving && void leaveSong(leaving, true)}>
                    Leave without saving
                  </button>
                {/if}
              </div>
            {/if}
            <p class="alert warn" role="status">
              {#if audioMessage && saveMessage === null}
                Your edits are saved, but not the audio: {audioMessage}. To come back to this song,
                open its file again.
              {/if}
            </p>
            <p class="alert" role="status" class:warn={notice?.warn}>{notice?.text ?? ''}</p>
            {#if running}<p class="alert hint">{running}</p>{/if}
          </div>

          <div class="readout">
            <p class="tempo">
              <strong>{bpmAtSpeed(beatMap.globalBpm, speed).toFixed(1)}</strong> BPM
              {#if speed !== 1}
                <small>{Math.round(speed * 100)}% of {beatMap.globalBpm.toFixed(1)} BPM</small>
              {/if}
            </p>
            <p class="bar">
              <strong>{beatsOnly ? '' : `Bar ${bar ?? '–'}`}</strong>
              <small>
                {meterLabel}{unsure ? ', beat 1 uncertain' : ''}
                {#if wide.current || view !== 'edit'}· {@render time()}{/if}
              </small>
            </p>
          </div>

          <div class="wave">
            {#if peaks}
              {#if wide.current}
                <Overview {peaks} duration={player.duration} {position} {loop} {loopOn} />
              {/if}
              <div class="canvas">
                <Waveform
                  bind:this={waveform}
                  {peaks}
                  duration={player.duration}
                  beats={played}
                  sections={beatMap.sections}
                  {position}
                  {playing}
                  {uneven}
                  editable={touchNow === 'beats'}
                  markMode={touchNow === 'bars'}
                  selectMode={touchNow === 'select'}
                  {selection}
                  {loop}
                  {loopOn}
                  {selectedBeat}
                  onseek={seek}
                  onselectbeat={(index) => (selectedBeat = index)}
                  onmovebeat={(index, t) => {
                    edit('Move beat', (m) => moveBeat(m, index, trackedTime(t)))
                    selectedBeat = index
                  }}
                  onaddbeat={(t) => {
                    edit('Add beat', (m) => addBeat(m, trackedTime(t)))
                    selectedBeat = null
                  }}
                  ondeletebeat={(index) => {
                    edit('Delete beat', (m) => deleteBeat(m, index))
                    selectedBeat = null
                  }}
                  onmarkbeat={(index) => {
                    selectedBeat = index ?? beatHere
                    toggleBeat1()
                    if (index === null && playing) selectedBeat = null
                  }}
                  onstep={(by) => goToBeat(beatHere + by)}
                  onselect={(range) => (selection = range)}
                  onloop={(region) => (loopRegion = region)}
                />
              </div>
            {/if}

            <div class="tools">
              {#if !wide.current && view === 'edit'}
                <span class="info">
                  {@render time()}
                  {#if selectedBeat !== null && played[selectedBeat]}
                    <small>{beatName(selectedBeat)}</small>
                  {/if}
                </span>
                <button
                  type="button"
                  class="icon"
                  aria-label={playing ? 'Stop' : 'Play'}
                  disabled={reanalyzing !== null}
                  onclick={toggle}
                >
                  <Icon name={playing ? 'stop' : 'play'} />
                </button>
              {:else if loop}
                <p class="hint info">
                  Loop {loopOn ? '' : 'off: '}{formatTime(loop.start)}–{formatTime(loop.end)} ({loopText})
                </p>
              {:else}
                <span class="info"></span>
              {/if}
              {@render zoom()}
              {#if loop && (wide.current || view === 'practice')}
                <button
                  type="button"
                  title="Moves the loop to the playhead"
                  onclick={() => setLoop(null)}
                >
                  {beatsOnly ? '4 beats' : '4 bars'} from here
                </button>
              {/if}
            </div>

            {#if wide.current || view === 'edit'}
              <div class="tools">
                <fieldset class="choice" aria-label="What a touch on the waveform does">
                  {#each [['playhead', 'Playhead'], ['bars', 'Beat 1'], ['beats', 'Edit beats'], ['select', 'Select range']] as const as [value, label] (value)}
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
                          if (value !== 'beats' && value !== 'bars') selectedBeat = null
                        }}
                      />
                      <span>{label}</span>
                    </label>
                  {/each}
                </fieldset>
                {#if selection}
                  <span class="hint">
                    Selected {formatTime(selection[0], 0.1)}–{formatTime(selection[1], 0.1)}
                  </span>
                  <button
                    type="button"
                    disabled={points.length < 2}
                    onclick={() => selection && setLoop({ start: selection[0], end: selection[1] })}
                  >
                    Loop selection
                  </button>
                  <button type="button" onclick={() => (selection = null)}>Clear</button>
                {:else if wide.current && selectedBeat !== null && played[selectedBeat]}
                  <span class="hint">{beatName(selectedBeat)}</span>
                {/if}
              </div>
            {/if}
            {#if editMessage}<p class="alert warn" role="status">{editMessage}</p>{/if}
          </div>

          {#if playMessage}<p class="alert warn" role="alert">{playMessage}</p>{/if}

          <div
            class="controls"
            id="panel-practice"
            hidden={!wide.current && view !== 'practice'}
            {...wide.current ? {} : tabPanel('practice')}
          >
            <Practice
              {playing}
              blocked={reanalyzing !== null}
              {beatCount}
              beat={beatNow}
              {beatsOnly}
              {loopOn}
              {noLoop}
              loopText={loopOn && loopText ? loopText : 'Off'}
              bind:countInBars
              bind:speed
              bind:musicDb
              bind:clickDb
              ontoggle={() => void toggle()}
              onloop={toggleLoop}
              onspeed={changeSpeed}
            />
          </div>
        </div>

        <div class="side" hidden={!wide.current && view === 'practice'}>
          {#if wide.current}
            <Tabs
              label="Tools"
              tabs={[
                { id: 'edit', label: 'Edit' },
                { id: 'export', label: 'Export' },
                { id: 'sound', label: 'Sound' },
              ]}
              selected={panel}
              panel={(id) => `panel-${id}`}
              onselect={show}
            />
          {/if}
          <div class="panel" id="panel-edit" hidden={panel !== 'edit'} {...tabPanel('edit')}>
            <EditPanel
              map={beatMap}
              source={format}
              stacked={wide.current}
              bind:part={editPart}
              {selection}
              {selectedBeat}
              {position}
              {playing}
              onedit={edit}
              onmode={chooseMode}
              onmeterset={() => (accent = true)}
              onreanalyze={(options) => void reanalyze(options)}
              {retrackTempo}
              {reanalyzing}
              {reanalyzeMessage}
              onselectbeat={(index) => (selectedBeat = index)}
              {played}
              {beatHere}
              beatName={played[beatHere] ? beatName(beatHere) : null}
              {uneven}
              ontoggle1={toggleBeat1}
              oneditbars={editBars}
              ongotobeat={goToBeat}
            />
          </div>
          <div class="panel" id="panel-export" hidden={panel !== 'export'} {...tabPanel('export')}>
            <ExportPanel
              bind:options={exportOptions}
              loop={loop && {
                length: loopText ?? '',
                times: `${formatTime(loop.start)}–${formatTime(loop.end)}`,
              }}
              {speed}
              songRate={song?.sourceRate ?? 44_100}
              {beatsOnly}
              {estimate}
              progress={exporting?.progress ?? null}
              blocked={reanalyzing !== null}
              message={exportMessage}
              onexport={() => void exportSong()}
              oncancel={() => exporting?.abort.abort(CANCELLED)}
              onexportbeats={() => void exportBeats()}
            />
          </div>
          <div
            class="panel sounds"
            id="panel-sound"
            hidden={panel !== 'sound'}
            {...wide.current ? tabPanel('sound') : { role: 'group', 'aria-label': 'Click sound' }}
          >
            <SoundPanel bind:sound bind:accent bind:subdivision {beatsOnly} {unsure} />
          </div>
        </div>

        {#if !wide.current}
          <Tabs
            label="Views"
            look="bar"
            tabs={[
              { id: 'practice', label: 'Practice', icon: 'practice' },
              { id: 'edit', label: 'Edit', icon: 'edit' },
              { id: 'export', label: 'Export', icon: 'export' },
            ]}
            selected={view}
            panel={(id) => `panel-${id}`}
            onselect={show}
          />
        {/if}
      </section>
    {/if}
  </div>
</main>

<SystemCheck bind:this={check} {groups} failure={diagnosticsFailure} />

{#snippet welcome()}
  <div class="welcome">
    <img src="/pulse.svg" alt="" width="72" height="72" />
    <p>Pulse finds the beat in a song, and plays a click along with it.</p>
    <p class="hint">
      {wide.current ? 'Open an audio file, or drop a file here.' : 'Open an audio file to start.'} Nothing
      leaves this device.
    </p>
  </div>
{/snippet}

<style>
  main {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    padding-top: env(safe-area-inset-top);
    padding-inline: env(safe-area-inset-left) env(safe-area-inset-right);
  }

  main.dragging {
    outline: 2px dashed var(--accent);
    outline-offset: -0.5rem;
  }

  /* ── The songs ─────────────────────────────────────────────────────────────────────────── */

  /* On a phone: messages above the list, and the button at the bottom, where the thumb is. */
  .library {
    display: contents;
  }

  header {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    padding: 0.75rem 0.5rem 0.75rem 1.25rem;
  }

  h1 {
    flex: 1;
    margin: 0;
    font-size: 1.6rem;
  }

  .songs {
    display: flex;
    flex: 1;
    flex-direction: column;
    order: 1;
    min-height: 0;
    overflow: auto;
    padding: 0 1.25rem;
  }

  .open {
    order: 2;
    padding: 0.75rem 1.25rem max(1rem, env(safe-area-inset-bottom));
    text-align: center;
  }

  .open p {
    margin-top: 0.5rem;
    font-size: 0.85rem;
  }

  /* A label styled as a button, so the native file input does the picking. */
  .button {
    position: relative;
    display: flex;
    gap: 0.6rem;
    align-items: center;
    justify-content: center;
    min-height: 3.75rem;
    border-radius: 1rem;
    font-size: 1.1rem;
  }

  .button input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
  }

  .button:focus-within {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }

  .button:has(:disabled) {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .welcome,
  .busy {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.5rem;
    align-items: center;
    justify-content: center;
    padding: 1rem;
    text-align: center;
  }

  .welcome p {
    max-width: 24rem;
    margin: 0;
  }

  .busy progress {
    width: min(18rem, 80%);
    accent-color: var(--accent);
  }

  .work {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .work.home {
    flex: none;
  }

  .stage,
  .home-message,
  .alert {
    flex: none;
    margin: 0;
    padding: 0.5rem 1.25rem;
    overflow-wrap: anywhere;
  }

  /* Empty, they take no space but stay in the accessibility tree. */
  .stage:empty,
  .home-message:empty,
  .alert:empty {
    padding: 0;
  }

  .alert p {
    margin: 0 0 0.5rem;
  }

  /* ── The open song ─────────────────────────────────────────────────────────────────────── */

  .song {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .main {
    display: flex;
    flex: none;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .practice .main {
    flex: 1;
    overflow: auto;
  }

  .head {
    display: flex;
    flex: none;
    align-items: center;
    padding: 0.4rem 0.5rem;
  }

  .name {
    flex: 1;
    min-width: 0;
    padding: 0 0.25rem;
  }

  h2 {
    margin: 0;
    overflow: hidden;
    font-size: 1.15rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  h2:focus {
    outline: none;
  }

  .name .hint {
    font-size: 0.85rem;
  }

  .icon[aria-pressed='true'] {
    background: var(--raised);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }

  .readout {
    display: flex;
    flex: none;
    align-items: end;
    justify-content: space-between;
    padding: 0 1.25rem 0.6rem;
    font-variant-numeric: tabular-nums;
  }

  .readout p {
    margin: 0;
  }

  .readout strong {
    font-family: var(--numbers);
    font-weight: 600;
    line-height: 0.95;
  }

  .tempo {
    color: var(--text-muted);
  }

  .tempo strong {
    color: var(--text);
    font-size: 3.75rem;
  }

  .bar {
    text-align: end;
  }

  .bar strong {
    font-size: 2.1rem;
  }

  .readout small {
    display: block;
    font-size: 0.95rem;
  }

  .tempo small {
    line-height: 1;
  }

  .edit .readout,
  .export .readout,
  .sound .readout,
  .export .wave,
  .sound .wave {
    display: none;
  }

  .wave {
    display: flex;
    flex: none;
    flex-direction: column;
  }

  .practice .wave {
    flex: 1;
  }

  .canvas {
    flex: 1 0 11rem;
  }

  .practice .canvas {
    flex-basis: 9rem;
  }

  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.5rem;
    align-items: center;
    padding: 0.25rem 0.5rem 0 1.25rem;
  }

  .tools .choice {
    flex: 1 1 18rem;
  }

  .tools + .tools {
    padding-right: 1.25rem;
  }

  .tools > button:last-child:not(.icon) {
    padding: 0 0.7rem;
  }

  .info {
    flex: 1;
    white-space: nowrap;
  }

  /* A small phone. */
  @media (max-width: 24rem) {
    p.info {
      font-size: 0.85rem;
    }

    .practice .tools {
      gap: 0;
      padding-inline: 1rem 0.5rem;
    }
  }

  @media (max-height: 44rem) {
    .tempo strong {
      font-size: 2.75rem;
    }

    .practice .canvas {
      flex-basis: 7rem;
    }
  }

  .info small {
    display: block;
  }

  .time {
    font-variant-numeric: tabular-nums;
  }

  .zoom {
    display: flex;
  }

  .controls {
    container-type: inline-size;
    flex: none;
    padding: 0.5rem 1.25rem 0.75rem;
  }

  .side {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  .panel {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0.5rem 1.25rem 1rem;
  }

  #panel-export {
    padding-bottom: 0;
  }

  .sounds:not([hidden]) {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }

  /* A split screen, or the keyboard is open: the edit view scrolls as a whole. */
  @media (max-height: 36rem) and (max-width: 35.99rem) {
    .song.edit {
      overflow: auto;
    }

    .edit .canvas {
      flex-basis: 7rem;
    }

    .edit .side,
    .edit .panel {
      flex: none;
      overflow: visible;
    }

    .edit > :global([role='tablist']) {
      position: sticky;
      bottom: 0;
      margin-top: auto;
    }
  }

  /* A phone on its side: the waveform and the controls next to each other. */
  @media (max-height: 30rem) and (min-width: 36rem) {
    .practice .main {
      display: grid;
      grid-template-rows: auto auto auto 1fr;
      grid-template-columns: 1.1fr minmax(20rem, 1fr);
    }

    .practice .head,
    .practice .alerts {
      grid-column: 1 / -1;
    }

    .practice .controls {
      grid-row: 3 / span 2;
      grid-column: 2;
      padding-block: 0;
    }

    .song.edit:not([hidden]) {
      display: grid;
      grid-template-rows: minmax(0, 1fr) auto;
      grid-template-columns: 1fr 1fr;
    }

    .edit .main {
      overflow: auto;
    }

    .edit > :global([role='tablist']) {
      grid-column: 1 / -1;
    }

    .canvas {
      flex-basis: 7rem;
    }
  }

  /* ── With more room: songs, practice and tools next to each other ──────────────────────── */

  .wide {
    flex-direction: row;
    padding-bottom: env(safe-area-inset-bottom);
  }

  .wide .library {
    --panel: var(--surface);
    display: flex;
    flex: none;
    flex-direction: column;
    width: 17rem;
    background: var(--surface);
  }

  .wide .songs {
    padding: 0 0.75rem;
  }

  .wide .open {
    order: 0;
    padding: 0 0.75rem 0.75rem;
  }

  .wide .button {
    min-height: 3rem;
  }

  .wide .work {
    flex: 1;
  }

  .wide .song {
    flex-direction: row;
  }

  .wide .main {
    flex: 1;
    overflow: auto;
    padding: 0.5rem 0.75rem;
  }

  .wide .side {
    --panel: var(--surface);
    flex: none;
    width: 21rem;
    padding: 0.75rem 0 0;
    background: var(--surface);
  }

  .wide .side > :global([role='tablist']) {
    margin: 0 1rem;
  }

  .wide .panel {
    padding: 1rem 1rem;
  }

  .wide #panel-export {
    padding-bottom: 0;
  }

  .wide .readout {
    display: flex;
  }

  .wide .wave {
    display: flex;
    flex: 1;
    gap: 0.5rem;
    padding: 0 1.25rem;
  }

  .wide .canvas {
    flex-basis: 9rem;
  }

  .wide .tools {
    padding: 0;
  }

  .wide .tools .choice {
    flex: 0 1 24rem;
  }

  /* ── A new version ─────────────────────────────────────────────────────────────────────── */

  /* No display:none when hidden: that would remove the live region from the accessibility tree.
     Empty and unstyled, it takes no space. */
  .update.visible {
    display: flex;
    gap: 1rem;
    align-items: center;
    justify-content: center;
    padding: max(0.75rem, env(safe-area-inset-top)) 1rem 0.75rem;
    background: var(--accent);
    color: var(--on-accent);
  }
</style>
