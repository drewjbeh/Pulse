<script lang="ts">
  import { tick } from 'svelte'
  import { storageLow, type SessionSummary, type StorageUse } from '../../core/session/session'
  import { formatTime } from '../../core/waveform/view'
  import { formatBytes } from '../diagnostics'

  /** The saved songs on the home screen (SPEC FR-S2, FR-S3). */
  interface Props {
    sessions: SessionSummary[]
    storage: StorageUse | null
    /** Songs whose audio is being copied right now, by id. */
    copying: string[]
    onopen: (session: SessionSummary) => void
    onrename: (session: SessionSummary, title: string) => void
    ondelete: (session: SessionSummary) => void
  }
  let { sessions, storage, copying, onopen, onrename, ondelete }: Props = $props()

  let renaming = $state<string | null>(null)
  let deleting = $state<string | null>(null)
  let draft = $state('')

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
  async function back(session: SessionSummary, button: 'rename' | 'delete') {
    renaming = null
    deleting = null
    await tick()
    document.getElementById(`${button}-${session.id}`)?.focus()
  }
</script>

<section aria-labelledby="songs-title">
  <h2 id="songs-title" tabindex="-1">Your songs</h2>
  <ul>
    {#each sessions as session (session.id)}
      <li>
        {#if renaming === session.id}
          <form onsubmit={(event) => rename(event, session)}>
            <input
              type="text"
              aria-label="New name for {session.title}"
              bind:value={draft}
              use:focus
              onkeydown={(event) => event.key === 'Escape' && void back(session, 'rename')}
            />
            <button type="submit">Save</button>
            <button type="button" class="ghost" onclick={() => void back(session, 'rename')}>
              Cancel
            </button>
          </form>
        {:else}
          <button type="button" class="open" onclick={() => onopen(session)}>
            <span class="title">{session.title}</span>
            <span class="about">
              {session.bpm.toFixed(1)} BPM ·
              {session.meter ? `${session.meter.num}/${session.meter.den}` : 'beats only'} ·
              {formatTime(session.durationSec)} · opened {day.format(session.openedAt)}
              {#if copying.includes(session.id)}· saving its audio …
              {:else if !session.audio}· audio not saved: open the file again{/if}
            </span>
          </button>
          {#if deleting === session.id}
            <!-- The focus goes to "Keep", so a key held down can't confirm the deletion. -->
            <div class="actions" role="group" aria-labelledby="question-{session.id}">
              <span class="hint" id="question-{session.id}"> Delete this song and its edits? </span>
              <button
                type="button"
                class="ghost"
                use:focus
                onclick={() => void back(session, 'delete')}
              >
                Keep
              </button>
              <button
                type="button"
                onclick={() => {
                  deleting = null
                  ondelete(session)
                }}
              >
                Delete
              </button>
            </div>
          {:else}
            <div class="actions">
              <button
                type="button"
                class="ghost"
                id="rename-{session.id}"
                aria-label="Rename {session.title}"
                onclick={() => {
                  renaming = session.id
                  deleting = null
                  draft = session.title
                }}
              >
                Rename
              </button>
              <button
                type="button"
                class="ghost"
                id="delete-{session.id}"
                aria-label="Delete {session.title}"
                onclick={() => {
                  deleting = session.id
                }}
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
    margin: 1.5rem 0 0.5rem;
    font-size: 1.2rem;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li,
  form {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }

  li {
    padding: 0.5rem 0;
    border-top: 1px solid var(--surface);
  }

  form,
  .open {
    flex: 1 1 18rem;
  }

  /* On a phone the buttons go below the song, together. */
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }

  h2:focus {
    outline: none;
  }

  .open {
    display: grid;
    min-height: 3rem;
    padding: 0.5rem 0.75rem;
    background: var(--surface);
    color: var(--text);
    text-align: start;
  }

  .title {
    overflow-wrap: anywhere;
  }

  .about,
  .hint {
    color: var(--text-muted);
    font-size: 0.9rem;
  }

  input {
    flex: 1 1 10rem;
    min-height: 2.75rem;
    padding: 0 0.5rem;
    border: 1px solid var(--text-muted);
    border-radius: 0.5rem;
    background: var(--bg);
    color: var(--text);
    font: inherit;
  }

  button {
    min-height: 2.75rem;
  }

  .ghost {
    background: transparent;
    color: var(--text);
    border: 1px solid var(--text-muted);
  }

  .warn {
    color: var(--warn);
  }
</style>
