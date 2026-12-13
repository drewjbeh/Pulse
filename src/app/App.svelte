<script lang="ts">
  import { onMount } from 'svelte'
  import { defaultAccent, METER_CONFIDENCE_MIN } from '../core/analysis/post/build'
  import type { BeatMap, ClickSound, TempoMode } from '../core/beatmap/types'
  import { clickEvents, playedBeats } from '../core/click/events'
  import type { DecodedSong } from '../core/decode/sink'
  import { reloadWithUpdate, updateReady } from '../platform/service-worker'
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
  let player = $state.raw<Player | null>(null)
  let playing = $state(false)

  // Click and mix settings.
  let mode = $state<TempoMode>('fixed')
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

  const events = $derived(
    beatMap ? clickEvents(playedBeats(beatMap, mode), { subdivision, accentDownbeat: accent }) : [],
  )
  const meterLabel = $derived.by(() => {
    const meter = beatMap?.sections[0]?.meter
    return meter ? `${meter.num}/${meter.den}` : 'beats only'
  })

  $effect(() => player?.setClick({ events, sound, levels }))
  $effect(() => player?.setVolumes(musicDb, clickDb))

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
    exportMessage = null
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
        map = (
          await analysis.analyze(imported.song.analysis, {
            sourceSampleRate: imported.song.sourceRate,
            durationSec: imported.durationSec,
          })
        ).beatMap
      } finally {
        analysis.dispose() // the WASM heap never shrinks: a fresh worker per song (SPEC §6.4)
      }
      beatMap = map
      song = imported.song
      mode = map.suggestedMode
      accent = defaultAccent(map) // FR-C5: on only when meter and downbeat are both clear
      const next = new Player(imported.song)
      next.onEnded = () => (playing = false)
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
    if (!player) return
    if (player.playing) {
      player.stop()
      playing = false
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
          {beatMap.globalBpm.toFixed(1)} BPM{mode === 'fixed' && beatMap.sections.length > 1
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
        <button type="button" class="play" onclick={toggle}>{playing ? 'Stop' : 'Play'}</button>

        <fieldset>
          <legend>Tempo mode</legend>
          {#each ['fixed', 'follow'] as const as option (option)}
            <label>
              <input type="radio" name="mode" value={option} bind:group={mode} />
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
