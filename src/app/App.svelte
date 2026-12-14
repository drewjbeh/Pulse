<script lang="ts">
  import { onMount } from 'svelte'
  import type { RawBeats } from '../core/analysis/engine'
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
  import type { BeatMap, ClickSound, TempoMode } from '../core/beatmap/types'
  import { clickEvents, playedBeats } from '../core/click/events'
  import type { DecodedSong } from '../core/decode/sink'
  import type { Peaks } from '../core/waveform/peaks'
  import { formatTime } from '../core/waveform/view'
  import EditPanel from './editor/EditPanel.svelte'
  import Waveform from './editor/Waveform.svelte'
  import { reloadWithUpdate, updateReady } from '../platform/service-worker'
  import { AnalysisClient } from './analysis-client'
  import type { ReanalyzeOptions } from './editor/types'
  import { releaseEngine, takeEngine, warmEngine } from './engine-warmup'
  import { collectDiagnostics, type DiagnosticGroup } from './diagnostics'
  import { exportWav } from './export-client'
  import { importAudio } from './import'
  import { Player } from './player'
  import { saveFile } from './save'

  type Stage =
    | { kind: 'idle' }
    | { kind: 'decoding'; name: string; progress: number | null }
    | { kind: 'analyzing'; name: string }
    | { kind: 'ready' }
    | { kind: 'error'; message: string }

  let stage = $state<Stage>({ kind: 'idle' })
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
  let analyzed: { engine: string; raw: RawBeats } | null = null
  let reanalyzing = $state<string | null>(null)
  let reanalyzeMessage = $state<string | null>(null)

  // Click and mix settings.
  let accent = $state(true)
  let subdivision = $state<1 | 2 | 3 | 4>(1)
  let sound = $state<ClickSound>('woodblock')
  let musicDb = $state(0)
  let clickDb = $state(-3)
  let exportMode = $state<'click' | 'mix' | 'split'>('mix')
  let splitSide = $state<'L' | 'R'>('L')
  let exporting = $state(false)
  let exportMessage = $state<string | null>(null)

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

  function edit(label: string, command: (map: BeatMap) => BeatMap) {
    if (!history) return
    editMessage = null
    try {
      beatMap = history.apply(label, command)
      historyStep++
    } catch (error) {
      editMessage = error instanceof Error ? error.message : String(error)
    }
  }

  function undo() {
    if (!history?.canUndo) return
    beatMap = history.undo()
    historyStep++
    selectedBeat = null
  }

  function redo() {
    if (!history?.canRedo) return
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
    if (!sourceFile || !history || reanalyzing) return
    const file = sourceFile
    reanalyzeMessage = null
    reanalyzing = 'Decoding …'
    // Playback pauses: its float buffer would push a long song over NFR-6 (Player.releaseAudio).
    player?.releaseAudio()
    playing = false
    const started = performance.now()
    const client = new AnalysisClient()
    const ready = client.load(method).catch(() => undefined) // a failed load shows in analyze
    try {
      const imported = await importAudio(file, { analysisOnly: true })
      reanalyzing = 'Detecting beats …'
      await ready
      const result = await client.analyze(imported.song.analysis, {
        method,
        ...(tempoHint && { tempoHint }),
        sourceSampleRate: imported.song.sourceRate,
        durationSec: imported.durationSec,
      })
      if (sourceFile !== file) return // another song was opened meanwhile
      if (!result.beatMap.beats.length) throw new Error('no beat was found')
      const fresh = result.beatMap
      analyzed = { engine: result.engine, raw: result.raw }
      const hint = tempoHint ? `, hint ${tempoHint} BPM` : ''
      edit(`Re-analyze (${engineName(result.engine)}${hint})`, (m) =>
        mergeReanalysis(keepEdits ? m : { ...m, beats: [] }, fresh),
      )
      selectedBeat = null
      const seconds = ((performance.now() - started) / 1000).toFixed(1)
      reanalyzeMessage = `Re-analyzed with ${engineName(result.engine)} in ${seconds} s: ${fresh.globalBpm.toFixed(1)} BPM. Undo goes back.`
    } catch (error) {
      reanalyzeMessage = `Re-analysis failed: ${error instanceof Error ? error.message : String(error)}`
    } finally {
      client.dispose()
      reanalyzing = null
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

  async function seek(t: number) {
    position = t
    await player?.seek(t)
  }

  function shortcut(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null
    if (target?.closest('input, select, textarea')) return
    const mod = event.ctrlKey || event.metaKey
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
    } else if (mod && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      redo()
    } else if (event.key === ' ' && !target?.closest('button') && player) {
      event.preventDefault()
      void toggle()
    }
  }

  onMount(() => {
    collectDiagnostics()
      .then((result) => (groups = result))
      .catch(
        (error: unknown) =>
          (diagnosticsFailure = error instanceof Error ? error.message : String(error)),
      )
    warmEngine() // no song yet: the next thing is picking one
    return () => {
      releaseEngine()
      void player?.close()
    }
  })

  async function open(file: File) {
    await player?.close()
    player = null
    playing = false
    song = null
    beatMap = null
    peaks = null
    history = null
    selection = null
    selectedBeat = null
    position = 0
    editMessage = null
    exportMessage = null
    reanalyzeMessage = null
    sourceFile = file
    analyzed = null
    title = file.name.replace(/\.[^.]+$/, '')
    stage = { kind: 'decoding', name: file.name, progress: null }
    // The engine warmed up when the app opened or the user reached for a file (engine-warmup.ts);
    // if not, it loads now, while the song decodes.
    const { client: analysis, ready: engineReady } = takeEngine()
    try {
      const imported = await importAudio(file, {
        onProgress: (decoded, total) => {
          if (stage.kind === 'decoding')
            stage = { ...stage, progress: total ? decoded / total : null }
        },
      })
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
        analyzed = { engine: result.engine, raw: result.raw }
        peaks = result.peaks
      } finally {
        analysis.dispose() // the WASM heap never shrinks: a fresh worker per song (SPEC §6.4)
      }
      history = new EditHistory(map)
      beatMap = map
      song = imported.song
      accent = defaultAccent(map) // FR-C5: on only when meter and downbeat are both clear
      const next = new Player(imported.song)
      next.onEnded = () => {
        playing = false
        position = 0
      }
      player = next
      stage = map.beats.length
        ? { kind: 'ready' }
        : { kind: 'error', message: 'No beat was found in this song.' }
    } catch (error) {
      stage = { kind: 'error', message: error instanceof Error ? error.message : String(error) }
    } finally {
      analysis.dispose() // also when decoding failed: the engine's memory goes with the worker
    }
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
    if (!player || reanalyzing) return
    if (player.playing) {
      player.stop()
      playing = false
      position = player.position
    } else {
      await player.play()
      playing = true
    }
  }

  async function exportSong() {
    if (!song) return
    exporting = true
    exportMessage = null
    try {
      const { wav, renderMs } = await exportWav(song, {
        events,
        sound,
        levels,
        mode: exportMode,
        splitClickSide: splitSide,
        musicGainDb: musicDb,
        clickGainDb: clickDb,
        bits: 16,
      })
      const label = { click: 'click', mix: 'click mix', split: `click ${splitSide} split` }[
        exportMode
      ]
      await saveFile(wav, `${title} – ${label}.wav`)
      exportMessage = `Exported (${(wav.size / 1e6).toFixed(1)} MB, rendered in ${renderMs} ms).`
    } catch (error) {
      exportMessage = `Export failed: ${error instanceof Error ? error.message : String(error)}`
    } finally {
      exporting = false
    }
  }

  /**
   * The beat map as JSON (FR-X3), with the clicks as played: what the user checked by ear, and
   * the ground truth for gate B (plan M3).
   */
  async function exportBeats() {
    if (!beatMap) return
    const data = {
      pulse: 1,
      title,
      exportedAt: new Date().toISOString(),
      beatMap,
      clicks: played.map(({ t, barPos }) => ({ t: Math.round(t * 1e4) / 1e4, barPos })),
    }
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' })
    try {
      await saveFile(blob, `${title} – beats.json`)
      exportMessage = `Exported ${played.length} beats as JSON.`
    } catch (error) {
      exportMessage = `Export failed: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  const minutes = (sec: number) =>
    `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`
</script>

<!-- The live region is always in the DOM so screen readers announce content added to it. -->
<div class="update" class:visible={$updateReady} role="status">
  {#if $updateReady}
    A new version of Pulse is ready.
    <button type="button" onclick={() => void reloadWithUpdate()}>Reload</button>
  {/if}
</div>

<svelte:window onkeydown={shortcut} />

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
    <label class="button" onpointerdown={() => warmEngine()} onfocusin={() => warmEngine()}>
      Open audio file
      <input
        type="file"
        accept="audio/*,.mp3,.m4a,.aac,.wav,.aif,.aiff,.aifc,.flac,.ogg,.opus,.webm"
        onchange={picked}
        disabled={stage.kind === 'decoding' || stage.kind === 'analyzing'}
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
    {:else if stage.kind === 'error'}
      <span class="warn">{stage.message}</span>
    {/if}
  </p>

  {#if stage.kind === 'ready' && beatMap && player}
    <section class="song" aria-labelledby="song-title">
      <h2 id="song-title">{title}</h2>
      <p class="hint">{format}, {minutes(player.duration)}</p>
      <dl class="readout">
        <dt>Tempo</dt>
        <dd>
          {beatMap.globalBpm.toFixed(1)} BPM{beatMap.mode === 'fixed' && beatMap.sections.length > 1
            ? ` (${beatMap.sections.length} tempo sections)`
            : ''}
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
          {selectedBeat}
          onseek={(t) => void seek(t)}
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

      <h3>Export WAV</h3>
      <div class="controls">
        <label>
          <select bind:value={exportMode} aria-label="Export">
            <option value="mix">Click and music mixed</option>
            <option value="click">Click only</option>
            <option value="split">Split: click on one side</option>
          </select>
        </label>
        {#if exportMode === 'split'}
          <label>
            Click on
            <select bind:value={splitSide}>
              <option value="L">left</option>
              <option value="R">right</option>
            </select>
          </label>
        {/if}
        <button type="button" onclick={exportSong} disabled={exporting}>
          {exporting ? 'Exporting …' : 'Export'}
        </button>
      </div>
      <div class="controls">
        <button type="button" class="ghost" onclick={exportBeats}>Export beats (JSON)</button>
      </div>
      {#if exportMessage}<p class="hint" role="status">{exportMessage}</p>{/if}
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

  .ghost:disabled {
    opacity: 0.45;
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
