#!/usr/bin/env node
// Checks the streaming path against the truth rather than against decodeAudioData: every marker at
// its known time (0.00 ms) and the playback copy as long as the fixture's source. Lists exceptions.
// Usage: node scripts/decode-matrix/truth.mjs bench/results/m1/decode-<browser>.json...
import { readFileSync } from 'node:fs'

const root = new URL('../..', import.meta.url).pathname
const manifest = JSON.parse(readFileSync(`${root}bench/codecs/manifest.json`, 'utf8'))
const byId = Object.fromEntries(manifest.fixtures.map((f) => [f.id, f]))
for (const file of process.argv.slice(2)) {
  const r = JSON.parse(readFileSync(file, 'utf8'))
  let exact = 0
  let decoded = 0
  const notes = []
  for (const f of r.fixtures) {
    const s = f.stream
    if (!s.decoded || !byId[f.id]) continue // failed, or an error fixture (no reference)
    decoded++
    const lengthError = s.frames - Math.round(byId[f.id].durationSec * s.sourceRate)
    const offsets = s.markers.map((m) => {
      const c = m.channel === 'right' && m.channels.length > 1 ? 1 : 0
      return m.channels[c]?.offsetMs ?? null
    })
    const worst = Math.max(...offsets.map((o) => (o === null ? Infinity : Math.abs(o))))
    if (lengthError === 0 && worst <= 0.01) exact++
    else
      notes.push(
        `${f.id}: length ${lengthError >= 0 ? '+' : ''}${lengthError} frames, offsets ${offsets.join(' ')} ms`,
      )
  }
  console.log(`${file}: stream exact on ${exact}/${decoded} decoded fixtures`)
  for (const note of notes) console.log('  ', note)
}
