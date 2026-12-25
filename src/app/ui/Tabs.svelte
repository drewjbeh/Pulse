<script lang="ts" generics="T extends string">
  import Icon, { type IconName } from './Icon.svelte'

  /** A row of tabs; ← → Home End move between them, as in any tab list. */
  interface Props {
    label: string
    tabs: readonly { id: T; label: string; icon?: IconName }[]
    /** Null while something else is shown. */
    selected: T | null
    /** The id of the panel a tab shows. */
    panel: (id: T) => string
    look?: 'bar' | 'segments'
    onselect: (id: T) => void
  }
  const { label, tabs, selected, panel, look = 'segments', onselect }: Props = $props()

  let list = $state<HTMLElement>()
  const reachable = $derived(tabs.some((tab) => tab.id === selected) ? selected : tabs[0]?.id)

  function keydown(event: KeyboardEvent) {
    const at = tabs.findIndex((tab) => tab.id === reachable)
    const to = {
      ArrowLeft: (at + tabs.length - 1) % tabs.length,
      ArrowRight: (at + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key]
    if (to === undefined) return
    event.preventDefault()
    onselect(tabs[to]!.id)
    list?.querySelectorAll<HTMLElement>('[role=tab]')[to]?.focus()
  }
</script>

<div
  class={look}
  role="tablist"
  aria-label={label}
  tabindex="-1"
  bind:this={list}
  onkeydown={keydown}
>
  {#each tabs as tab (tab.id)}
    <button
      type="button"
      role="tab"
      id="tab-{panel(tab.id)}"
      aria-selected={tab.id === selected}
      aria-controls={panel(tab.id)}
      tabindex={tab.id === reachable ? 0 : -1}
      onclick={() => onselect(tab.id)}
    >
      {#if tab.icon}<Icon name={tab.icon} />{/if}
      {tab.label}
    </button>
  {/each}
</div>

<style>
  div {
    display: flex;
  }

  button {
    flex: 1;
    min-width: 0;
    background: transparent;
    color: var(--text-muted);
    font-weight: 600;
  }

  .segments {
    gap: 0.25rem;
    padding: 0.25rem;
    border-radius: 0.875rem;
    background: var(--well);
  }

  .segments button {
    min-height: 2.75rem;
    padding: 0 0.25rem;
    border-radius: 0.625rem;
    font-size: 0.95rem;
  }

  .segments [aria-selected='true'] {
    background: var(--raised);
    color: var(--text);
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }

  .bar {
    background: var(--surface);
    border-top: 1px solid var(--line);
    /* Android's own buttons are drawn over the page. */
    padding-bottom: env(safe-area-inset-bottom);
  }

  .bar button {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    align-items: center;
    justify-content: center;
    min-height: 4rem;
    border-radius: 0;
    font-size: 0.82rem;
  }

  @media (max-width: 24rem) {
    .segments {
      gap: 0;
    }

    .segments button {
      padding: 0;
      font-size: 0.875rem;
    }
  }

  @media (max-height: 30rem) {
    .bar button {
      flex-direction: row;
      gap: 0.5rem;
      min-height: 2.75rem;
    }
  }

  /* A line as well as the color: no meaning by color alone (NFR-10). */
  .bar [aria-selected='true'] {
    color: var(--accent);
    box-shadow: inset 0 3px 0 var(--accent);
  }

  button:focus-visible {
    outline-offset: -3px;
  }
</style>
