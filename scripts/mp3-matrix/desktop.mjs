// Spike S5 on desktop: encodes marker tracks with each MP3 engine in mp3.html and decodes them
// back (round trip), or times long encodes (speed). Needs `pnpm build` and `vite preview` on 4318.
//   node scripts/mp3-matrix/desktop.mjs chrome|webkit roundtrip|speed [out.json]
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { label, roundTripCases, speedCases } from './cases.mjs'

const [name = 'chrome', mode = 'roundtrip', out] = process.argv.slice(2)
const browser = await (name === 'webkit' ? webkit : chromium).launch(
  name === 'chrome' ? { channel: 'chrome' } : {},
)
const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage()
page.on('pageerror', (error) => console.error('page error:', error.message))
await page.goto('http://localhost:4318/mp3.html')
await page.waitForFunction(() => Boolean(window.__pulseMp3))

const results = []
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
for (const options of (mode === 'speed' ? speedCases() : roundTripCases()).filter(
  (o) => !only || only.test(label(o)),
)) {
  let result
  try {
    result = await page.evaluate(
      ([m, o]) => window.__pulseMp3[m](o),
      [mode === 'speed' ? 'speed' : 'roundTrip', options],
    )
  } catch (error) {
    result = { options, error: String(error).split('\n')[0] }
  }
  results.push(result)
  if (result.error) console.log(label(options).padEnd(34), 'FAIL', result.error)
  else if (mode === 'speed') {
    console.log(
      label(options).padEnd(34),
      `${result.realtime}× real time, ${result.totalMs} ms, ${(result.bytes / 1e6).toFixed(1)} MB`,
    )
  } else {
    for (const v of result.variants) {
      const tag = v.tag
        ? `${v.tag.kind} ${v.tag.encoder.trim()} ${v.tag.delay}/${v.tag.padding}${v.tag.crcValid ? '' : ' crc✗'}`
        : 'no tag'
      const offsets = v.offsetsMs
        .map((o) => (o === null ? '  –' : o.toFixed(2).padStart(7)))
        .join(' ')
      console.log(
        label(options).padEnd(34),
        v.name.padEnd(7),
        tag.padEnd(26),
        v.decoded
          ? `len ${String(v.lengthErrorMs).padStart(7)} ms  offsets ${offsets}`
          : `FAIL ${v.error}`,
        `${result.realtime}×`,
      )
    }
  }
  if (out) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, JSON.stringify({ browser: name, mode, results }, null, 1))
  }
}
await browser.close()
