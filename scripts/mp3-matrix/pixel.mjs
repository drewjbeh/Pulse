#!/usr/bin/env node
// Spike S5 on the phone: the same cases as desktop.mjs, in the Pulse WebView over the DevTools
// protocol, with the renderer's VmRSS sampled every 50 ms during each encode (the encoder
// workers are threads of that process).
// Prerequisites: debug APK with mp3.html installed and in front, screen on, and
//   adb forward tcp:9333 localabstract:webview_devtools_remote_<pidof app.pulse.metronome>
// <rendererPid> is the WebView sandboxed_process started right after Pulse (adb shell ps -A -o
// PID,STIME,NAME). The page holds a screen wake lock; a run stops if the screen turns off anyway.
// Usage: node scripts/mp3-matrix/pixel.mjs <rendererPid> roundtrip|speed   (ONLY= filters labels)
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { label, roundTripCases, speedCases } from './cases.mjs'

const root = new URL('../..', import.meta.url).pathname
const ADB = process.env.ADB ?? 'adb'
const [pid, mode = 'roundtrip'] = process.argv.slice(2)
if (!pid) throw new Error('usage: pixel.mjs <rendererPid> roundtrip|speed')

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
    const waiter = waiters.get(message.id)
    waiters.delete(message.id)
    if (message.error) waiter.reject(new Error(`${message.error.code}: ${message.error.message}`))
    else waiter.resolve(message)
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
const cmdline = adb('shell', `cat /proc/${pid}/cmdline`)
if (
  !cmdline.includes('sandboxed_process') ||
  !/VmRSS/.test(adb('shell', `grep VmRSS /proc/${pid}/status`))
)
  throw new Error(`${pid} is not a readable WebView renderer process`)
mkdirSync(join(root, 'bench/results/s5'), { recursive: true })
const outFile = join(root, `bench/results/s5/pixel-${mode}.json`)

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
await call('Page.navigate', { url: 'https://localhost/mp3.html' })
for (let i = 0; i < 50 && !(await evaluate('Boolean(window.__pulseMp3)').catch(() => false)); i++) {
  await new Promise((r) => setTimeout(r, 200))
}
console.log(
  'wake lock:',
  await evaluate(
    "navigator.wakeLock?.request('screen').then(() => 'held', (e) => e.name) ?? 'unsupported'",
  ),
)
const results = {
  platform: 'pixel',
  mode,
  userAgent: await evaluate('navigator.userAgent'),
  results: [],
}
const save = () => writeFileSync(outFile, JSON.stringify(results, null, 1))

async function measured(expression) {
  if (crashed) return { error: 'renderer crashed earlier' }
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
    r = { error: crashed ? 'renderer crashed' : String(error.message) }
  }
  await new Promise((resolve) => setTimeout(resolve, 200))
  const samples = s.stop()
  const peak = Math.max(...samples)
  r.memory =
    samples.length >= 3
      ? {
          baselineMB: samples[0],
          peakAboveBaselineMB: Math.round((peak - samples[0]) * 10) / 10,
          samples: samples.length,
          awakeAfter: awake(),
        }
      : { samples: samples.length, awakeAfter: awake() }
  return r
}

const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
const cases = (mode === 'speed' ? speedCases() : roundTripCases()).filter(
  (o) => !only || only.test(label(o)),
)
for (const options of cases) {
  const method = mode === 'speed' ? 'speed' : 'roundTrip'
  const r = await measured(`window.__pulseMp3.${method}(${JSON.stringify(options)})`)
  if (!r) {
    console.log('screen is off: stopping, timings would be invalid (results so far are saved)')
    break
  }
  results.results.push({ options, ...r })
  save()
  const memory = `+${r.memory.peakAboveBaselineMB ?? '?'} MB`
  if (r.error) console.log(label(options).padEnd(34), 'FAIL', r.error)
  else if (mode === 'speed')
    console.log(label(options).padEnd(34), `${r.realtime}× real time, ${r.totalMs} ms, ${memory}`)
  else
    for (const v of r.variants)
      console.log(
        label(options).padEnd(34),
        v.name.padEnd(7),
        v.decoded
          ? `len ${String(v.lengthErrorMs).padStart(7)} ms  offsets ${v.offsetsMs.map((o) => (o === null ? '–' : o.toFixed(2))).join(' ')}`
          : `FAIL ${v.error}`,
        memory,
      )
}
save()
ws.close()
