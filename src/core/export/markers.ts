import type { ExportBeat } from './plan'

/**
 * The beats as text (SPEC FR-X3), without the count-in: a CSV table and an Audacity label track.
 * Bars are numbered as in the ruler.
 */

/** Beats without bars are counted from 1 up to the next bar. */
function numbered(beats: readonly ExportBeat[]) {
  let loose = 0
  return beats.map(({ t, bar, barPos }) => {
    loose = barPos === null ? loose + 1 : 0
    return { t, bar, beat: barPos ?? loose }
  })
}

/** Seconds, bar (empty without bars), beat. */
export const beatsCsv = (beats: readonly ExportBeat[]): string =>
  [
    'time,bar,beat',
    ...numbered(beats).map(({ t, bar, beat }) => `${t.toFixed(4)},${bar ?? ''},${beat}`),
  ].join('\n') + '\n'

/** Point labels: "12" where bar 12 starts, "12.3" on its third beat. */
export const audacityLabels = (beats: readonly ExportBeat[]): string =>
  numbered(beats)
    .map(({ t, bar, beat }) => {
      const at = t.toFixed(6)
      const label = bar === null ? beat : beat === 1 ? bar : `${bar}.${beat}`
      return `${at}\t${at}\t${label}\n`
    })
    .join('')
