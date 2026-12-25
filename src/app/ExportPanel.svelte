<script lang="ts">
  import { isAudio } from '../core/export/file-name'
  import { exportRate, exportSpeed, type ExportOptions } from '../core/export/plan'
  import Icon from './ui/Icon.svelte'

  /** What to export and how (SPEC §4.6): one file at a time, audio or the beats as data. */
  interface Props {
    options: ExportOptions
    /** The practice loop, whether it is on or not. */
    loop: { length: string; times: string } | null
    speed: number
    songRate: number
    beatsOnly: boolean
    /** How long and how large the file will be, about. */
    estimate: string | null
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
    estimate,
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

  const CONTENT = [
    ['mix', 'Mix', 'click and music'],
    ['click', 'Click only', 'for your own mix'],
    ['split', 'Split', 'click on one side'],
  ] as const

  /** The formats as they are chosen: some of them have a second choice below. */
  const KINDS = [
    ['mp3', 'MP3', ['mp3']],
    ['wav16', 'WAV', ['wav16', 'wav24']],
    ['midi', 'MIDI', ['midi']],
    ['csv', 'More', ['csv', 'audacity']],
  ] as const satisfies [ExportOptions['format'], string, ExportOptions['format'][]][]
  const isOf = (formats: readonly string[]) => formats.includes(options.format)

  let exportButton = $state<HTMLButtonElement>()
  const MUSIC = 'M4 14v8M16 11v14M22 6v24M36 9v18M42 13v10M56 14v8'
  const MUSIC_LOW = 'M4 25v4M12 22v10M20 24v6M28 21v12M36 23v8M44 22v10M52 25v4'
  let cancelButton = $state<HTMLButtonElement>()
  // The Cancel button goes away with the export: don't let the keyboard focus go with it.
  $effect.pre(() => {
    if (!running && cancelButton && document.activeElement === cancelButton) exportButton?.focus()
  })
</script>

<!-- What the drawings on the cards are made of: bars of the music, and clicks. -->
{#snippet drawing(mode: ExportOptions['mode'])}
  <svg viewBox="0 0 60 36" width="60" height="36" aria-hidden="true">
    {#if mode !== 'click'}
      <path class="music" d={mode === 'mix' ? MUSIC : MUSIC_LOW}></path>
    {/if}
    <path
      class="clicks"
      d={mode === 'split' ? 'M10 2v12M30 2v12M50 2v12' : 'M10 4v28M30 4v28M50 4v28'}
    ></path>
  </svg>
{/snippet}

<div class="settings">
  {#if audio}
    <fieldset class="cards">
      <legend>Content</legend>
      {#each CONTENT as [value, name, about] (value)}
        <label>
          <input type="radio" name="content" {value} bind:group={options.mode} />
          <span>{@render drawing(value)}{name} <small>{about}</small></span>
        </label>
      {/each}
    </fieldset>
  {/if}

  <fieldset>
    <legend>Format</legend>
    <div class="choice">
      {#each KINDS as [value, label, formats] (value)}
        <label>
          <input
            type="radio"
            name="format"
            {value}
            checked={isOf(formats)}
            onchange={() => (options.format = value)}
          />
          <span>{label}</span>
        </label>
      {/each}
    </div>
  </fieldset>

  <fieldset>
    <legend>Range</legend>
    <div class="choice">
      <!-- Without a loop the choice is kept for the next one, and the whole song is exported. -->
      {#each ['full', 'loop'] as const as value (value)}
        <label>
          <input
            type="radio"
            name="range"
            {value}
            checked={(loop ? options.range : 'full') === value}
            disabled={value === 'loop' && !loop}
            onchange={() => (options.range = value)}
          />
          <span>
            {#if value === 'full'}Whole song{:else}
              Loop ({loop?.length ?? 'none set'}){#if loop}<small>{loop.times}</small>{/if}
            {/if}
          </span>
        </label>
      {/each}
    </div>
  </fieldset>

  <div>
    {#if isOf(['csv', 'audacity'])}
      <label class="row">
        File
        <select bind:value={options.format}>
          <option value="csv">CSV table</option>
          <option value="audacity">Audacity labels</option>
        </select>
      </label>
    {/if}
    {#if audio && options.mode === 'split'}
      <label class="row">
        Click on
        <select bind:value={options.splitClickSide}>
          <option value="L">left</option>
          <option value="R">right</option>
        </select>
      </label>
    {/if}
    {#if speed !== 1}
      <label class="row">
        At {Math.round(speed * 100)}% speed
        <input
          type="checkbox"
          class="switch"
          checked={slowed}
          onchange={(event) => (options.applySpeed = event.currentTarget.checked)}
        />
      </label>
    {/if}
    <label class="row">
      Start with
      <select bind:value={options.countInBars}>
        <option value={0}>The music</option>
        <option value={1}>{beatsOnly ? '4 beats' : '1 bar'} count-in</option>
        <option value={2}>{beatsOnly ? '8 beats' : '2 bars'} count-in</option>
      </select>
    </label>
    {#if options.format === 'mp3'}
      <label class="row">
        Quality
        <select bind:value={options.mp3Kbps}>
          {#each [128, 192, 256, 320] as const as kbps (kbps)}
            <option value={kbps}>{kbps} kbps</option>
          {/each}
        </select>
      </label>
    {:else if audio}
      <label class="row">
        Quality
        <select bind:value={options.format}>
          <option value="wav16">16-bit</option>
          <option value="wav24">24-bit</option>
        </select>
      </label>
    {/if}
    {#if audio}
      <label class="row">
        Sample rate
        <select bind:value={options.sampleRate}>
          <option value="source">Automatic ({songRateUsed / 1000} kHz)</option>
          <option value={44100}>44.1 kHz</option>
          <option value={48000}>48 kHz</option>
        </select>
      </label>
    {/if}
  </div>

  <button type="button" onclick={onexportbeats} aria-disabled={running}>
    Export beats (JSON)
  </button>
</div>

<div class="go">
  {#if running}
    <div class="running">
      <progress value={progress} aria-label="Export progress"></progress>
      <span>{Math.round((progress ?? 0) * 100)}%</span>
      <button type="button" bind:this={cancelButton} onclick={oncancel}>Cancel</button>
    </div>
  {:else if estimate}
    <p class="hint">{estimate}</p>
  {/if}
  <!-- Always in the DOM, so that what is put into it is announced. -->
  <p class={message?.warn ? 'warn' : 'hint'} role="status">{message?.text ?? ''}</p>
  <button
    type="button"
    class="primary"
    bind:this={exportButton}
    onclick={onexport}
    disabled={blocked}
    aria-disabled={running}
  >
    <Icon name="export" />Export
  </button>
</div>

<style>
  .settings {
    display: grid;
    gap: 1.25rem;
    padding-block: 0.5rem 1rem;
  }

  .cards {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 0.6rem;
  }

  .cards label {
    position: relative;
    display: flex;
  }

  .cards input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  .cards span {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: center;
    padding: 0.9rem 0.25rem 0.75rem;
    border: 1.5px solid var(--line);
    border-radius: 0.875rem;
    background: var(--surface);
    font-weight: 600;
    text-align: center;
  }

  .cards :checked + span {
    border-color: var(--accent);
    background: var(--raised);
  }

  .cards :focus-visible + span {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }

  svg {
    margin-bottom: 0.5rem;
  }

  path {
    fill: none;
    stroke-linecap: round;
    stroke-width: 3;
  }

  .music {
    stroke: var(--wave);
  }

  .clicks {
    stroke: var(--accent);
  }

  .settings > button {
    justify-self: start;
  }

  /* Always in reach, below the settings that scroll. */
  .go {
    position: sticky;
    bottom: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.5rem;
    padding-block: 0.75rem;
    background: var(--panel, var(--bg));
    text-align: center;
  }

  .go p {
    margin: 0;
    overflow-wrap: anywhere;
    font-size: 0.95rem;
  }

  .go p:empty {
    display: contents;
  }

  .go .primary {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    justify-content: center;
    min-height: 3.75rem;
    border-radius: 1rem;
    font-size: 1.1rem;
  }

  /* No room to keep it in reach. */
  @media (max-height: 30rem) {
    .go {
      position: static;
    }
  }

  .running {
    display: flex;
    gap: 0.75rem;
    align-items: center;
  }

  .running span {
    min-width: 2.6rem;
    font-variant-numeric: tabular-nums;
  }

  progress {
    flex: 1;
    min-width: 0;
    accent-color: var(--accent);
  }
</style>
