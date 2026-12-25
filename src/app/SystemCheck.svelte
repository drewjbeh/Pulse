<script lang="ts">
  import type { DiagnosticGroup } from './diagnostics'

  /** What this device can do, for finding out why something doesn't work. */
  interface Props {
    groups: DiagnosticGroup[] | null
    failure: string | null
  }
  const { groups, failure }: Props = $props()

  let dialog = $state<HTMLDialogElement>()

  export const open = () => dialog?.showModal()
  /** True if it was open. */
  export function close(): boolean {
    if (!dialog?.open) return false
    dialog.close()
    return true
  }
</script>

<dialog bind:this={dialog} aria-labelledby="check-title">
  <div class="head">
    <h2 id="check-title">System check</h2>
    <button type="button" onclick={() => dialog?.close()}>Close</button>
  </div>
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
</dialog>

<style>
  dialog {
    width: min(40rem, 100vw - 1.5rem);
    max-height: calc(100dvh - 3rem);
    padding: 1rem 1.25rem 1.5rem;
    border: 1px solid var(--line);
    border-radius: 1rem;
    background: var(--surface);
    color: var(--text);
  }

  dialog::backdrop {
    background: rgb(0 0 0 / 0.6);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  h2 {
    margin: 0;
    font-size: 1.25rem;
  }

  h3 {
    margin: 1.25rem 0 0.5rem;
  }

  dl {
    display: grid;
    grid-template-columns: minmax(8rem, 1fr) 2fr;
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

  dd.warn {
    color: var(--warn);
  }
</style>
