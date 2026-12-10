#!/usr/bin/env node
// Compares the two decode paths in bench/results/m1/decode-<browser>.json: per fixture, length
// difference (analysis copy vs decodeAudioData, at 44.1 kHz) and the largest marker offset
// difference on the channels that carry each marker. Usage: node compare.mjs <result.json>...
import { readFileSync } from 'node:fs'

for (const file of process.argv.slice(2)) {
  const r = JSON.parse(readFileSync(file, 'utf8'))
  let exact = 0
  const notes = []
  for (const f of r.fixtures) {
    const { stream: s, reference: d } = f
    if (!d.decoded || !s.decoded) {
      notes.push(
        `${f.id}: decodeAudioData ${d.decoded ? 'ok' : '✗'}, stream ${s.decoded ? 'ok' : `✗ (${s.error})`}`,
      )
      continue
    }
    let worst = 0
    s.markers.forEach((m, i) => {
      const carriers =
        m.channels.length === 1 || m.channel === 'both'
          ? m.channels.map((_, c) => c)
          : [m.channel === 'left' ? 0 : 1]
      for (const c of carriers) {
        const a = m.channels[c]?.offsetMs
        const b = d.markers[i]?.channels[c]?.offsetMs
        worst = Math.max(
          worst,
          a === null || b === null || a === undefined || b === undefined
            ? Infinity
            : Math.abs(a - b),
        )
      }
    })
    const lengthDiff = s.analysisLength - d.length
    if (worst <= 0.01 && Math.abs(lengthDiff) <= 1) exact++
    else notes.push(`${f.id}: length Δ ${lengthDiff}, worst marker Δ ${worst.toFixed(3)} ms`)
  }
  const songs = (r.songs ?? []).map(
    (s) => `${s.id} len ${s.lengthVsFfmpeg} offsets ${s.excerpts.map((e) => e.offsetMs).join('/')}`,
  )
  console.log(`${file}: ${exact}/${r.fixtures.length} fixtures identical (±1 sample, ±0.01 ms)`)
  for (const note of notes) console.log('  ', note)
  for (const song of songs) console.log('  ', song)
}
