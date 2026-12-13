#!/usr/bin/env node
// M2b memory breakdown on the phone: one seed song through bench.html runSong with the engine
// loaded after decoding (sequential), while a loop on the phone records the VmRSS of the WebView
// renderer and of the app process (where WebView's GPU work runs) every 100 ms, stamped by the
// phone's clock like the page's phase marks. Prints each phase's peak per process.
// Prerequisites as scripts/beat-matrix-pixel.mjs (APK in front, songs pushed, port forwarded).
// Usage: node scripts/memory-pixel.mjs <rendererPid> <appPid> [song-N | fixture file] [auto|degara|beatthis]
//   [beatThisOptionsJson] [runSongOptionsJson]
import { spawn } from 'node:child_process'

const ADB = process.env.ADB ?? 'adb'
const [renderer, app, song = 'song-2', method = 'auto', optionsJson = '{}', runJson = '{}'] =
  process.argv.slice(2)
if (!app) throw new Error('usage: memory-pixel.mjs <rendererPid> <appPid> [song-N] [method]')
const BASE = 'https://localhost/_capacitor_file_/data/user/0/app.pulse.metronome/files/codecs/'
const targets = await (await fetch('http://localhost:9333/json')).json()
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve))
let id = 0
const waiters = new Map()
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id && waiters.has(message.id)) {
    waiters.get(message.id)(message)
    waiters.delete(message.id)
  }
})
const call = (method, params = {}) =>
  new Promise((resolve) => {
    const i = ++id
    waiters.set(i, resolve)
    ws.send(JSON.stringify({ id: i, method, params }))
  })
const evaluate = async (expression) => {
  const r = await call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  })
  if (r.result?.exceptionDetails)
    throw new Error(r.result.exceptionDetails.exception?.description?.split('\n')[0])
  return r.result?.result?.value
}

await call('Page.navigate', { url: 'https://localhost/bench.html' })
for (let i = 0; i < 50 && !(await evaluate('Boolean(window.__pulseBench)').catch(() => false)); i++)
  await new Promise((r) => setTimeout(r, 200))
await evaluate("navigator.wakeLock?.request('screen').then(() => 'held', (e) => e.name)")

const samples = []
const loop = `while true; do echo "$(date +%s%3N) $(grep VmRSS /proc/${renderer}/status | tr -s ' ' | cut -d' ' -f2) $(grep VmRSS /proc/${app}/status | tr -s ' ' | cut -d' ' -f2)"; sleep 0.1; done`
const sampler = spawn(ADB, ['shell', loop])
let buffer = ''
sampler.stdout.on('data', (data) => {
  buffer += data
  const lines = buffer.split('\n')
  buffer = lines.pop()
  for (const line of lines) {
    const [t, r, a] = line.trim().split(/\s+/).map(Number)
    if (t && r && a) samples.push({ t, renderer: r / 1000, app: a / 1000 })
  }
})
await new Promise((r) => setTimeout(r, 1000))
const result = await evaluate(
  `window.__pulseBench.runSong(${JSON.stringify(BASE + (song.includes('.') ? song : `personal/${song}.mp3`))}, { method: ${JSON.stringify(method)}, sequential: true, beatThis: ${optionsJson}, ...${runJson} })`,
)
await new Promise((r) => setTimeout(r, 1500))
sampler.kill()
await call('Page.navigate', { url: 'https://localhost/' })
ws.close()

const { marks } = result
const phases = [
  ['before', 0, marks.start],
  ['decode', marks.start, marks.decoded],
  ['engine load', marks.decoded, marks.loaded],
  ['analysis', marks.loaded, marks.analyzed],
  ['after', marks.analyzed, Infinity],
]
console.log(
  `${song} (${result.durationSec} s) ${result.engine} ${optionsJson} ${runJson}: decode ${result.decodeMs} ms, load ${result.engineLoadMs} ms, analysis ${result.analyzeMs} ms`,
)
for (const [name, from, to] of phases) {
  const inside = samples.filter((s) => s.t >= from && s.t < to)
  if (!inside.length) continue
  const peak = (key) => Math.round(Math.max(...inside.map((s) => s[key])))
  console.log(
    `  ${name.padEnd(12)} renderer ${String(peak('renderer')).padStart(5)} MB   app ${String(peak('app')).padStart(5)} MB`,
  )
}
