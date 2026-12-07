#!/usr/bin/env node
// Runs after `vite build`. Fails if the service worker's precache list:
//  - leaves out any file in dist/ (the app would break offline when it needs that file), or
//  - lists a URL twice (Workbox then throws while the service worker starts, and nothing is cached).
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const dist = new URL('../dist/', import.meta.url).pathname
// The service worker itself and its runtime are loaded by the browser, not from the precache.
const NOT_PRECACHED = [/^sw\.js$/, /^workbox-[\w-]+\.js$/]

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? listFiles(path) : [relative(dist, path).split(sep).join('/')]
  })
}

const sw = readFileSync(join(dist, 'sw.js'), 'utf8')
const precached = [...sw.matchAll(/\{url:"([^"]+)",revision:/g)].map((match) => match[1])

const problems = []
const seen = new Set()
for (const url of precached) {
  if (seen.has(url)) problems.push(`listed twice in the precache: ${url}`)
  seen.add(url)
}
for (const file of listFiles(dist)) {
  if (NOT_PRECACHED.some((pattern) => pattern.test(file))) continue
  if (!seen.has(file)) problems.push(`not precached (breaks offline): ${file}`)
}

if (precached.length === 0) problems.push('no precache entries found in dist/sw.js')

if (problems.length > 0) {
  console.error(`check-precache: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`)
  console.error('Fix the workbox globPatterns in vite.config.ts.')
  process.exit(1)
}
console.log(`check-precache: all ${precached.length} files in dist/ are precached once`)
