import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { canWriteBinary, writeExportFile } from '../platform/export-file'
import { isNativeApp } from '../platform/runtime'

/**
 * Saves an export (SPEC FR-X7). Desktop: the File System Access save dialog where there is one,
 * else a download. Android app: written to the app's cache, then offered in the share sheet.
 *
 * The dialog comes before the export is rendered: browsers only show one within a few seconds of
 * a click, and rendering can take longer.
 */
export interface SaveTarget {
  /** False if the user cancelled the share sheet. */
  save(file: Blob, signal?: AbortSignal): Promise<boolean>
  /** Nothing will be saved: removes the empty file that the dialog left. True if there was one. */
  discard(): Promise<boolean>
}

/** Bytes per append; a multiple of 3 so each piece base64-encodes on its own. */
const PIECE = 3 * 1024 * 1024
/**
 * The app's cache folder for exports, each in a folder of its own named by the time. Other apps
 * read from it for a while after sharing, so a later export must not touch it.
 */
const EXPORTS = 'exports'
const KEEP_MS = 60 * 60 * 1000

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** Android clears the cache only when the device runs low, and exports are large. */
async function clearOldExports() {
  const directory = Directory.Cache
  const { files } = await Filesystem.readdir({ path: EXPORTS, directory }).catch(() => ({
    files: [], // nothing was exported yet
  }))
  for (const { name } of files)
    if (!(Date.now() - Number(name) < KEEP_MS))
      await Filesystem.rmdir({ path: `${EXPORTS}/${name}`, directory, recursive: true }).catch(
        () => {},
      )
}

/** For an old WebView: Capacitor's plugin takes base64, and one string for a song would be huge. */
async function writeBase64(
  place: { path: string; directory: Directory },
  file: Blob,
  signal?: AbortSignal,
) {
  for (let at = 0; at < file.size || at === 0; at += PIECE) {
    signal?.throwIfAborted()
    const piece = await file.slice(at, at + PIECE).arrayBuffer()
    const data = base64(new Uint8Array(piece))
    if (at === 0) await Filesystem.writeFile({ ...place, data, recursive: true })
    else await Filesystem.appendFile({ ...place, data })
  }
  signal?.throwIfAborted()
}

async function share(file: Blob, name: string, signal?: AbortSignal): Promise<boolean> {
  await clearOldExports()
  const directory = Directory.Cache
  const time = Date.now()
  const folder = `${EXPORTS}/${time}`
  const place = { path: `${folder}/${name}`, directory }
  try {
    if (canWriteBinary()) await writeExportFile(`${time}/${name}`, file, signal)
    else await writeBase64(place, file, signal)
  } catch (error) {
    await Filesystem.rmdir({ path: folder, directory, recursive: true }).catch(() => {})
    throw error
  }
  const { uri } = await Filesystem.getUri(place)
  try {
    await Share.share({ title: name, files: [uri] })
  } catch (error) {
    if (error instanceof Error && /cancell?ed/i.test(error.message)) return false
    throw error
  }
  return true
}

function download(file: Blob, name: string) {
  const url = URL.createObjectURL(file)
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

interface FileHandle {
  createWritable(): Promise<{
    write(data: Blob): Promise<void>
    close(): Promise<void>
    abort(): Promise<void>
  }>
  getFile(): Promise<File>
  /** Not in every browser that has the dialog. */
  remove?(): Promise<void>
}
type SavePicker = (options: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<FileHandle>

const TYPES: Record<string, { description: string; type: string }> = {
  wav: { description: 'WAV audio', type: 'audio/wav' },
  mp3: { description: 'MP3 audio', type: 'audio/mpeg' },
  mid: { description: 'MIDI file', type: 'audio/midi' },
  csv: { description: 'CSV table', type: 'text/csv' },
  txt: { description: 'Text', type: 'text/plain' },
  json: { description: 'JSON', type: 'application/json' },
}

/** Where to save a file called `name`; null if the user cancelled. Call it right after a click. */
export async function chooseTarget(name: string): Promise<SaveTarget | null> {
  if (isNativeApp())
    return { save: (file, signal) => share(file, name, signal), discard: async () => false }
  const picker = (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker
  if (!picker)
    return {
      save: async (file) => {
        download(file, name)
        return true
      },
      discard: async () => false,
    }
  const extension = name.slice(name.lastIndexOf('.') + 1)
  const { description, type } = TYPES[extension]!
  let handle: FileHandle
  try {
    handle = await picker({
      suggestedName: name,
      types: [{ description, accept: { [type]: [`.${extension}`] } }],
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null
    throw error
  }
  return {
    save: async (file, signal) => {
      const writable = await handle.createWritable()
      const stopped = new Promise<never>((_, reject) => {
        const stop = () => reject(signal!.reason as Error)
        if (signal?.aborted) stop()
        signal?.addEventListener('abort', stop)
      })
      try {
        // Nothing is in the file before `close`.
        await Promise.race([writable.write(file), stopped])
        await writable.close()
      } catch (error) {
        await writable.abort().catch(() => {})
        throw error
      }
      return true
    },
    discard: async () => {
      const left = await handle.getFile().catch(() => null)
      if (left?.size !== 0 || !handle.remove) return false
      return handle.remove().then(
        () => true,
        () => false,
      )
    },
  }
}
