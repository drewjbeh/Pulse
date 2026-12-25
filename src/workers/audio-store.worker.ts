import type { StoreAudioRequest, StoreAudioResponse } from './protocol'

/**
 * Copies a song's file into OPFS (SPEC FR-S1), a piece at a time. In a worker because Safari 17
 * writes OPFS files only through sync access handles, which exist only in workers.
 */
const scope = self as DedicatedWorkerGlobalScope
const PIECE = 4 * 1024 * 1024

async function store({ folder, name, file }: StoreAudioRequest) {
  const root = await scope.navigator.storage.getDirectory()
  const directory = await root.getDirectoryHandle(folder, { create: true })
  const handle = await directory.getFileHandle(name, { create: true })
  try {
    const access = await handle.createSyncAccessHandle()
    try {
      access.truncate(0)
      for (let at = 0; at < file.size; at += PIECE) {
        const piece = new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer())
        if (access.write(piece, { at }) !== piece.length)
          throw new DOMException('not enough space', 'QuotaExceededError')
      }
      access.flush()
    } finally {
      access.close()
    }
  } catch (error) {
    await directory.removeEntry(name).catch(() => undefined) // no half copies
    throw error
  }
}

scope.onmessage = (event: MessageEvent<StoreAudioRequest>) => {
  store(event.data).then(
    () => scope.postMessage({ ok: true } satisfies StoreAudioResponse),
    (error: unknown) =>
      scope.postMessage({
        ok: false,
        full: error instanceof DOMException && error.name === 'QuotaExceededError',
        message: error instanceof Error ? error.message : String(error),
      } satisfies StoreAudioResponse),
  )
}
