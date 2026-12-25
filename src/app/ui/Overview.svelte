<script lang="ts">
  import type { LoopRegion } from '../../core/practice/loop'
  import { peakColumns, type Peaks } from '../../core/waveform/peaks'

  /** The whole song as a thin strip: where the loop and the playhead are. Only to look at. */
  interface Props {
    peaks: Peaks
    duration: number
    position: number
    loop: LoopRegion | null
    loopOn: boolean
  }
  const { peaks, duration, position, loop, loopOn }: Props = $props()

  const COLUMNS = 180
  const path = $derived.by(() => {
    const columns = peakColumns(peaks, 0, duration / COLUMNS, COLUMNS)
    let d = ''
    for (let x = 0; x < COLUMNS; x++) {
      const high = Math.max(0.04, columns[2 * x + 1]!)
      const low = Math.min(-0.04, columns[2 * x]!)
      d += `M${2 * x + 1} ${(20 - 19 * high).toFixed(1)}V${(20 - 19 * low).toFixed(1)}`
    }
    return d
  })
  const at = (t: number) => (t / duration) * 100
</script>

<div class="overview" aria-hidden="true">
  <svg viewBox="0 0 {2 * COLUMNS} 40" preserveAspectRatio="none"><path d={path}></path></svg>
  {#if loop}
    <span
      class="loop"
      class:off={!loopOn}
      style:left="{at(loop.start)}%"
      style:width="max(4px, {at(loop.end - loop.start)}%)"
    ></span>
  {/if}
  <span class="playhead" style:left="{at(position)}%"></span>
</div>

<style>
  .overview {
    position: relative;
    height: 2.5rem;
    overflow: hidden;
  }

  svg {
    display: block;
    width: 100%;
    height: 100%;
  }

  path {
    fill: none;
    stroke: var(--wave);
  }

  span {
    position: absolute;
    top: 0;
    bottom: 0;
  }

  .loop {
    background: var(--accent);
    opacity: 0.5;
  }

  .loop.off {
    background: var(--text-muted);
    opacity: 0.3;
  }

  .playhead {
    width: 2px;
    margin-left: -1px;
    background: var(--text);
  }
</style>
