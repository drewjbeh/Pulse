<script lang="ts">
  import { onMount } from 'svelte'
  import { reloadWithUpdate, updateReady } from '../platform/service-worker'
  import { collectDiagnostics, type DiagnosticGroup } from './diagnostics'

  let groups = $state<DiagnosticGroup[] | null>(null)
  let failure = $state<string | null>(null)

  onMount(() => {
    collectDiagnostics()
      .then((result) => (groups = result))
      .catch((error: unknown) => (failure = error instanceof Error ? error.message : String(error)))
  })
</script>

<!-- The live region is always in the DOM so screen readers announce content added to it. -->
<div class="update" class:visible={$updateReady} role="status">
  {#if $updateReady}
    A new version of Pulse is ready.
    <button type="button" onclick={() => void reloadWithUpdate()}>Reload</button>
  {/if}
</div>

<main>
  <header>
    <img src="/pulse.svg" alt="" width="48" height="48" />
    <div>
      <h1>Pulse</h1>
      <p class="tagline">Smart metronome: finds the beat in a song and builds a click track.</p>
    </div>
  </header>

  <section class="open">
    <button type="button" disabled>Open audio file</button>
    <p class="hint">Import arrives in milestone M1.</p>
  </section>

  <section aria-labelledby="system-check">
    <h2 id="system-check">System check</h2>
    {#if failure}
      <p class="warn">System check failed: {failure}</p>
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
  </section>
</main>

<style>
  main {
    max-width: 44rem;
    margin: 0 auto;
    padding: max(1.5rem, env(safe-area-inset-top)) 1.25rem 3rem;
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
    margin: 2rem 0;
  }

  .open button {
    min-height: 3rem;
    padding: 0 1.5rem;
    font-size: 1rem;
  }

  h2 {
    margin-top: 2.5rem;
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
