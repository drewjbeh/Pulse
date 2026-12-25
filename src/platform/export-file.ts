/**
 * Writes an export into the Android app's cache with binary messages: base64 through Capacitor's
 * bridge took 100 ms per megabyte on the Pixel, longer than rendering the song.
 * See android/app/src/main/java/app/pulse/metronome/ExportFilePlugin.java.
 */
interface Port {
  postMessage(message: string | ArrayBuffer): void
  onmessage: ((event: MessageEvent<string>) => void) | null
}

/** Bytes per message: enough to be fast, little enough to stop soon after a cancel. */
const PIECE = 4 * 1024 * 1024

const nativePort = () => (globalThis as { pulseExportFile?: Port }).pulseExportFile ?? null

/** False with an old WebView, which has no binary messages. */
export const canWriteBinary = () => nativePort() !== null

/** One file at a time: a cancelled one is closed before the next one opens. */
let last: Promise<unknown> = Promise.resolve()

/** Writes `file` to `path`, below the cache's exports folder. */
export function writeExportFile(path: string, file: Blob, signal?: AbortSignal): Promise<void> {
  const run = last.then(() => write(nativePort()!, path, file, signal))
  last = run.catch(() => {})
  return run
}

async function write(port: Port, path: string, file: Blob, signal?: AbortSignal) {
  const send = (message: string | ArrayBuffer) =>
    new Promise<void>((resolve, reject) => {
      port.onmessage = ({ data }) => (data === 'ok' ? resolve() : reject(new Error(data)))
      port.postMessage(message)
    })
  signal?.throwIfAborted()
  try {
    await send(`open:${path}`)
    for (let at = 0; at < file.size; at += PIECE) {
      const piece = await file.slice(at, at + PIECE).arrayBuffer()
      signal?.throwIfAborted()
      await send(piece)
    }
  } finally {
    await send('close')
  }
  signal?.throwIfAborted()
}
