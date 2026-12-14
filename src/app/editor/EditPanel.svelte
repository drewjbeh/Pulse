<script lang="ts">
  import {
    addBeat,
    applyAlternative,
    applyTempo,
    deleteBeat,
    MAX_BPM,
    MIN_BPM,
    nudge,
    refitRange,
    scaleSectionTempo,
    scaleTempo,
    sectionAt,
    setBpm,
    setMeter,
    shiftDownbeat,
    shiftSectionDownbeat,
    splitSection,
    tapBpm,
    type Range,
  } from '../../core/beatmap/edit'
  import type { BeatMap, Meter } from '../../core/beatmap/types'
  import type { AnalysisMethod } from '../../workers/protocol'
  import type { ReanalyzeOptions } from './types'
  import { formatTime } from '../../core/waveform/view'

  /**
   * The editor's tools (SPEC FR-E3–E5): every change goes through `onedit`, which applies a pure
   * core/beatmap command as one undo step. Range tools act on the selection when there is one,
   * otherwise on the whole song.
   */
  interface Props {
    map: BeatMap
    selection: Range | null
    selectedBeat: number | null
    position: number
    onedit: (label: string, command: (map: BeatMap) => BeatMap) => void
    /** FR-C5: setting a meter by hand switches the accent on. */
    onmeterset: () => void
    onselectbeat: (index: number | null) => void
    onreanalyze: (options: ReanalyzeOptions) => void
    /** Re-tracks the song at a chip's tempo (×2/3, ×3/2), or null where the analysis can't. */
    retrackTempo: (map: BeatMap, bpm: number) => BeatMap | null
    /** What a running re-analysis is doing, or null. */
    reanalyzing: string | null
    reanalyzeMessage: string | null
  }

  const {
    map,
    selection,
    selectedBeat,
    position,
    onedit,
    onmeterset,
    onselectbeat,
    onreanalyze,
    retrackTempo,
    reanalyzing,
    reanalyzeMessage,
  }: Props = $props()

  const METERS: (Meter | null)[] = [
    { num: 2, den: 4 },
    { num: 3, den: 4 },
    { num: 4, den: 4 },
    { num: 5, den: 4 },
    { num: 6, den: 8 },
    { num: 7, den: 8 },
    { num: 12, den: 8 },
    null,
  ]
  const meterKey = (meter: Meter | null) => (meter ? `${meter.num}/${meter.den}` : 'none')
  const meterOf = (key: string) => METERS.find((meter) => meterKey(meter) === key) ?? null

  const follow = $derived(map.mode === 'follow')
  const scope = $derived(
    selection ? `${formatTime(selection[0], 0.1)}–${formatTime(selection[1], 0.1)}` : null,
  )
  const chips = $derived(
    map.bpmCandidates
      .filter((candidate) => Math.abs(candidate.bpm - map.globalBpm) / map.globalBpm > 0.02)
      .slice(0, 4),
  )
  const allMeter = $derived(
    map.sections.every((s) => meterKey(s.meter) === meterKey(map.sections[0]?.meter ?? null))
      ? meterKey(map.sections[0]?.meter ?? null)
      : '',
  )

  // What the field shows: the song's tempo until the user types another.
  let bpmInput = $derived(Number(map.globalBpm.toFixed(1))) // as the readout shows it

  let taps = $state<number[]>([])
  const tapped = $derived(tapBpm(taps))

  function tap() {
    taps = [...taps, performance.now() / 1000].slice(-16)
  }

  function setAllBpm() {
    const bpm = bpmInput
    if (Number.isFinite(bpm)) onedit(`Tempo ${bpm}`, (m) => setBpm(m, bpm))
  }

  function sectionBpm(index: number, value: string) {
    const bpm = Number(value)
    if (Number.isFinite(bpm) && bpm >= MIN_BPM && bpm <= MAX_BPM)
      onedit(`Section ${index + 1} tempo ${bpm}`, (m) => setBpm(m, bpm, index))
  }

  function meterAll(key: string) {
    onedit(`Meter ${key}`, (m) => setMeter(m, meterOf(key)))
    if (key !== 'none') onmeterset()
  }

  function meterSection(index: number, key: string) {
    onedit(`Section ${index + 1} meter ${key}`, (m) => setMeter(m, meterOf(key), index))
    if (key !== 'none') onmeterset()
  }

  // Re-analyze: engine, optional tempo hint (the last tap, else the current tempo), edits.
  let method = $state<AnalysisMethod>('auto')
  let hintOn = $state(false)
  let hintBpm = $derived(tapped ?? Math.round(map.globalBpm))
  let keepEdits = $state(true)
  const edited = $derived(map.beats.filter((beat) => beat.userEdited).length)

  function reanalyze() {
    const hint = hintOn && hintBpm >= MIN_BPM && hintBpm <= MAX_BPM ? hintBpm : null
    onreanalyze({ method, tempoHint: hint, keepEdits })
  }

  /** An alternative's level by its factor (tracked interval ÷ the map's). */
  const levelName = (factor: number) =>
    Math.abs(factor - 2) < 0.1
      ? 'half time'
      : Math.abs(factor - 0.5) < 0.05
        ? 'double time'
        : factor < 1
          ? '×3/2 tempo'
          : '×2/3 tempo'

  const range = () => selection ?? undefined
  const where = (label: string) => (scope ? `${label} (${scope})` : label)
</script>

<div class="panel">
  <fieldset>
    <legend>Tempo</legend>
    <label>
      BPM
      <input
        type="number"
        inputmode="decimal"
        min={MIN_BPM}
        max={MAX_BPM}
        step="0.1"
        bind:value={bpmInput}
        onkeydown={(event) => event.key === 'Enter' && setAllBpm()}
      />
    </label>
    <button type="button" class="ghost" onclick={setAllBpm}>Set</button>
    <button
      type="button"
      class="ghost"
      onclick={() => onedit(where('×½'), (m) => scaleTempo(m, 0.5, range()))}
      title={scope ? `Half time in ${scope}` : 'Half time'}
    >
      ×½
    </button>
    <button
      type="button"
      class="ghost"
      onclick={() => onedit(where('×2'), (m) => scaleTempo(m, 2, range()))}
      title={scope ? `Double time in ${scope}` : 'Double time'}
    >
      ×2
    </button>
    {#each chips as chip (chip.bpm)}
      <button
        type="button"
        class="chip"
        onclick={() =>
          onedit(`Tempo ${chip.bpm.toFixed(1)}`, (m) => applyTempo(m, chip.bpm, retrackTempo))}
      >
        {chip.bpm.toFixed(1)}
      </button>
    {/each}
    <button type="button" class="ghost" onclick={tap}>Tap</button>
    {#if tapped}
      <button
        type="button"
        class="chip"
        onclick={() => {
          onedit(`Tempo ${tapped}`, (m) => setBpm(m, tapped))
          taps = []
        }}
      >
        Use {tapped}
      </button>
    {/if}
  </fieldset>

  <fieldset>
    <legend>Bars</legend>
    <label>
      Meter
      <select value={allMeter} onchange={(event) => meterAll(event.currentTarget.value)}>
        {#if allMeter === ''}<option value="" disabled>mixed</option>{/if}
        {#each METERS as meter (meterKey(meter))}
          <option value={meterKey(meter)}>{meter ? meterKey(meter) : 'none (beats only)'}</option>
        {/each}
      </select>
    </label>
    <span class="group" role="group" aria-label="Shift the downbeat">
      Downbeat
      <button
        type="button"
        class="ghost"
        aria-label="Downbeat one beat earlier"
        onclick={() => onedit(where('Downbeat earlier'), (m) => shiftDownbeat(m, -1, range()))}
      >
        ◀
      </button>
      <button
        type="button"
        class="ghost"
        aria-label="Downbeat one beat later"
        onclick={() => onedit(where('Downbeat later'), (m) => shiftDownbeat(m, 1, range()))}
      >
        ▶
      </button>
    </span>
  </fieldset>

  <fieldset>
    <legend>Offset {map.offsetMs > 0 ? '+' : ''}{map.offsetMs} ms</legend>
    {#each [-10, -1, 1, 10] as step (step)}
      <button
        type="button"
        class="ghost"
        onclick={() => onedit(`Nudge ${step} ms`, (m) => nudge(m, step))}
      >
        {step > 0 ? '+' : '−'}{Math.abs(step)} ms
      </button>
    {/each}
  </fieldset>

  <fieldset>
    <legend>Beats</legend>
    {#if follow}
      <button
        type="button"
        class="ghost"
        onclick={() => onedit('Add beat', (m) => addBeat(m, position - m.offsetMs / 1000))}
      >
        Add at playhead
      </button>
      <button
        type="button"
        class="ghost"
        disabled={selectedBeat === null}
        onclick={() => {
          if (selectedBeat === null) return
          onedit('Delete beat', (m) => deleteBeat(m, selectedBeat))
          onselectbeat(null)
        }}
      >
        Delete beat
      </button>
      <button
        type="button"
        class="ghost"
        disabled={!selection}
        onclick={() => selection && onedit(where('Even out'), (m) => refitRange(m, selection))}
      >
        Even out selection
      </button>
      <p class="hint">
        Choose <em>Edit beats</em> above the waveform, then drag a beat to move it or double-tap to add
        one.
      </p>
    {:else}
      <p class="hint">Switch to Follow to move, add or delete single beats.</p>
    {/if}
  </fieldset>

  <fieldset class="sections">
    <legend>Sections</legend>
    <button
      type="button"
      class="ghost"
      onclick={() =>
        onedit(`Split at ${formatTime(position, 0.1)}`, (m) => splitSection(m, position))}
    >
      Split at playhead
    </button>
    <ol>
      {#each map.sections as section, index (section.start)}
        <li class:current={sectionAt(map, position) === index}>
          <span class="start">{formatTime(section.start, 0.1)}</span>
          <select
            aria-label="Meter of section {index + 1}"
            value={meterKey(section.meter)}
            onchange={(event) => meterSection(index, event.currentTarget.value)}
          >
            {#each METERS as meter (meterKey(meter))}
              <option value={meterKey(meter)}>{meter ? meterKey(meter) : 'none'}</option>
            {/each}
          </select>
          {#if !follow && section.bpm}
            <input
              type="number"
              inputmode="decimal"
              step="0.1"
              aria-label="Tempo of section {index + 1}"
              value={section.bpm.toFixed(1)}
              onchange={(event) => sectionBpm(index, event.currentTarget.value)}
            />
          {/if}
          <span class="group" role="group" aria-label="Section {index + 1}">
            {#if section.meter}
              <button
                type="button"
                class="ghost small"
                aria-label="Section {index + 1}: downbeat one beat earlier"
                onclick={() =>
                  onedit(`Section ${index + 1} downbeat earlier`, (m) =>
                    shiftSectionDownbeat(m, index, -1),
                  )}
              >
                ◀
              </button>
              <button
                type="button"
                class="ghost small"
                aria-label="Section {index + 1}: downbeat one beat later"
                onclick={() =>
                  onedit(`Section ${index + 1} downbeat later`, (m) =>
                    shiftSectionDownbeat(m, index, 1),
                  )}
              >
                ▶
              </button>
            {/if}
            <button
              type="button"
              class="ghost small"
              aria-label="Section {index + 1}: half time"
              onclick={() =>
                onedit(`Section ${index + 1} ×½`, (m) => scaleSectionTempo(m, index, 0.5))}
            >
              ×½
            </button>
            <button
              type="button"
              class="ghost small"
              aria-label="Section {index + 1}: double time"
              onclick={() =>
                onedit(`Section ${index + 1} ×2`, (m) => scaleSectionTempo(m, index, 2))}
            >
              ×2
            </button>
          </span>
        </li>
      {/each}
    </ol>
    <p class="hint">
      A section runs to the next one. To change bars or tempo from a point on (say after a break),
      split at the playhead there, then use ◀ ▶ (downbeat) or ×½ ×2 on the new section.
    </p>
  </fieldset>

  <fieldset>
    <legend>Re-analyze</legend>
    <label>
      Engine
      <select bind:value={method}>
        <option value="auto">Best available</option>
        <option value="beatthis">Beat This!</option>
        <option value="degara">Essentia</option>
      </select>
    </label>
    <label>
      <input type="checkbox" bind:checked={hintOn} />
      Tempo hint
    </label>
    {#if hintOn}
      <input
        type="number"
        inputmode="decimal"
        min={MIN_BPM}
        max={MAX_BPM}
        step="1"
        aria-label="Tempo hint in BPM"
        bind:value={hintBpm}
      />
    {/if}
    {#if edited}
      <label>
        <input type="checkbox" bind:checked={keepEdits} />
        Keep my {edited} edited {edited === 1 ? 'beat' : 'beats'}
      </label>
    {/if}
    <button type="button" class="ghost" disabled={reanalyzing !== null} onclick={reanalyze}>
      {reanalyzing ?? 'Re-analyze'}
    </button>
    <p class="hint" role="status">
      {reanalyzeMessage ??
        'Tap along above to use your tempo as the hint. Essentia follows it within ±15%; Beat This! moves to the nearest pulse level. Playback pauses while it runs.'}
    </p>
  </fieldset>

  {#if map.alternatives?.length}
    <fieldset>
      <legend>Other pulse levels</legend>
      {#each map.alternatives as alternative, index (alternative.start)}
        <button
          type="button"
          class="ghost"
          onclick={() =>
            onedit(`Restore ${formatTime(alternative.start)}`, (m) => applyAlternative(m, index))}
        >
          {formatTime(alternative.start)}–{formatTime(alternative.end)}: as tracked ({levelName(
            alternative.factor,
          )})
        </button>
      {/each}
    </fieldset>
  {/if}
</div>

<style>
  .panel {
    display: grid;
    gap: 0.75rem;
    margin: 0.75rem 0 1rem;
  }

  fieldset {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.75rem;
    align-items: center;
    margin: 0;
    padding: 0.4rem 0.75rem 0.75rem;
    border: 1px solid var(--text-muted);
    border-radius: 0.5rem;
  }

  label,
  .group {
    display: inline-flex;
    gap: 0.4rem;
    align-items: center;
  }

  input[type='number'] {
    width: 5.5rem;
  }

  .ghost,
  .chip {
    min-height: 2.25rem;
    padding: 0 0.75rem;
  }

  .chip {
    background: transparent;
    color: var(--accent);
    border: 1px solid var(--accent);
  }

  .ghost {
    background: transparent;
    color: var(--text);
    border: 1px solid var(--text-muted);
  }

  .ghost:disabled {
    opacity: 0.45;
  }

  .hint {
    flex-basis: 100%;
    margin: 0;
    color: var(--text-muted);
  }

  .sections ol {
    flex-basis: 100%;
    display: grid;
    gap: 0.35rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .sections li {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }

  .ghost.small {
    min-width: 2.5rem;
    padding: 0 0.5rem;
  }

  .sections li.current .start {
    color: var(--accent);
  }

  .start {
    min-width: 4.5rem;
    font-variant-numeric: tabular-nums;
  }
</style>
