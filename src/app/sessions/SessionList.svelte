<script lang="ts">
  import { tick } from 'svelte'
  import { storageLow, type SessionSummary, type StorageUse } from '../../core/session/session'
  import { formatTime } from '../../core/waveform/view'
  import type { Meter } from '../../core/beatmap/types'
  import { formatBytes } from '../diagnostics'
  import Icon from '../ui/Icon.svelte'

  /** The saved songs on the home screen (SPEC FR-S2, FR-S3). */
  interface Props {
    sessions: SessionSummary[]
    storage: StorageUse | null
    /** Songs whose audio is being copied right now, by id. */
    copying: string[]
    /** The open song, where the list shows beside it: as it is now, not as last saved. */
    current: { id: string; bpm: number; meter: Meter | null; audio: boolean } | null
    onopen: (session: SessionSummary) => void
    onrename: (session: SessionSummary, title: string) => void
    ondelete: (session: SessionSummary) => void
  }
  let { sessions, storage, copying, current, onopen, onrename, ondelete }: Props = $props()

  const rows = $derived(
    sessions.map((row) => (row.id === current?.id ? { ...row, ...current } : row)),
  )

  /** The song whose Rename and Delete show. */
  let menu = $state<string | null>(null)
  let renaming = $state<string | null>(null)
  let deleting = $state<string | null>(null)
  let draft = $state('')
  // A song was opened: what was begun with it here is forgotten.
  const open = $derived(current?.id)
  $effect(() => {
    if (menu === open) menu = null
    if (renaming === open) renaming = null
    if (deleting === open) deleting = null
  })

  const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
  const low = $derived(storage !== null && storageLow(storage))

  function rename(event: SubmitEvent, session: SessionSummary) {
    event.preventDefault()
    const title = draft.trim()
    if (title && title !== session.title) onrename(session, title)
    void back(session, 'rename')
  }

  const focus = (node: HTMLElement) => node.focus()

  /** Closes a row's form or question, and puts the focus back on the button that opened it. */
  async function back(session: SessionSummary, button: 'rename' | 'delete' | 'more') {
    renaming = null
    deleting = null
    if (button === 'more') menu = null
    await tick()
    document.getElementById(`${button}-${session.id}`)?.focus()
  }
</script>

<section aria-labelledby="songs-title">
  <h2 id="songs-title" tabindex="-1">Your songs</h2>
  <ul>
    {#each rows as session (session.id)}
      {@const isOpen = session.id === open}
      <li class:current={isOpen}>
        {#if renaming === session.id && !isOpen}
          <form onsubmit={(event) => rename(event, session)}>
            <input
              type="text"
              aria-label="New name for {session.title}"
              bind:value={draft}
              use:focus
              onkeydown={(event) => event.key === 'Escape' && void back(session, 'rename')}
            />
            <button type="submit" class="primary">Save</button>
            <button type="button" onclick={() => void back(session, 'rename')}>Cancel</button>
          </form>
        {:else}
          <!-- Read out from the title on; the tempo is put before it. -->
          <button
            type="button"
            class="open"
            aria-current={isOpen ? 'true' : undefined}
            onclick={() => onopen(session)}
          >
            <span class="title">{session.title}</span>
            <span class="bpm">{Number(session.bpm.toFixed(1))} <small>BPM</small></span>
            <span class="about">
              {session.meter ? `${session.meter.num}/${session.meter.den}` : 'beats only'} ·
              {formatTime(session.durationSec)} · {day.format(session.openedAt)}
              {#if copying.includes(session.id)}· saving its audio …
              {:else if !session.audio}· audio not saved: open the file again{/if}
            </span>
          </button>
          {#if !isOpen}
            <button
              type="button"
              class="icon"
              id="more-{session.id}"
              aria-label="Options for {session.title}"
              aria-expanded={menu === session.id}
              onclick={() => {
                deleting = null
                menu = menu === session.id ? null : session.id
              }}
            >
              <Icon name="more" />
            </button>
          {/if}
          {#if deleting === session.id && !isOpen}
            <!-- The focus goes to "Keep", so a key held down can't confirm the deletion. -->
            <div class="actions" role="group" aria-labelledby="question-{session.id}">
              <span class="hint" id="question-{session.id}">Delete this song and its edits?</span>
              <button type="button" use:focus onclick={() => void back(session, 'delete')}>
                Keep
              </button>
              <button
                type="button"
                class="primary"
                onclick={() => {
                  deleting = null
                  menu = null
                  ondelete(session)
                }}
              >
                Delete
              </button>
            </div>
          {:else if menu === session.id && !isOpen}
            <div class="actions">
              <button
                type="button"
                id="rename-{session.id}"
                aria-label="Rename {session.title}"
                onkeydown={(event) => event.key === 'Escape' && void back(session, 'more')}
                onclick={() => {
                  renaming = session.id
                  draft = session.title
                }}
              >
                Rename
              </button>
              <button
                type="button"
                id="delete-{session.id}"
                aria-label="Delete {session.title}"
                onkeydown={(event) => event.key === 'Escape' && void back(session, 'more')}
                onclick={() => (deleting = session.id)}
              >
                Delete
              </button>
            </div>
          {/if}
        {/if}
      </li>
    {/each}
  </ul>
  {#if storage}
    <p class={low ? 'warn' : 'hint'}>
      {#if low}Storage is nearly full: delete songs you no longer need.{/if}
      Pulse uses {formatBytes(storage.usage)} of the {formatBytes(storage.quota)} it may use.
      {#if !storage.persisted}
        Saved songs could be cleared if this device runs out of space: export the beats of songs you
        can't afford to lose.
      {/if}
    </p>
  {/if}
</section>

<style>
  h2 {
    margin: 0.5rem 0;
    color: var(--text-muted);
    font-size: 0.95rem;
  }

  h2:focus {
    outline: none;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    border-bottom: 1px solid var(--raised);
  }

  li.current {
    border-radius: 0.75rem;
    background: var(--raised);
  }

  form,
  .actions {
    display: flex;
    flex-wrap: wrap;
    grid-column: 1 / -1;
    gap: 0.5rem;
    align-items: center;
    padding: 0.5rem 0 0.75rem;
  }

  .actions .hint {
    flex: 1 1 100%;
  }

  .actions button {
    flex: 1;
  }

  form input {
    flex: 1 1 10rem;
    min-width: 0;
  }

  .open {
    display: grid;
    grid-template-columns: 4.25rem minmax(0, 1fr);
    gap: 0 0.5rem;
    align-items: center;
    min-height: 4.25rem;
    padding: 0.5rem 0.25rem;
    background: transparent;
    font-weight: 400;
    text-align: start;
  }

  .bpm {
    grid-row: 1 / span 2;
    grid-column: 1;
    font-family: var(--numbers);
    font-size: 2rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1;
  }

  .bpm small {
    display: block;
    font-family: Barlow, system-ui, sans-serif;
    font-size: 0.7rem;
  }

  .title {
    grid-row: 1;
    grid-column: 2;
    align-self: end;
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .about {
    grid-row: 2;
    grid-column: 2;
    align-self: start;
    color: var(--text-muted);
    font-size: 0.9rem;
  }

  section > p {
    margin: 1rem 0;
    font-size: 0.9rem;
  }
</style>
