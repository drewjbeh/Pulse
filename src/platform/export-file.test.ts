import { afterEach, describe, expect, it, vi } from 'vitest'
import { canWriteBinary, writeExportFile } from './export-file'

/** The native side: answers each message a moment later, and keeps the files. */
function fakePort({ fail = '', onBytes = () => {} } = {}) {
  const files = new Map<string, Buffer>()
  const log: string[] = []
  let open: string | null = null
  const port = {
    onmessage: null as ((event: { data: string }) => void) | null,
    postMessage(message: string | ArrayBuffer) {
      let reply = 'ok'
      if (typeof message !== 'string') {
        log.push('bytes')
        onBytes()
        if (fail) reply = fail
        else if (open === null) reply = 'no export file is open'
        else files.set(open, Buffer.concat([files.get(open)!, Buffer.from(message)]))
      } else {
        log.push(message)
        open = message.startsWith('open:') ? message.slice(5) : null
        if (open !== null) files.set(open, Buffer.alloc(0))
      }
      setTimeout(() => port.onmessage?.({ data: reply }), 1)
    },
  }
  vi.stubGlobal('pulseExportFile', port)
  return { files, log }
}

const MB = 1024 * 1024
const bytes = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 7 + (i >> 9)) & 0xff)

describe('writeExportFile', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is not there with an old WebView', () => {
    expect(canWriteBinary()).toBe(false)
  })

  it('writes the file in pieces, in order', async () => {
    const { files, log } = fakePort()
    const data = bytes(4 * MB + 5)
    await writeExportFile('1/a.wav', new Blob([data]))
    expect(log).toEqual(['open:1/a.wav', 'bytes', 'bytes', 'close'])
    expect(files.get('1/a.wav')!.equals(Buffer.from(data))).toBe(true)
  })

  it('passes on what went wrong, and closes the file', async () => {
    const { log } = fakePort({ fail: 'No space left on device' })
    await expect(writeExportFile('1/a.wav', new Blob([bytes(9)]))).rejects.toThrow('No space left')
    expect(log).toEqual(['open:1/a.wav', 'bytes', 'close'])
  })

  it('stops when cancelled, and the next file waits until the last one is closed', async () => {
    const abort = new AbortController()
    const { files, log } = fakePort({ onBytes: () => abort.abort(new Error('cancelled')) })
    const first = writeExportFile('1/a.wav', new Blob([bytes(9 * MB)]), abort.signal)
    const stopped = expect(first).rejects.toThrow('cancelled')
    await writeExportFile('2/b.wav', new Blob([bytes(3)]))
    await stopped
    expect(log).toEqual(['open:1/a.wav', 'bytes', 'close', 'open:2/b.wav', 'bytes', 'close'])
    expect([...files.get('2/b.wav')!]).toEqual([...bytes(3)])
  })
})
