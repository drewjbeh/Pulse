<script lang="ts">
  import { MAX_SPEED, MIN_SPEED, stepSpeed } from '../core/beatmap/timing'
  import type { PracticeSettings } from '../core/beatmap/types'
  import Icon from './ui/Icon.svelte'
  import Lamps from './ui/Lamps.svelte'

  /** The practice controls (SPEC §4.4), large enough to hit with a stick in the hand. */
  interface Props {
    playing: boolean
    /** No playback now: the song is being analyzed again. */
    blocked: boolean
    beatCount: number
    beat: number | null
    beatsOnly: boolean
    loopOn: boolean
    /** Off, and there is nothing to loop. */
    noLoop: boolean
    loopText: string
    countInBars: PracticeSettings['countInBars']
    speed: number
    musicDb: number
    clickDb: number
    ontoggle: () => void
    onloop: () => void
    onspeed: (steps: number) => void
  }
  let {
    playing,
    blocked,
    beatCount,
    beat,
    beatsOnly,
    loopOn,
    noLoop,
    loopText,
    countInBars = $bindable(),
    speed = $bindable(),
    musicDb = $bindable(),
    clickDb = $bindable(),
    ontoggle,
    onloop,
    onspeed,
  }: Props = $props()

  const percent = $derived(Math.round(speed * 100))
  const fill = (value: number, min: number, max: number) =>
    `${((value - min) / (max - min)) * 100}%`
  const sign = (db: number) => (db < 0 ? `−${-db}` : db > 0 ? `+${db}` : '0')
</script>

<div class="practice">
  <Lamps count={beatCount} lit={beat} />

  <div class="transport">
    <button
      type="button"
      class="chip"
      aria-label="Loop"
      aria-pressed={loopOn}
      disabled={noLoop}
      title="Loop on or off (L)"
      onclick={onloop}
    >
      <span class="name">
        {#if loopOn}<Icon name="check" size={18} />{/if}Loop
      </span>
      <span class="state">{loopText}</span>
    </button>
    <button
      type="button"
      class="play primary"
      aria-label={playing ? 'Stop' : 'Play'}
      title="{playing ? 'Stop' : 'Play'} (Space)"
      disabled={blocked}
      onclick={ontoggle}
    >
      <Icon name={playing ? 'stop' : 'play'} size={44} />
    </button>
    <label class="chip" class:on={countInBars > 0}>
      <span class="name">
        {#if countInBars > 0}<Icon name="check" size={18} />{/if}Count-in
      </span>
      <select bind:value={countInBars}>
        <option value={0}>Off</option>
        <option value={1}>{beatsOnly ? '4 beats' : '1 bar'}</option>
        <option value={2}>{beatsOnly ? '8 beats' : '2 bars'}</option>
      </select>
    </label>
  </div>

  <div class="speed" role="group" aria-label="Speed">
    <button
      type="button"
      aria-label="5% slower"
      title="5% slower (,)"
      aria-disabled={speed <= MIN_SPEED}
      onclick={() => onspeed(-1)}
    >
      <Icon name="minus" size={28} />
    </button>
    <label>
      <span class="value">Speed <output>{percent}%</output></span>
      <input
        type="range"
        min={MIN_SPEED * 100}
        max={MAX_SPEED * 100}
        step="5"
        value={percent}
        style:--fill={fill(percent, MIN_SPEED * 100, MAX_SPEED * 100)}
        oninput={(event) => (speed = stepSpeed(event.currentTarget.valueAsNumber / 100, 0))}
      />
    </label>
    <button
      type="button"
      aria-label="5% faster"
      title="5% faster (.)"
      aria-disabled={speed >= MAX_SPEED}
      onclick={() => onspeed(1)}
    >
      <Icon name="plus" size={28} />
    </button>
  </div>

  <div class="mixer">
    <label>
      <span>Music</span>
      <input
        type="range"
        min="-30"
        max="6"
        step="1"
        bind:value={musicDb}
        style:--fill={fill(musicDb, -30, 6)}
      />
      <output>{sign(musicDb)} dB</output>
    </label>
    <label>
      <span>Click</span>
      <input
        type="range"
        min="-30"
        max="6"
        step="1"
        bind:value={clickDb}
        style:--fill={fill(clickDb, -30, 6)}
      />
      <output>{sign(clickDb)} dB</output>
    </label>
  </div>
</div>

<style>
  .practice {
    display: grid;
    gap: 0.75rem;
  }

  .transport {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    gap: 0.875rem;
    align-items: center;
  }

  .chip {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    align-items: center;
    justify-content: center;
    min-width: 0;
    height: 4rem;
    padding: 0 0.25rem;
    border: 1.5px solid var(--line);
    border-radius: 0.875rem;
    background: var(--surface);
  }

  .chip[aria-pressed='true'],
  .chip.on {
    border-color: var(--accent);
  }

  .name {
    display: flex;
    gap: 0.25rem;
    align-items: center;
    font-weight: 600;
  }

  .state {
    color: var(--text-muted);
    font-size: 0.85rem;
    font-weight: 400;
  }

  /* The whole chip opens the choice. */
  .chip select {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    padding: 1.7rem 0 0;
    border: 0;
    border-radius: inherit;
    background: transparent;
    color: var(--text-muted);
    font-size: 0.85rem;
    text-align: center;
    text-align-last: center;
    cursor: pointer;
  }

  .chip select option {
    background: var(--raised);
    color: var(--text);
  }

  .chip .name {
    pointer-events: none;
  }

  label.chip .name {
    margin-bottom: 1.2rem;
  }

  .play {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 5.75rem;
    height: 5.75rem;
    padding: 0;
    border-radius: 50%;
  }

  .speed {
    display: flex;
    gap: 0.75rem;
    align-items: center;
    padding: 0.5rem;
    border-radius: 1rem;
    background: var(--surface);
  }

  .speed button {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 4rem;
    height: 4rem;
    padding: 0;
  }

  .speed label {
    display: grid;
    flex: 1;
    min-width: 0;
  }

  .value {
    display: flex;
    gap: 0.5rem;
    align-items: baseline;
    justify-content: center;
    height: 1.5rem;
    color: var(--text-muted);
  }

  .speed output {
    color: var(--text);
    font-family: var(--numbers);
    font-size: 2.1rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1;
  }

  .speed input {
    width: 100%;
  }

  .mixer label {
    display: grid;
    grid-template-columns: 3rem 1fr 3.4rem;
    gap: 0.75rem;
    align-items: center;
  }

  .mixer input {
    width: 100%;
  }

  .mixer output {
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
    text-align: end;
  }

  @container (min-width: 38rem) {
    .mixer {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 0 2rem;
    }
  }
</style>
