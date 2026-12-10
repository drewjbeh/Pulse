#!/usr/bin/env node
// M1 streaming decode (D9) on the phone: every S4 fixture and seed song through the decode worker
// (window.__pulseCodecs.streamProbe / compareSongStream) in the Pulse WebView, with the renderer's
// memory sampled during each decode (the decode worker is a thread of that process).
// Prerequisites: debug APK installed and in front, screen on, scripts/codec-matrix/push-pixel.sh
// done, and
//   adb forward tcp:9333 localabstract:webview_devtools_remote_<pidof app.pulse.metronome>
// <rendererPid> is the WebView sandboxed_process started right after Pulse (adb shell ps -A -o
// PID,STIME,NAME). During each decode a loop on the phone samples its VmRSS every 50 ms. The page
// holds a screen wake lock; a run stops if the screen turns off anyway (timings would be invalid).
// Usage: node scripts/decode-matrix/pixel.mjs <rendererPid> [id-filter]
// MODE=import runs the app's whole import (importAudio) instead of the streaming path alone.
// Results: bench/results/m1/<decode|import>-pixel.json (check with truth.mjs).
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('../..', import.meta.url).pathname
const ADB = process.env.ADB ?? 'adb'
const [pid, filter = ''] = process.argv.slice(2)
if (!pid) throw new Error('usage: pixel.mjs <rendererPid> [filter]')
const BASE = 'https://localhost/_capacitor_file_/data/user/0/app.pulse.metronome/files/codecs/'
const manifest = JSON.parse(readFileSync(join(root, 'bench/codecs/manifest.json'), 'utf8'))
const mode = process.env.MODE === 'import' ? 'import' : 'decode'
const probeFn = mode === 'import' ? 'importProbe' : 'streamProbe'
const errorsManifest = join(root, 'bench/codecs/errors/manifest.json')
if (existsSync(errorsManifest))
  manifest.fixtures.push(
    ...JSON.parse(readFileSync(errorsManifest, 'utf8')).map((f) => ({ ...f, markers: [] })),
  )

const targets = await (await fetch('http://localhost:9333/json')).json()
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve)
  ws.addEventListener('error', reject)
})
let id = 0
let crashed = false
const waiters = new Map()
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.method === 'Inspector.targetCrashed') {
    crashed = true
    for (const waiter of waiters.values()) waiter.reject(new Error('renderer crashed'))
  }
  if (message.id && waiters.has(message.id)) {
    if (message.error) {
      waiters.get(message.id).reject(new Error(`${message.error.code}: ${message.error.message}`))
      waiters.delete(message.id)
      return
    }
    waiters.get(message.id).resolve(message)
    waiters.delete(message.id)
  }
})
// A dropped connection (e.g. the app died) fails every pending call instead of hanging.
ws.addEventListener('close', () => {
  crashed = true
  for (const waiter of waiters.values()) waiter.reject(new Error('DevTools connection closed'))
  waiters.clear()
})
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const i = ++id
    waiters.set(i, { resolve, reject })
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
  if (r.result?.result?.value === undefined) throw new Error('evaluate returned no value')
  return r.result.result.value
}
const adb = (...args) => String(execFileSync(ADB, args))
const awake = () => /mWakefulness=Awake/.test(adb('shell', 'dumpsys', 'power'))
const mb = (kib) => Math.round(kib * 1.024) / 1000 // VmRSS is in KiB; report decimal MB (NFR-6)
// The pid must be a WebView renderer whose memory we can read, or every reading would be 0.
const cmdline = adb('shell', `cat /proc/${pid}/cmdline`)
if (
  !cmdline.includes('sandboxed_process') ||
  !/VmRSS/.test(adb('shell', `grep VmRSS /proc/${pid}/status`))
)
  throw new Error(`${pid} is not a readable WebView renderer process`)
mkdirSync(join(root, 'bench/results/m1'), { recursive: true })
const outFile = join(root, `bench/results/m1/${mode}-pixel${filter ? `-${filter}` : ''}.json`)

function sampler() {
  const samples = []
  const child = spawn(ADB, [
    'shell',
    `while true; do grep VmRSS /proc/${pid}/status; sleep 0.05; done`,
  ])
  let buffer = ''
  child.stdout.on('data', (data) => {
    buffer += data
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      const kib = parseInt(line.split(':')[1])
      if (kib) samples.push(mb(kib))
    }
  })
  return { samples, stop: () => (child.kill(), samples) }
}

await call('Inspector.enable')
await call('Runtime.enable')
await call('Page.navigate', { url: 'https://localhost/codecs.html' })
for (
  let i = 0;
  i < 50 && !(await evaluate('Boolean(window.__pulseCodecs)').catch(() => false));
  i++
) {
  await new Promise((r) => setTimeout(r, 200))
}
console.log(
  'wake lock:',
  await evaluate(
    "navigator.wakeLock?.request('screen').then(() => 'held', (e) => e.name) ?? 'unsupported'",
  ),
)
const results = {
  browser: 'pixel',
  env: await evaluate('window.__pulseCodecs.environment()'),
  fixtures: [],
  songs: [],
}
const save = () => writeFileSync(outFile, JSON.stringify(results, null, 1))

async function measured(expression) {
  if (crashed)
    return {
      decoded: false,
      crashed: true,
      error: { name: 'RendererCrash', message: 'earlier crash' },
    }
  if (!awake()) return null
  await call('HeapProfiler.collectGarbage').catch(() => {})
  await new Promise((r) => setTimeout(r, 300))
  const s = sampler()
  // The baseline is the first sample, so wait for it before starting.
  for (let i = 0; i < 50 && s.samples.length === 0; i++) await new Promise((r) => setTimeout(r, 50))
  await new Promise((r) => setTimeout(r, 100))
  let r
  try {
    r = await evaluate(expression)
  } catch (error) {
    r = {
      decoded: false,
      crashed,
      error: { name: crashed ? 'RendererCrash' : 'Exception', message: String(error.message) },
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 200))
  const samples = s.stop()
  const peak = Math.max(...samples)
  // Too few samples to trust: no memory reading rather than a made-up 0.
  r.memory =
    samples.length >= 3
      ? {
          baselineMB: samples[0],
          peakMB: peak,
          peakAboveBaselineMB: Math.round((peak - samples[0]) * 10) / 10,
          samples: samples.length,
          awakeAfter: awake(),
        }
      : { samples: samples.length, awakeAfter: awake() }
  return r
}

for (const f of manifest.fixtures.filter((f) => f.id.includes(filter))) {
  const stream = await measured(
    `window.__pulseCodecs.${probeFn}(${JSON.stringify(BASE + f.file)}, { markers: ${JSON.stringify(f.markers)} })`,
  )
  if (!stream) {
    console.log('screen is off: stopping, timings would be invalid (results so far are saved)')
    break
  }
  results.fixtures.push({ id: f.id, stream })
  save()
  console.log(
    f.id.padEnd(30),
    stream.decoded
      ? `${stream.path ?? 'stream'} ${String(stream.decodeMs).padStart(6)} ms (sink ${stream.sinkMs} ms, ${stream.chunks} chunks)  +${stream.memory.peakAboveBaselineMB ?? '?'} MB`
      : `FAIL ${stream.error?.message ?? stream.error}`,
  )
}
if (!filter && mode === 'decode') {
  for (const s of manifest.songs) {
    const r = await measured(
      `window.__pulseCodecs.compareSongStream(${JSON.stringify(`${BASE}personal/${s.id}.mp3`)}, ${JSON.stringify(BASE + s.reference.file)}, ${JSON.stringify(s.reference)})`,
    )
    if (!r) break
    results.songs.push({ id: s.id, ...r })
    save()
    console.log(
      s.id.padEnd(30),
      r.decoded
        ? `ok ${r.decodeMs} ms  len vs ffmpeg ${r.lengthVsFfmpeg}  offsets ${r.excerpts.map((e) => e.offsetMs).join('/')}  +${r.memory.peakAboveBaselineMB ?? '?'} MB`
        : `FAIL ${r.error}`,
    )
  }
}
save()
ws.close()
