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
    shiftBarsFrom,
    shiftDownbeat,
    shiftSectionDownbeat,
    splitSection,
    startBars,
    tapBpm,
    type Range,
  } from '../../core/beatmap/edit'
  import { METER_CONFIDENCE_MIN } from '../../core/analysis/post/build'
  import type { BeatMap, Meter, TempoMode } from '../../core/beatmap/types'
  import type { AnalysisMethod } from '../../workers/protocol'
  import type { EditPart as Part, ReanalyzeOptions } from './types'
  import type { PlayedBeat } from '../../core/click/events'
  import type { UnevenBar } from '../../core/practice/loop'
  import { formatTime } from '../../core/waveform/view'
  import Icon from '../ui/Icon.svelte'
  import Tabs from '../ui/Tabs.svelte'

  /**
   * The editor's tools (SPEC FR-E3–E5): every change goes through `onedit`, which applies a pure
   * core/beatmap command as one undo step. Range tools act on the selection when there is one,
   * otherwise on the whole song. On a phone one part shows at a time, else all of them.
   */
  interface Props {
    map: BeatMap
    /** The song's file: format, sample rate, channels. */
    source: string
    /** All parts below each other. */
    stacked: boolean
    /** The part that shows, if not all do. */
    part: Part
    selection: Range | null
    selectedBeat: number | null
    position: number
    playing: boolean
    onedit: (label: string, command: (map: BeatMap) => BeatMap) => void
    onmode: (mode: TempoMode) => void
    /** FR-C5: setting a meter by hand switches the accent on. */
    onmeterset: () => void
    onselectbeat: (index: number | null) => void
    /** The beats as they click. */
    played: readonly PlayedBeat[]
    /** The one among them that the tools for beat 1 change, and what to call it. */
    beatHere: number
    beatName: string | null
    uneven: readonly UnevenBar[]
    /** Makes that beat beat 1, or no longer. */
    ontoggle1: () => void
    /** Changes the bars from that beat on; the command gets its index in the map. */
    oneditbars: (label: string, command: (map: BeatMap, index: number) => BeatMap) => void
    ongotobeat: (index: number) => void
    onreanalyze: (options: ReanalyzeOptions) => void
    /** Re-tracks the song at a chip's tempo (×2/3, ×3/2), or null where the analysis can't. */
    retrackTempo: (map: BeatMap, bpm: number) => BeatMap | null
    /** What a running re-analysis is doing, or null. */
    reanalyzing: string | null
    reanalyzeMessage: string | null
  }

  let {
    map,
    source,
    stacked,
    part = $bindable(),
    selection,
    selectedBeat,
    position,
    playing,
    onedit,
    onmode,
    onmeterset,
    onselectbeat,
    played,
    beatHere,
    beatName,
    uneven,
    ontoggle1,
    oneditbars,
    ongotobeat,
    onreanalyze,
    retrackTempo,
    reanalyzing,
    reanalyzeMessage,
  }: Props = $props()

  const PARTS: { id: Part; label: string }[] = [
    { id: 'tempo', label: 'Tempo' },
    { id: 'bars', label: 'Bars' },
    { id: 'beats', label: 'Beats' },
    { id: 'sections', label: 'Sections' },
    { id: 'analysis', label: 'Analysis' },
  ]
  /** What makes a part a tab's panel, where there are tabs. */
  const panelOf = (id: Part) =>
    stacked
      ? { id: `edit-${id}` }
      : {
          id: `edit-${id}`,
          role: 'tabpanel' as const,
          'aria-labelledby': `tab-edit-${id}`,
          hidden: part !== id,
        }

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

  // Beat 1 by hand (FR-E8), from the beat at `beatHere` on.
  const here = $derived(played[beatHere])
  const hereAt = $derived((here?.t ?? 0) - map.offsetMs / 1000)
  const sectionHere = $derived(sectionAt(map, hereAt))
  /** Chosen for the next regular bars; until then, and after them, the meter there. */
  let chosenKey = $state<string | null>(null)
  const barsKey = $derived(
    chosenKey ?? meterKey(map.sections[sectionHere]?.meter ?? { num: 4, den: 4 }),
  )
  /** With a selection around this beat, regular bars stop at its end. */
  const until = $derived(
    selection && selection[0] <= hereAt + 0.05 && selection[1] > hereAt ? selection[1] : null,
  )
  const barsEnd = $derived(
    until !== null
      ? `the end of the selection (${formatTime(until, 0.1)})`
      : `the end of the ${sectionHere < map.sections.length - 1 ? 'section' : 'song'}`,
  )
  const unevenBefore = $derived(uneven.findLast((bar) => bar.index < beatHere))
  const unevenAfter = $derived(uneven.find((bar) => bar.index > beatHere))
  const unevenHere = $derived(
    uneven.find((bar) => bar.index <= beatHere && beatHere < bar.index + bar.beats),
  )

  /** While the song plays, a tool keeps to the beat it was pressed at until it has done its work. */
  let held = false
  /** The pointer is down on a button; a click may follow. */
  let pressed = false

  function hold(event: Event) {
    const tool = event.target instanceof Element && event.target.closest('button, select')
    if (!tool || !here || !playing) return
    pressed = event.type === 'pointerdown' && tool instanceof HTMLButtonElement
    if (selectedBeat !== null) return
    held = true
    onselectbeat(beatHere)
  }

  /** The tools go along with the song again, unless the user chose the beat. */
  function release() {
    if (held) onselectbeat(null)
    held = pressed = false
  }

  /** Let go beside the button: no click comes. */
  const lifted = () => pressed && setTimeout(() => pressed && release(), 100)

  function goTo(index: number) {
    held = false
    ongotobeat(index)
  }

  function regularBars() {
    const meter = meterOf(barsKey)
    if (meter)
      oneditbars(`Bars of ${barsKey} from ${formatTime(hereAt, 0.1)}`, (m, index) =>
        startBars(m, index, meter, until ?? undefined),
      )
    chosenKey = null
    release()
  }

  function shiftLater(delta: 1 | -1) {
    oneditbars(
      `Later bars one beat ${delta < 0 ? 'earlier' : 'later'} from ${formatTime(hereAt, 0.1)}`,
      (m, index) => shiftBarsFrom(m, index, delta),
    )
    release()
  }

  function toggleHere() {
    ontoggle1()
    release()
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

<svelte:window onpointerup={lifted} />

{#if !stacked}
  <Tabs
    label="What to edit"
    tabs={PARTS}
    selected={part}
    panel={(id) => `edit-${id}`}
    onselect={(id) => (part = id)}
  />
{/if}

<div class="part" {...panelOf('tempo')}>
  <fieldset>
    <legend>Tempo{scope ? `, ×½ and ×2 in ${scope}` : ''}</legend>
    <div class="bpm">
      <label>
        <input
          type="number"
          inputmode="decimal"
          min={MIN_BPM}
          max={MAX_BPM}
          step="0.1"
          bind:value={bpmInput}
          onkeydown={(event) => event.key === 'Enter' && setAllBpm()}
        />
        BPM
      </label>
      <button type="button" onclick={setAllBpm}>Set</button>
      <button type="button" class="tap" onclick={tap}>Tap</button>
    </div>
    {#if tapped}
      <button
        type="button"
        class="primary"
        onclick={() => {
          onedit(`Tempo ${tapped}`, (m) => setBpm(m, tapped))
          taps = []
        }}
      >
        Use {tapped} BPM
      </button>
    {/if}
    <div class="group">
      <button
        type="button"
        onclick={() => onedit(where('×½'), (m) => scaleTempo(m, 0.5, range()))}
        title={scope ? `Half time in ${scope}` : 'Half time'}
      >
        ×½
      </button>
      {#each chips as chip (chip.bpm)}
        <button
          type="button"
          title="Another tempo the analysis found possible"
          onclick={() =>
            onedit(`Tempo ${chip.bpm.toFixed(1)}`, (m) => applyTempo(m, chip.bpm, retrackTempo))}
        >
          {chip.bpm.toFixed(1)}
        </button>
      {/each}
      <button
        type="button"
        onclick={() => onedit(where('×2'), (m) => scaleTempo(m, 2, range()))}
        title={scope ? `Double time in ${scope}` : 'Double time'}
      >
        ×2
      </button>
    </div>
  </fieldset>

  <fieldset>
    <legend>Grid</legend>
    <div class="choice">
      {#each ['fixed', 'follow'] as const as option (option)}
        <label>
          <input
            type="radio"
            name="mode"
            value={option}
            checked={map.mode === option}
            onchange={() => onmode(option)}
          />
          <span>
            {option === 'fixed' ? 'Fixed grid' : 'Follow the song'}
            {#if map.suggestedMode === option}<small>suggested</small>{/if}
          </span>
        </label>
      {/each}
    </div>
  </fieldset>

  <fieldset>
    <legend>Offset {map.offsetMs > 0 ? '+' : ''}{map.offsetMs} ms</legend>
    <div class="group">
      {#each [-10, -1, 1, 10] as step (step)}
        <button type="button" onclick={() => onedit(`Nudge ${step} ms`, (m) => nudge(m, step))}>
          {step > 0 ? '+' : '−'}{Math.abs(step)} ms
        </button>
      {/each}
    </div>
  </fieldset>
</div>

<div class="part" {...panelOf('bars')}>
  <fieldset>
    <legend>Bars</legend>
    <label class="row">
      Meter
      <select value={allMeter} onchange={(event) => meterAll(event.currentTarget.value)}>
        {#if allMeter === ''}<option value="" disabled>mixed</option>{/if}
        {#each METERS as meter (meterKey(meter))}
          <option value={meterKey(meter)}>{meter ? meterKey(meter) : 'none (beats only)'}</option>
        {/each}
      </select>
    </label>
    <div class="row" role="group" aria-label="Shift the downbeat">
      <span>
        Move every beat 1<small>in {scope ?? 'the whole song'}</small>
      </span>
      <span class="pair">
        <button
          type="button"
          class="arrow"
          aria-label="Downbeat one beat earlier"
          onclick={() => onedit(where('Downbeat earlier'), (m) => shiftDownbeat(m, -1, range()))}
        >
          <Icon name="earlier" />
        </button>
        <button
          type="button"
          class="arrow"
          aria-label="Downbeat one beat later"
          onclick={() => onedit(where('Downbeat later'), (m) => shiftDownbeat(m, 1, range()))}
        >
          <Icon name="later" />
        </button>
      </span>
    </div>
    {#if map.sections[0]?.meter && map.phaseConfidence < METER_CONFIDENCE_MIN}
      <p class="hint">
        The analysis wasn't sure where beat 1 is, so its accent starts switched off. Move it if it
        is elsewhere.
      </p>
    {/if}
  </fieldset>

  <fieldset
    onpointerdowncapture={hold}
    onpointercancelcapture={release}
    onclickcapture={() => (pressed = false)}
    onkeydowncapture={(event) => (event.key === 'Enter' || event.key === ' ') && hold(event)}
  >
    <legend>Beat 1 by hand</legend>
    <div class="row" role="group" aria-label="Which beat">
      <span>
        {beatName ?? 'No beats'}
        {#if unevenHere}<small>in a bar of {unevenHere.beats}</small>{/if}
      </span>
      <span class="pair">
        <button
          type="button"
          class="arrow"
          aria-label="Previous beat"
          disabled={beatHere <= 0}
          onclick={() => goTo(beatHere - 1)}
        >
          <Icon name="earlier" />
        </button>
        <button
          type="button"
          class="arrow"
          aria-label="Next beat"
          disabled={beatHere >= played.length - 1}
          onclick={() => goTo(beatHere + 1)}
        >
          <Icon name="later" />
        </button>
      </span>
    </div>
    <button type="button" disabled={!here || here.barPos === null} onclick={toggleHere}>
      {here?.barPos === 1 ? 'Not beat 1' : 'Make it beat 1'}
    </button>
    <div class="row" role="group" aria-label="Regular bars from this beat">
      <span>Regular bars<small>from here to {barsEnd}</small></span>
      <span class="pair">
        <select
          aria-label="Meter from here"
          value={barsKey}
          onchange={(event) => (chosenKey = event.currentTarget.value)}
        >
          {#each METERS.filter((meter) => meter !== null) as meter (meterKey(meter))}
            <option value={meterKey(meter)}>{meterKey(meter)}</option>
          {/each}
        </select>
        <button type="button" disabled={!here} onclick={regularBars}>Count</button>
      </span>
    </div>
    <div class="row" role="group" aria-label="Shift the later bars">
      <span>Shift the later bars<small>every beat 1 from here on</small></span>
      <span class="pair">
        <button
          type="button"
          class="arrow"
          aria-label="Later bars one beat earlier"
          disabled={!here || here.barPos === null}
          onclick={() => shiftLater(-1)}
        >
          <Icon name="earlier" />
        </button>
        <button
          type="button"
          class="arrow"
          aria-label="Later bars one beat later"
          disabled={!here || here.barPos === null}
          onclick={() => shiftLater(1)}
        >
          <Icon name="later" />
        </button>
      </span>
    </div>
    {#if uneven.length}
      <div class="row" role="group" aria-label="Uneven bars">
        <span>
          {uneven.length} uneven {uneven.length === 1 ? 'bar' : 'bars'}
          <small>marked yellow above the waveform</small>
        </span>
        <span class="pair">
          <button
            type="button"
            class="arrow"
            aria-label="Previous uneven bar"
            disabled={!unevenBefore}
            onclick={() => unevenBefore && goTo(unevenBefore.index)}
          >
            <Icon name="earlier" />
          </button>
          <button
            type="button"
            class="arrow"
            aria-label="Next uneven bar"
            disabled={!unevenAfter}
            onclick={() => unevenAfter && goTo(unevenAfter.index)}
          >
            <Icon name="later" />
          </button>
        </span>
      </div>
    {/if}
    <p class="hint">
      Or choose <em>Beat 1</em> at the waveform and tap the beats: those in between count on by themselves.
    </p>
  </fieldset>
</div>

<div class="part" {...panelOf('beats')}>
  <fieldset>
    <legend>Single beats</legend>
    {#if follow}
      <div class="group">
        <button
          type="button"
          onclick={() => onedit('Add beat', (m) => addBeat(m, position - m.offsetMs / 1000))}
        >
          Add at playhead
        </button>
        <button
          type="button"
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
          disabled={!selection}
          onclick={() => selection && onedit(where('Even out'), (m) => refitRange(m, selection))}
        >
          Even out selection
        </button>
      </div>
      <p class="hint">
        Choose <em>Edit beats</em> at the waveform, then drag a beat to move it or double-tap to add one.
      </p>
    {:else}
      <p class="hint">
        Change the grid to <em>Follow the song</em> (under Tempo) to move, add or delete single beats.
      </p>
    {/if}
  </fieldset>
</div>

<div class="part" {...panelOf('sections')}>
  <fieldset>
    <legend>Sections</legend>
    <button
      type="button"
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
                class="arrow"
                aria-label="Section {index + 1}: downbeat one beat earlier"
                onclick={() =>
                  onedit(`Section ${index + 1} downbeat earlier`, (m) =>
                    shiftSectionDownbeat(m, index, -1),
                  )}
              >
                <Icon name="earlier" />
              </button>
              <button
                type="button"
                class="arrow"
                aria-label="Section {index + 1}: downbeat one beat later"
                onclick={() =>
                  onedit(`Section ${index + 1} downbeat later`, (m) =>
                    shiftSectionDownbeat(m, index, 1),
                  )}
              >
                <Icon name="later" />
              </button>
            {/if}
            <button
              type="button"
              aria-label="Section {index + 1}: half time"
              onclick={() =>
                onedit(`Section ${index + 1} ×½`, (m) => scaleSectionTempo(m, index, 0.5))}
            >
              ×½
            </button>
            <button
              type="button"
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
      split at the playhead there, then move beat 1 with the arrows or use ×½ ×2 on the new section.
    </p>
  </fieldset>
</div>

<div class="part" {...panelOf('analysis')}>
  <fieldset>
    <legend>Analyze again</legend>
    <label class="row">
      Engine
      <select bind:value={method}>
        <option value="auto">Best available</option>
        <option value="beatthis">Beat This!</option>
        <option value="degara">Essentia</option>
      </select>
    </label>
    <label class="row">
      Tempo hint
      <input type="checkbox" class="switch" bind:checked={hintOn} />
    </label>
    {#if hintOn}
      <label class="row">
        Tempo hint in BPM
        <input
          type="number"
          inputmode="decimal"
          min={MIN_BPM}
          max={MAX_BPM}
          step="1"
          bind:value={hintBpm}
        />
      </label>
    {/if}
    {#if edited}
      <label class="row">
        Keep my {edited} edited {edited === 1 ? 'beat' : 'beats'}
        <input type="checkbox" class="switch" bind:checked={keepEdits} />
      </label>
    {/if}
    <button type="button" disabled={reanalyzing !== null} onclick={reanalyze}>
      {reanalyzing ?? 'Re-analyze'}
    </button>
    <p class="hint" role="status">
      {reanalyzeMessage ??
        'The hint starts at the tempo you tapped, if you did. Essentia follows it within ±15%; Beat This! moves to the nearest pulse level. Playback pauses while it runs.'}
    </p>
  </fieldset>

  {#if map.alternatives?.length}
    <fieldset>
      <legend>Other pulse levels</legend>
      {#each map.alternatives as alternative, index (alternative.start)}
        <button
          type="button"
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

  <dl>
    <dt>File</dt>
    <dd>{source}</dd>
    <dt>Beats</dt>
    <dd>
      {map.beats.length} (by {map.engine === 'beatthis-small0' ? 'Beat This!' : 'Essentia'})
    </dd>
    {#if map.sections[0]?.meter}
      <dt>Sure of the bars</dt>
      <dd>{Math.round(Math.min(map.meterConfidence, map.phaseConfidence) * 100)}%</dd>
    {/if}
  </dl>
</div>

<style>
  .part {
    display: grid;
    gap: 1.25rem;
    margin-top: 1rem;
  }

  fieldset {
    display: grid;
    gap: 0.6rem;
  }

  .bpm,
  .bpm label {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    color: var(--text-muted);
  }

  .bpm input {
    width: 6.5rem;
    height: 3.25rem;
    font-family: var(--numbers);
    font-size: 2rem;
    font-weight: 600;
  }

  .bpm button {
    min-height: 3.25rem;
  }

  .bpm .tap {
    flex: 1;
  }

  .row input[type='number'] {
    width: 6rem;
  }

  .pair {
    display: flex;
    gap: 0.5rem;
  }

  .arrow {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 3.25rem;
  }

  ol {
    display: grid;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
    padding: 0.5rem 0.75rem;
    border: 1px solid var(--line);
    border-radius: 0.875rem;
  }

  li.current {
    border-color: var(--accent);
  }

  li .group {
    flex: 1 1 100%;
  }

  li select {
    flex: 1;
  }

  li input {
    width: 5rem;
  }

  .start {
    min-width: 4rem;
    font-variant-numeric: tabular-nums;
  }

  li.current .start {
    font-weight: 600;
  }

  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.25rem 1rem;
    margin: 0;
  }

  dt {
    color: var(--text-muted);
  }

  dd {
    margin: 0;
    text-align: end;
  }
</style>
