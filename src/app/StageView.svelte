<script lang="ts">
  import { MAX_SPEED, MIN_SPEED } from '../core/beatmap/timing'
  import type { LoopRegion } from '../core/practice/loop'
  import type { Peaks } from '../core/waveform/peaks'
  import { formatTime } from '../core/waveform/view'
  import Icon from './ui/Icon.svelte'
  import Lamps from './ui/Lamps.svelte'
  import Overview from './ui/Overview.svelte'

  /** The song at the drum kit: one big number to read from a distance, and big buttons. */
  interface Props {
    title: string
    bpm: number
    /** As in the ruler; null before the first bar and without bars. */
    bar: number | null
    beatCount: number
    /** The beat that sounds; in the count-in, the one that is counted. */
    beat: number | null
    counting: boolean
    beatsOnly: boolean
    playing: boolean
    blocked: boolean
    speed: number
    loopOn: boolean
    noLoop: boolean
    loop: LoopRegion | null
    loopText: string
    countInText: string
    countInOn: boolean
    peaks: Peaks | null
    duration: number
    position: number
    message: string | null
    /** What else goes on: an export, a new analysis. */
    running: string | null
    onleave: () => void
    ontoggle: () => void
    onspeed: (steps: number) => void
    onloop: () => void
    oncountin: () => void
  }
  const {
    title,
    bpm,
    bar,
    beatCount,
    beat,
    counting,
    beatsOnly,
    playing,
    blocked,
    speed,
    loopOn,
    noLoop,
    loop,
    loopText,
    countInText,
    countInOn,
    peaks,
    duration,
    position,
    message,
    running,
    onleave,
    ontoggle,
    onspeed,
    onloop,
    oncountin,
  }: Props = $props()

  const focus = (node: HTMLElement) => node.focus()
</script>

<section class="stage-view" aria-label="Stage view">
  <header>
    <button type="button" class="icon" aria-label="Leave the stage view" onclick={onleave}>
      <Icon name="back" />
    </button>
    <h2>{title}</h2>
  </header>

  <div class="count">
    <div class="line">
      <span>{counting ? 'Count-in' : bar === null ? '' : `Bar ${bar}`}</span>
      <span>{bpm.toFixed(1)} <small>BPM</small></span>
    </div>
    <!-- Not announced: see Lamps. -->
    <div class="number" class:counting aria-hidden="true">
      {#if beatsOnly && !counting}
        <span class="dot" class:lit={beat === 1}></span>
      {:else}
        <span>{beat ?? '–'}</span>
      {/if}
    </div>
    <Lamps count={beatCount} lit={beat} tall />
    {#if peaks}<Overview {peaks} {duration} {position} {loop} {loopOn} />{/if}
    <div class="line small">
      <span>{loop && loopOn ? `Loop: ${loopText}` : ''}</span>
      <span>{formatTime(position)} of {formatTime(duration)}</span>
    </div>
    {#if message}<p role="alert">{message}</p>{/if}
    {#if running}<p class="hint">{running}</p>{/if}
  </div>

  <div class="pads">
    <div class="speed" role="group" aria-label="Speed">
      <button
        type="button"
        aria-label="5% slower"
        aria-disabled={speed <= MIN_SPEED}
        onclick={() => onspeed(-1)}
      >
        <Icon name="minus" size={36} />
      </button>
      <span><output>{Math.round(speed * 100)}%</output><small>speed</small></span>
      <button
        type="button"
        aria-label="5% faster"
        aria-disabled={speed >= MAX_SPEED}
        onclick={() => onspeed(1)}
      >
        <Icon name="plus" size={36} />
      </button>
    </div>
    <div class="go">
      <button type="button" class="primary" disabled={blocked} use:focus onclick={ontoggle}>
        <Icon name={playing ? 'stop' : 'play'} size={40} />{playing ? 'Stop' : 'Play'}
      </button>
      <div>
        <button
          type="button"
          class="toggle"
          aria-label="Loop"
          aria-pressed={loopOn}
          disabled={noLoop}
          onclick={onloop}
        >
          {#if loopOn}<Icon name="check" size={18} />{/if}Loop
        </button>
        <button
          type="button"
          class="toggle"
          class:on={countInOn}
          aria-label="Count-in: {countInText}"
          onclick={oncountin}
        >
          Count-in<small>{countInText}</small>
        </button>
      </div>
    </div>
  </div>
</section>

<style>
  .stage-view {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.75rem;
    min-height: 0;
    overflow: auto;
    padding: 0.5rem 1.25rem max(1.25rem, env(safe-area-inset-bottom));
  }

  header {
    display: grid;
    grid-template-columns: 2.75rem 1fr 2.75rem;
    align-items: center;
    margin: 0 -0.75rem;
  }

  h2 {
    margin: 0;
    overflow: hidden;
    color: var(--text-muted);
    font-size: 1rem;
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .count {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.75rem;
    min-height: 19rem;
  }

  .line {
    display: flex;
    justify-content: space-between;
    min-height: 2.4rem;
    font-family: var(--numbers);
    font-size: 2.1rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1.1;
  }

  p {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .line.small {
    min-height: 1.3rem;
    color: var(--text-muted);
    font-family: inherit;
    font-size: 0.95rem;
    font-weight: 400;
  }

  .number {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;
    min-height: 0;
    /* The number is as large as there is room for. */
    container-type: size;
    font-family: var(--numbers);
    font-weight: 600;
    line-height: 1;
  }

  .number.counting {
    color: var(--accent);
  }

  .number span {
    font-size: min(125cqh, 90cqw);
  }

  .dot {
    width: min(80cqh, 60cqw);
    aspect-ratio: 1;
    border-radius: 50%;
    background: var(--line);
  }

  .dot.lit {
    background: var(--text);
  }

  .pads {
    display: grid;
    gap: 0.75rem;
  }

  .speed {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .speed > span {
    display: grid;
    text-align: center;
  }

  .speed output {
    font-family: var(--numbers);
    font-size: 3.4rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 0.95;
  }

  .speed button {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 6rem;
    height: 5.25rem;
    border-radius: 1.1rem;
  }

  .go {
    display: grid;
    grid-template-columns: 1fr 7rem;
    gap: 0.625rem;
  }

  .go .primary {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    justify-content: center;
    min-height: 7.25rem;
    border-radius: 1.4rem;
    font-size: 1.9rem;
  }

  .go > div {
    display: grid;
    gap: 0.625rem;
  }

  .toggle {
    display: flex;
    flex-wrap: wrap;
    gap: 0 0.25rem;
    align-content: center;
    align-items: center;
    justify-content: center;
    min-height: 3.5rem;
    padding: 0 0.25rem;
    border: 1.5px solid var(--line);
    background: var(--surface);
  }

  .toggle small {
    flex-basis: 100%;
    line-height: 1.1;
  }

  .toggle[aria-pressed='true'],
  .toggle.on {
    border-color: var(--accent);
  }

  /* A phone on its side, or a computer: the number and the buttons next to each other. */
  @media (min-aspect-ratio: 5/4) and (min-width: 36rem) {
    .stage-view {
      display: grid;
      grid-template-rows: auto 1fr;
      grid-template-columns: 1.4fr minmax(19rem, 1fr);
      gap: 0.5rem 2rem;
    }

    header {
      grid-column: 1 / -1;
    }

    .count {
      min-height: 15rem;
    }

    .pads {
      align-content: center;
    }
  }
</style>
