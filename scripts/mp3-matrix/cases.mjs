// Spike S5 cases, shared by the desktop and Pixel runners. CONTENT=silence swaps the noise bed
// of the WebKit-shift cases for silence.

export const ENGINES = ['wme', 'lamejs', 'mediabunny']

/** Round trips: short and long, mono and stereo, the three MPEG-1 rates, CBR and VBR. */
export function roundTripCases() {
  const cases = []
  for (const engine of ENGINES) {
    for (const [sampleRate, channels, durationSec] of [
      [44_100, 2, 3],
      [44_100, 2, 10],
      [44_100, 1, 10],
      [48_000, 2, 3],
      [48_000, 2, 30],
      [32_000, 2, 10],
    ]) {
      cases.push({ engine, sampleRate, channels, durationSec, bitrate: 320, content: 'noise' })
    }
    if (engine === 'wme') {
      cases.push({
        engine,
        sampleRate: 44_100,
        channels: 2,
        durationSec: 10,
        vbrQuality: 2,
        content: 'noise',
      })
    }
  }
  // Files WebKit plays one frame early (see webkitShiftTail): padding 1600, and a last frame that
  // starts a decode block of its own. The round trip adds the 'safe' re-encode.
  for (const engine of ENGINES) {
    for (const sampleRate of [44_100, 48_000, 32_000]) {
      const frames = 2 * Math.ceil((2 * sampleRate) / 1152) + 1
      const samples = frames * 1152 - 576 - 1600
      cases.push({
        engine,
        sampleRate,
        channels: 2,
        durationSec: samples / sampleRate,
        bitrate: 320,
        content: process.env.CONTENT ?? 'noise',
      })
    }
  }
  return cases
}

export function speedCases() {
  const cases = []
  for (const engine of ENGINES) {
    for (const durationSec of [240, 1800]) {
      cases.push({
        engine,
        sampleRate: 44_100,
        channels: 2,
        durationSec,
        bitrate: 320,
        content: 'noise',
      })
      if (engine === 'wme') {
        cases.push({
          engine,
          sampleRate: 44_100,
          channels: 2,
          durationSec,
          vbrQuality: 2,
          content: 'noise',
        })
      }
    }
  }
  return cases
}

/** One line per case, also what ONLY= filters on. */
export const label = (o) =>
  `${o.engine} ${o.sampleRate / 1000}k ${o.channels}ch ${Math.round(o.durationSec * 100) / 100}s ${o.vbrQuality !== undefined ? `V${o.vbrQuality}` : `${o.bitrate}k`}${o.tailSamples ? ` +${o.tailSamples}` : ''}`
