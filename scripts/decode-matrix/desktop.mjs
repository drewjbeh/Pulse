#!/usr/bin/env node
// M1 streaming decode (D9) on desktop: every S4 fixture and seed song through both paths,
// `decodeAudioData` (window.__pulseCodecs.probe) and the decode worker (streamProbe), side by side.
// Prerequisites as for scripts/codec-matrix/desktop.mjs (fixtures, `pnpm build`, preview on 4318).
// Usage: node scripts/decode-matrix/desktop.mjs [chrome|webkit] [id-filter]
// MODE=import runs the app's whole import (importAudio: sniff, route, decode, checks) instead of
// the streaming path alone. Results: bench/results/m1/<decode|import>-<browser>.json
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, webkit } from '@playwright/test'

const root = new URL('../..', import.meta.url).pathname
const codecs = join(root, 'bench/codecs')
const out = join(root, 'bench/results/m1')
const link = (target, path) => {
  try {
    lstatSync(path)
  } catch {
    symlinkSync(target, path)
  }
}
link(codecs, join(root, 'dist/__fixtures'))
if (existsSync(join(root, 'bench/personal')))
  link(join(root, 'bench/personal'), join(codecs, 'personal'))
mkdirSync(out, { recursive: true })

const manifest = JSON.parse(readFileSync(join(codecs, 'manifest.json'), 'utf8'))
// The error fixtures (error-fixtures.mjs) join the list when present; they carry no markers.
if (existsSync(join(codecs, 'errors/manifest.json')))
  manifest.fixtures.push(
    ...JSON.parse(readFileSync(join(codecs, 'errors/manifest.json'), 'utf8')).map((f) => ({
      ...f,
      markers: [],
    })),
  )
const [name = 'chrome', filter = ''] = process.argv.slice(2)
const mode = process.env.MODE === 'import' ? 'import' : 'decode'
const probeFn = mode === 'import' ? 'importProbe' : 'streamProbe'
const browser = await (name === 'webkit' ? webkit : chromium).launch(
  name === 'chrome' ? { channel: 'chrome' } : {},
)
const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage()
page.on('pageerror', (error) => console.error('page error:', error.message))
await page.goto('http://localhost:4318/codecs.html')
await page.waitForFunction(() => Boolean(window.__pulseCodecs))

const fmt = (v) => (v === null || v === undefined ? '   –  ' : v.toFixed(2).padStart(6))
const results = { browser: name, fixtures: [], songs: [] }
const save = () =>
  writeFileSync(join(out, `${mode}-${name}.json`), JSON.stringify(results, null, 1))

for (const f of manifest.fixtures.filter((f) => f.id.includes(filter))) {
  const url = `/__fixtures/${f.file}`
  const [reference, stream] = await page.evaluate(
    async ([u, markers, fn]) => [
      await window.__pulseCodecs.probe(u, { markers, element: false }),
      await window.__pulseCodecs[fn](u, { markers }),
    ],
    [url, f.markers, probeFn],
  )
  results.fixtures.push({ id: f.id, reference, stream })
  save()
  // Offsets: decodeAudioData (first channel carrying each marker) vs stream (same channel).
  const carrier = (m, channels) => (m.channel === 'right' && channels > 1 ? 1 : 0)
  const refOffsets = reference.markers.map(
    (m) => m.channels[carrier(m, m.channels.length)]?.offsetMs,
  )
  const streamOffsets = stream.markers.map(
    (m) => m.channels[carrier(m, m.channels.length)]?.offsetMs,
  )
  const analysisOffsets = stream.analysisMarkers.map((m) => m.offsetMs)
  const lengthDiff =
    stream.decoded && reference.decoded ? stream.analysisLength - reference.length : null
  console.log(
    f.id.padEnd(30),
    reference.decoded ? 'dAD ok ' : 'dAD ✗  ',
    stream.decoded
      ? `${stream.path ?? 'stream'} ${String(stream.codec).padEnd(5)} ${String(stream.decodeMs).padStart(5)} ms  len Δ ${String(lengthDiff).padStart(5)}  ` +
          `ref [${refOffsets.map(fmt).join(' ')}]  stream [${streamOffsets.map(fmt).join(' ')}]  analysis [${analysisOffsets.map(fmt).join(' ')}]` +
          (stream.gapFrames || stream.overlapFrames
            ? `  gap ${stream.gapFrames} overlap ${stream.overlapFrames}`
            : '')
      : `✗ ${stream.format ? `[${stream.format}] ` : ''}${stream.error}`,
  )
}
if (mode === 'decode' && (!filter || filter === 'song')) {
  for (const s of manifest.songs) {
    const url = `/__fixtures/personal/${encodeURIComponent(s.file)}`
    const r = await page.evaluate(
      ([u, ref, reference]) => window.__pulseCodecs.compareSongStream(u, ref, reference),
      [url, `/__fixtures/${s.reference.file}`, s.reference],
    )
    results.songs.push({ id: s.id, ...r })
    save()
    console.log(
      s.id.padEnd(30),
      r.decoded
        ? `stream ${r.decodeMs} ms  len vs ffmpeg ${r.lengthVsFfmpeg}  excerpts ${r.excerpts.map((e) => `${fmt(e.offsetMs)} (${e.correlation})`).join(' ')}`
        : `stream ✗ ${r.error}`,
    )
  }
}
await browser.close()
