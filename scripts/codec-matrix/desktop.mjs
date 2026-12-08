#!/usr/bin/env node
// Spike S4: runs the codec matrix in desktop browsers via window.__pulseCodecs (codecs.html).
// Prerequisites: `node scripts/codec-fixtures.mjs`, `pnpm build`, then `pnpm exec vite preview
// --port 4318 --strictPort`. The fixtures are served by the preview itself (same origin, as the
// CSP requires) through a dist/__fixtures symlink this script creates; `pnpm build` removes it.
// Usage: node scripts/codec-matrix/desktop.mjs [chromium,chrome,webkit] [id-filter]
// Results: bench/results/s4/desktop-<browser>.json (summarize with summarize.mjs).
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, firefox, webkit } from '@playwright/test'

const root = new URL('../..', import.meta.url).pathname
const codecs = join(root, 'bench/codecs')
const out = join(root, 'bench/results/s4')
if (!existsSync(join(root, 'dist'))) throw new Error('run `pnpm build` first')
/** Creates a symlink unless something (even a dangling link) is already there. */
function link(target, path) {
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
const browsers = (process.argv[2] ?? 'chromium,chrome,webkit').split(',')
const filter = process.argv[3] ?? ''
const launchers = {
  chromium: [chromium, {}],
  chrome: [chromium, { channel: 'chrome' }],
  webkit: [webkit, {}],
  firefox: [firefox, {}],
}

for (const name of browsers) {
  const [type, options] = launchers[name]
  const browser = await type.launch(options)
  const context = await browser.newContext({ serviceWorkers: 'block' })
  let page
  let crashed = false
  const open = async () => {
    page = await context.newPage()
    page.on('crash', () => (crashed = true))
    page.setDefaultTimeout(900_000)
    await page.goto('http://localhost:4318/codecs.html')
    await page.waitForFunction(() => Boolean(window.__pulseCodecs))
  }
  await open()
  // A crashed page is recorded and replaced, so one file can't end the run. Any other exception
  // is recorded as what it is.
  const run = async (fn, arg) => {
    try {
      return await page.evaluate(fn, arg)
    } catch (error) {
      const message = String(error.message).split('\n')[0]
      const wasCrash = crashed || page.isClosed()
      if (wasCrash) {
        await page.close().catch(() => {})
        crashed = false
        await open()
      }
      return {
        decoded: false,
        crashed: wasCrash,
        error: { name: wasCrash ? 'PageCrash' : 'Exception', message },
        markers: [],
        excerpts: [],
      }
    }
  }
  const env = await page.evaluate(() => window.__pulseCodecs.environment())
  const results = { platform: name, version: browser.version(), env, fixtures: [], songs: [] }
  const file = join(out, `desktop-${name}${filter ? `-${filter}` : ''}.json`)
  const save = () => writeFileSync(file, JSON.stringify(results, null, 1))
  for (const f of manifest.fixtures.filter((f) => f.id.includes(filter))) {
    const r = await run(
      ([url, markers]) => window.__pulseCodecs.probe(url, { markers }),
      [`/__fixtures/${f.file}`, f.markers],
    )
    results.fixtures.push({ id: f.id, ...r })
    save()
    console.log(name, f.id, r.decoded ? `ok ${r.decodeMs} ms` : `FAIL ${r.error?.name}`)
  }
  if (!filter) {
    for (const s of manifest.songs) {
      const r = await run(
        ([url, refUrl, ref]) => window.__pulseCodecs.compareSong(url, refUrl, ref),
        [
          `/__fixtures/personal/${encodeURIComponent(s.file)}`,
          `/__fixtures/${s.reference.file}`,
          s.reference,
        ],
      )
      results.songs.push({ id: s.id, ...r })
      save()
      console.log(name, s.id, r.decoded ? `ok ${r.decodeMs} ms` : `FAIL ${r.error?.name}`)
    }
  }
  save()
  await browser.close()
}
