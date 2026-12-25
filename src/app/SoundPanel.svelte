<script lang="ts">
  import type { ClickSound } from '../core/beatmap/types'

  /** What the click sounds like (SPEC §4.4 FR-C). The volumes are with the practice controls. */
  interface Props {
    sound: ClickSound
    accent: boolean
    subdivision: 1 | 2 | 3 | 4
    beatsOnly: boolean
    /** The analysis isn't sure which beat is the first of the bar. */
    unsure: boolean
  }
  let {
    sound = $bindable(),
    accent = $bindable(),
    subdivision = $bindable(),
    beatsOnly,
    unsure,
  }: Props = $props()

  const SOUNDS: [ClickSound, string][] = [
    ['woodblock', 'Woodblock'],
    ['beep', 'Beep'],
    ['sidestick', 'Sidestick'],
    ['cowbell', 'Cowbell'],
  ]
  const SUBDIVISIONS = [
    [1, 'None'],
    [2, '8ths'],
    [3, 'Triplets'],
    [4, '16ths'],
  ] as const
</script>

<fieldset>
  <legend>Click sound</legend>
  <div class="choice pairs">
    {#each SOUNDS as [value, label] (value)}
      <label>
        <input type="radio" name="sound" {value} bind:group={sound} /><span>{label}</span>
      </label>
    {/each}
  </div>
</fieldset>

<fieldset>
  <legend>Subdivision</legend>
  <div class="choice">
    {#each SUBDIVISIONS as [value, label] (value)}
      <label>
        <input type="radio" name="subdivision" {value} bind:group={subdivision} />
        <span>{label}</span>
      </label>
    {/each}
  </div>
</fieldset>

<label class="row">
  <span>
    Accent beat 1
    {#if beatsOnly}<small>This song has no bars set.</small>
    {:else if unsure}<small>Not sure which beat is 1: see Edit, Bars.</small>{/if}
  </span>
  <input type="checkbox" class="switch" bind:checked={accent} />
</label>
