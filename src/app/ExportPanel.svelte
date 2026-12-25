<script lang="ts">
  import { isAudio } from '../core/export/file-name'
  import { exportRate, exportSpeed, type ExportOptions } from '../core/export/plan'
  import type { LoopRegion } from '../core/practice/loop'
  import { formatTime } from '../core/waveform/view'

  /** What to export and how (SPEC §4.6): one file at a time, audio or the beats as data. */
  interface Props {
    options: ExportOptions
    /** The practice loop, snapped; whether it is on doesn't matter here. */
    loop: LoopRegion | null
    speed: number
    songRate: number
    beatsOnly: boolean
    /** 0 to 1 while an export runs; null otherwise. */
    progress: number | null
    /** Something else needs the memory: no export can start. */
    blocked: boolean
    message: { text: string; warn: boolean } | null
    onexport: () => void
    oncancel: () => void
    onexportbeats: () => void
  }
  let {
    options = $bindable(),
    loop,
    speed,
    songRate,
    beatsOnly,
    progress,
    blocked,
    message,
    onexport,
    oncancel,
    onexportbeats,
  }: Props = $props()

  const audio = $derived(isAudio(options.format))
  const running = $derived(progress !== null)
  const songRateUsed = $derived(
    exportRate({ format: options.format, sampleRate: 'source' }, songRate),
  )
  const slowed = $derived(exportSpeed(options.applySpeed, speed) !== 1)

  let exportButton = $state<HTMLButtonElement>()
  let cancelButton = $state<HTMLButtonElement>()
  // The Cancel button goes away with the export: don't let the keyboard focus go with it.
  $effect.pre(() => {
    if (!running && cancelButton && document.activeElement === cancelButton) exportButton?.focus()
  })
</script>

<h3 id="export-title">Export</h3>
<div class="controls">
  <label>
    Format
    <select bind:value={options.format}>
      <optgroup label="Audio">
        <option value="wav16">WAV, 16-bit</option>
        <option value="wav24">WAV, 24-bit</option>
        <option value="mp3">MP3</option>
      </optgroup>
      <optgroup label="Beats">
        <option value="midi">MIDI click track</option>
        <option value="csv">CSV table</option>
        <option value="audacity">Audacity labels</option>
      </optgroup>
    </select>
  </label>
  {#if audio}
    <label>
      Content
      <select bind:value={options.mode}>
        <option value="mix">Click and music mixed</option>
        <option value="click">Click only</option>
        <option value="split">Split: click on one side</option>
      </select>
    </label>
    {#if options.mode === 'split'}
      <label>
        Click on
        <select bind:value={options.splitClickSide}>
          <option value="L">left</option>
          <option value="R">right</option>
        </select>
      </label>
    {/if}
    {#if options.format === 'mp3'}
      <label>
        Quality
        <select bind:value={options.mp3Kbps}>
          {#each [128, 192, 256, 320] as const as kbps (kbps)}
            <option value={kbps}>{kbps} kbps</option>
          {/each}
        </select>
      </label>
    {/if}
    <label>
      Sample rate
      <select bind:value={options.sampleRate}>
        <option value="source">Automatic ({songRateUsed / 1000} kHz)</option>
        <option value={44100}>44.1 kHz</option>
        <option value={48000}>48 kHz</option>
      </select>
    </label>
  {/if}
  <label>
    Range
    <!-- Without a loop the choice is kept for the next one, and the whole song is exported. -->
    <select
      value={loop ? options.range : 'full'}
      onchange={(event) => (options.range = event.currentTarget.value === 'loop' ? 'loop' : 'full')}
    >
      <option value="full">Whole song</option>
      <option value="loop" disabled={!loop}>
        {loop
          ? `Loop, ${formatTime(loop.start, 0.1)}–${formatTime(loop.end, 0.1)}`
          : 'Loop (none set)'}
      </option>
    </select>
  </label>
  <label>
    Start with
    <select bind:value={options.countInBars}>
      <option value={0}>The music</option>
      <option value={1}>{beatsOnly ? '4 beats' : '1 bar'} count-in</option>
      <option value={2}>{beatsOnly ? '8 beats' : '2 bars'} count-in</option>
    </select>
  </label>
  {#if speed !== 1}
    <label>
      <input
        type="checkbox"
        checked={slowed}
        onchange={(event) => (options.applySpeed = event.currentTarget.checked)}
      />
      At {Math.round(speed * 100)}% speed
    </label>
  {/if}
</div>
<div class="controls">
  <button
    type="button"
    bind:this={exportButton}
    onclick={onexport}
    disabled={blocked}
    aria-disabled={running}
  >
    Export
  </button>
  {#if running}
    <progress value={progress} aria-label="Export progress"></progress>
    <span class="percent">{Math.round((progress ?? 0) * 100)}%</span>
    <button type="button" class="ghost" bind:this={cancelButton} onclick={oncancel}>
      Cancel
    </button>
  {/if}
  <button type="button" class="ghost" onclick={onexportbeats} aria-disabled={running}>
    Export beats (JSON)
  </button>
</div>
<!-- Always in the DOM, so that what is put into it is announced. -->
<p class={message?.warn ? 'warn' : 'hint'} role="status">{message?.text ?? ''}</p>

<style>
  h3 {
    margin: 1.5rem 0 0.5rem;
    font-size: 0.85rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem 1.25rem;
    align-items: center;
  }

  .controls + .controls {
    margin-top: 0.75rem;
  }

  label {
    display: inline-flex;
    gap: 0.4rem;
    align-items: center;
  }

  progress {
    width: 8rem;
    accent-color: var(--accent);
  }

  .percent {
    min-width: 3rem;
    font-variant-numeric: tabular-nums;
  }

  .ghost {
    min-height: 2.25rem;
    padding: 0 0.75rem;
    background: transparent;
    color: var(--text);
    border: 1px solid var(--text-muted);
  }

  button[aria-disabled='true'] {
    opacity: 0.45;
  }

  .hint,
  .warn {
    margin: 0.5rem 0 0;
    color: var(--text-muted);
  }

  .warn {
    color: var(--warn);
  }
</style>
