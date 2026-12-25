import { detectWasmFeatures } from '../core/wasm-features'
import { isInstalledPwa, isNativeApp, platformName } from '../platform/runtime'
import type { WorkerDiagnostics } from '../workers/protocol'

/**
 * System check (M0): reports the platform facts the spikes depend on, on whatever device runs
 * the app. Nothing here leaves the device.
 */

export type Status = 'ok' | 'warn' | 'info'

export interface DiagnosticRow {
  label: string
  value: string
  status: Status
}

export interface DiagnosticGroup {
  title: string
  rows: DiagnosticRow[]
}

const yesNo = (
  value: boolean,
  whenMissing: Status = 'warn',
): Pick<DiagnosticRow, 'value' | 'status'> =>
  value ? { value: 'yes', status: 'ok' } : { value: 'no', status: whenMissing }

const info = (label: string, value: string): DiagnosticRow => ({ label, value, status: 'info' })

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) return 'unknown'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(value < 10 && unit > 0 ? 1 : 0)} ${units[unit]}`
}

function platformGroup(): DiagnosticGroup {
  return {
    title: 'Platform',
    rows: [
      info('Runtime', isNativeApp() ? `Android app (${platformName()})` : 'Browser'),
      info('Installed as PWA', isInstalledPwa() ? 'yes' : 'no'),
      info('Online', navigator.onLine ? 'yes' : 'no'),
      info('User agent', navigator.userAgent),
    ],
  }
}

async function audioGroup(): Promise<DiagnosticGroup> {
  const rows: DiagnosticRow[] = [
    { label: 'AudioWorklet', ...yesNo(typeof AudioWorkletNode === 'function') },
    { label: 'WebCodecs AudioDecoder', ...yesNo(typeof AudioDecoder === 'function', 'info') },
  ]
  try {
    // Created suspended (no user gesture yet) and closed straight away: only reads properties.
    const context = new AudioContext()
    rows.push(info('Output sample rate', `${context.sampleRate} Hz`))
    rows.push(info('Base latency', `${(context.baseLatency * 1000).toFixed(1)} ms`))
    await context.close()
  } catch (error) {
    rows.push({ label: 'AudioContext', value: String(error), status: 'warn' })
  }
  return { title: 'Audio', rows }
}

/** Playback-support hints only; the real decode test is spike S4. */
function codecGroup(): DiagnosticGroup {
  const audio = document.createElement('audio')
  const formats: [string, string][] = [
    ['WAV', 'audio/wav'],
    ['MP3', 'audio/mpeg'],
    ['AAC / M4A', 'audio/mp4; codecs="mp4a.40.2"'],
    ['OGG Vorbis', 'audio/ogg; codecs="vorbis"'],
    ['Opus', 'audio/ogg; codecs="opus"'],
    ['FLAC', 'audio/flac'],
    ['AIFF', 'audio/aiff'],
  ]
  return {
    title: 'Codec hints (canPlayType)',
    rows: formats.map(([label, mime]) => {
      const answer = audio.canPlayType(mime)
      return {
        label,
        value: answer || 'no',
        status: answer === 'probably' ? 'ok' : answer === 'maybe' ? 'info' : 'warn',
      }
    }),
  }
}

async function storageGroup(): Promise<DiagnosticGroup> {
  const rows: DiagnosticRow[] = []
  const storage = navigator.storage as StorageManager | undefined
  if (!storage)
    return { title: 'Storage', rows: [{ label: 'Storage API', value: 'missing', status: 'warn' }] }

  const estimate = await storage.estimate().catch(() => undefined)
  rows.push(info('Quota', formatBytes(estimate?.quota)))
  rows.push(info('Used', formatBytes(estimate?.usage)))
  rows.push({
    label: 'Persistent storage',
    ...yesNo(await storage.persisted().catch(() => false), 'info'),
  })

  const opfs = await storage.getDirectory().then(
    () => true,
    () => false,
  )
  rows.push({ label: 'OPFS (session audio)', ...yesNo(opfs) })
  rows.push({
    label: 'File System Access (save dialog)',
    ...yesNo('showSaveFilePicker' in window, 'info'),
  })
  return { title: 'Storage', rows }
}

function runWorkerDiagnostics(timeoutMs = 5000): Promise<WorkerDiagnostics> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../workers/diagnostics.worker.ts', import.meta.url), {
      type: 'module',
    })
    const timer = setTimeout(() => {
      worker.terminate()
      reject(new Error(`no answer within ${timeoutMs} ms`))
    }, timeoutMs)
    worker.onmessage = (event: MessageEvent<WorkerDiagnostics>) => {
      clearTimeout(timer)
      worker.terminate()
      resolve(event.data)
    }
    worker.onerror = (event) => {
      clearTimeout(timer)
      worker.terminate()
      reject(new Error(event.message || 'worker failed to start'))
    }
    worker.postMessage(null)
  })
}

async function computeGroup(): Promise<DiagnosticGroup> {
  const main = detectWasmFeatures()
  const rows: DiagnosticRow[] = [
    { label: 'Cross-origin isolated (page)', ...yesNo(window.crossOriginIsolated, 'info') },
    { label: 'WASM SIMD', ...yesNo(main.simd) },
    { label: 'SharedArrayBuffer', ...yesNo(main.threads, 'info') },
    info('CPU threads', String(navigator.hardwareConcurrency)),
  ]
  try {
    const worker = await runWorkerDiagnostics()
    rows.push({ label: 'Module worker', value: 'yes', status: 'ok' })
    rows.push({ label: 'WASM SIMD (worker)', ...yesNo(worker.wasm.simd) })
    rows.push({
      label: 'Cross-origin isolated (worker)',
      ...yesNo(worker.crossOriginIsolated, 'info'),
    })
    rows.push({ label: 'OffscreenCanvas (worker)', ...yesNo(worker.offscreenCanvas, 'info') })
  } catch (error) {
    rows.push({ label: 'Module worker', value: String(error), status: 'warn' })
  }
  return { title: 'Compute', rows }
}

export async function collectDiagnostics(): Promise<DiagnosticGroup[]> {
  return Promise.all([
    Promise.resolve(platformGroup()),
    computeGroup(),
    audioGroup(),
    storageGroup(),
    Promise.resolve(codecGroup()),
  ])
}
