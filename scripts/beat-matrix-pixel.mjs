#!/usr/bin/env node
// M2b end to end on the phone: the seed songs through the app's import and analysis (bench.html
// runSong: importAudio, engine loaded in parallel, Beat This! on WebGPU), with the WebView
// renderer's VmRSS sampled every 100 ms. WebGPU memory partly lives in the GPU process, which this
// does not see. Prerequisites: debug APK in front, screen on, scripts/codec-matrix/push-pixel.sh
// done (the songs are files/codecs/personal/song-N.mp3), and
//   adb forward tcp:9333 localabstract:webview_devtools_remote_<pidof app.pulse.metronome>
// Usage: node scripts/beat-matrix-pixel.mjs <rendererPid>
import { execFileSync, spawn } from 'node:child_process'

const ADB = process.env.ADB ?? 'adb'
const pid = process.argv[2]
if (!pid) throw new Error('usage: beat-matrix-pixel.mjs <rendererPid>')
const BASE =
  'https://localhost/_capacitor_file_/data/user/0/app.pulse.metronome/files/codecs/personal/'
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
const awake = () =>
  /mWakefulness=Awake/.test(String(execFileSync(ADB, ['shell', 'dumpsys', 'power'])))

await call('Page.navigate', { url: 'https://localhost/bench.html' })
for (let i = 0; i < 50 && !(await evaluate('Boolean(window.__pulseBench)').catch(() => false)); i++)
  await new Promise((r) => setTimeout(r, 200))
console.log(
  'wake lock:',
  await evaluate("navigator.wakeLock?.request('screen').then(() => 'held', (e) => e.name)"),
)
for (const n of [1, 2, 3, 4, 5, 6]) {
  if (!awake()) {
    console.log('screen is off: stopping')
    break
  }
  const samples = []
  const sampler = spawn(ADB, [
    'shell',
    `while true; do grep VmRSS /proc/${pid}/status; sleep 0.1; done`,
  ])
  sampler.stdout.on('data', (d) => {
    for (const line of String(d).split('\n')) {
      const kib = parseInt(line.split(':')[1])
      if (kib) samples.push(kib / 1000)
    }
  })
  await new Promise((r) => setTimeout(r, 400))
  let result
  try {
    result = await evaluate(
      `window.__pulseBench.runSong(${JSON.stringify(`${BASE}song-${n}.mp3`)})`,
    )
  } catch (error) {
    result = { error: error.message }
  }
  sampler.kill()
  const memory =
    samples.length > 3
      ? `+${Math.round(Math.max(...samples) - samples[0])} MB (baseline ${Math.round(samples[0])})`
      : 'memory ?'
  console.log(`song-${n}`, JSON.stringify(result), memory)
}
await call('Page.navigate', { url: 'https://localhost/' })
ws.close()
