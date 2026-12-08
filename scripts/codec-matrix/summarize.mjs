#!/usr/bin/env node
// Spike S4: prints the codec matrix (markdown) from result files.
// Usage: node scripts/codec-matrix/summarize.mjs bench/results/s4/*.json
// Cell notes, in ms: len = decoded length minus the fixture's; start = first marker's offset;
// drift = the largest difference between markers; el = <audio> metadata duration error;
// marker missing = correlation below 0.8 on a channel it belongs to; leaks = a left- or right-only
// marker in the other channel within 40 dB of its own level; el ✗ = the <audio> element failed;
// then decode time and memory for long files.
import { readFileSync } from 'node:fs'

const root = new URL('../..', import.meta.url).pathname
const manifest = JSON.parse(readFileSync(`${root}bench/codecs/manifest.json`, 'utf8'))
const runs = process.argv.slice(2).map((path) => JSON.parse(readFileSync(path, 'utf8')))
const ms = (value) => `${value > 0 ? '+' : ''}${value.toFixed(1)}`

/** Correlation below this on the channel a marker belongs to: the marker is not there. */
const MIN_CORRELATION = 0.8
/** A marker in the other channel counts as a leak only if it is no more than this far below. */
const LEAK_DB = -40

function elementNote(f, r) {
  const element = r.element?.durationSec
  if (element == null) return r.element ? `el ✗ ${(r.element.error ?? '').split(':')[0]}` : ''
  return Math.abs(element - f.durationSec) > 0.01 ? `el${ms((element - f.durationSec) * 1000)}` : ''
}

function cell(f, r) {
  if (!r) return '–'
  if (!r.decoded) {
    const where = r.failedAt === 'read' ? ' (reading the file)' : ''
    return [`✗ ${r.error?.name}${where}`, elementNote(f, r)].filter(Boolean).join(' ')
  }
  const notes = []
  const lengthMs = (r.durationSec - f.durationSec) * 1000
  if (Math.abs(lengthMs) > 0.1) notes.push(`len${ms(lengthMs)}`)
  if (r.channels !== f.channels) notes.push(`${r.channels} ch`)
  // Each marker on the channel(s) it belongs to.
  const owners = (marker) =>
    r.channels === 1 || marker.channel === 'both'
      ? [...marker.channels.keys()]
      : [marker.channel === 'left' ? 0 : 1]
  const readings = r.markers.flatMap((marker) =>
    owners(marker)
      .map((c) => marker.channels[c])
      .filter(Boolean),
  )
  if (readings.some((x) => x.offsetMs == null || Math.abs(x.correlation) < MIN_CORRELATION)) {
    const worst = Math.min(...readings.map((x) => Math.abs(x.correlation)))
    notes.push(`marker missing (corr ${worst})`)
  } else if (readings.length > 0) {
    const first = readings[0].offsetMs
    if (Math.abs(first) >= 0.05) notes.push(`start${ms(first)}`)
    const spread = Math.max(...readings.map((x) => Math.abs(x.offsetMs - first)))
    if (spread >= 0.05) notes.push(`drift${ms(spread)}`)
    if (readings.some((x) => x.correlation < 0)) notes.push('inverted')
  }
  // Left/right-only markers must not be in the other channel at a comparable level.
  if (f.channels === 2 && r.channels === 2) {
    for (const marker of r.markers.filter((m) => m.channel !== 'both')) {
      const own = marker.channels[marker.channel === 'left' ? 0 : 1]
      const other = marker.channels[marker.channel === 'left' ? 1 : 0]
      if (own?.levelDb == null || other?.levelDb == null) continue
      if (other.levelDb - own.levelDb > LEAK_DB)
        notes.push(`${marker.channel} leaks (${(other.levelDb - own.levelDb).toFixed(0)} dB)`)
    }
  }
  const element = elementNote(f, r)
  if (element) notes.push(element)
  if (f.group === 'long') {
    notes.push(`${r.decodeMs} ms${r.memory ? `, ${memoryText(r.memory)}` : ''}`)
  }
  if (r.memory && r.memory.awakeAfter === false) notes.push('SCREEN OFF')
  return `✓${notes.length ? ` ${notes.join(' ')}` : ''}`
}

function memoryText(memory) {
  return memory.peakAboveBaselineMB == null
    ? 'memory ?'
    : `+${Math.round(memory.peakAboveBaselineMB)} MB`
}

console.log(`| Fixture | ${runs.map((r) => r.platform).join(' | ')} |`)
console.log(`|---|${runs.map(() => '---').join('|')}|`)
for (const f of manifest.fixtures) {
  console.log(
    `| ${f.id} | ${runs
      .map((run) =>
        cell(
          f,
          run.fixtures.find((x) => x.id === f.id),
        ),
      )
      .join(' | ')} |`,
  )
}
console.log(`\n| Song | ${runs.map((r) => r.platform).join(' | ')} |`)
console.log(`|---|${runs.map(() => '---').join('|')}|`)
for (const s of manifest.songs) {
  const cells = runs.map((run) => {
    const r = run.songs.find((x) => x.id === s.id)
    if (!r) return '–'
    if (!r.decoded) return `✗ ${r.error?.name}`
    const offsets = r.excerpts
      .map((e) => (e.offsetMs == null ? '?' : e.offsetMs.toFixed(2)))
      .join('/')
    return `✓ ${offsets} ms, len ${r.lengthVsFfmpeg}, ${r.decodeMs} ms${r.memory ? `, ${memoryText(r.memory)}` : ''}`
  })
  console.log(
    `| ${s.id} (${s.durationSec.toFixed(0)} s, ${s.sampleRate / 1000} kHz) | ${cells.join(' | ')} |`,
  )
}
for (const run of runs) {
  console.log(
    `\n${run.platform} ${run.version ?? ''}: WebCodecs ${JSON.stringify(run.env.webCodecs)}`,
  )
}
