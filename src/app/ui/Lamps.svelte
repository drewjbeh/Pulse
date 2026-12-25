<script lang="ts">
  /** The beats of the bar as a row of lamps; the one that sounds is lit. */
  interface Props {
    /** Beats in the bar; 1 without bars: that one blinks. */
    count: number
    /** From 1; null while nothing sounds. */
    lit: number | null
    tall?: boolean
  }
  const { count, lit, tall = false }: Props = $props()
</script>

<!-- Not announced: a screen reader can't keep up with the beat, and the click says it. -->
<div class:tall aria-hidden="true">
  {#each { length: count }, i (i)}
    <span class:one={i === 0 && count > 1} class:lit={lit === i + 1}></span>
  {/each}
</div>

<style>
  div {
    display: flex;
    gap: 0.5rem;
  }

  span {
    flex: 1;
    height: 0.875rem;
    border-radius: 0.45rem;
    background: var(--line);
  }

  .tall span {
    height: 1.25rem;
  }

  .one {
    background: var(--accent-dim);
  }

  .lit {
    background: var(--text);
  }

  .one.lit {
    background: var(--accent);
  }
</style>
