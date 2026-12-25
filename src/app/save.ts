import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { safeFileName } from '../core/export/file-name'
import { isNativeApp } from '../platform/runtime'

/**
 * Saves an export (SPEC FR-X7). Desktop: the File System Access save dialog where there is one,
 * else a download. Android app: written to the app's cache in pieces (the plugin takes base64
 * strings, and one string for a whole song would be huge), then offered in the share sheet.
 */

/** Bytes per append; a multiple of 3 so each piece base64-encodes on its own. */
const PIECE = 3 * 1024 * 1024

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

async function saveNative(file: Blob, name: string) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  for (let at = 0; at < bytes.length || at === 0; at += PIECE) {
    const options = {
      path: name,
      directory: Directory.Cache,
      data: base64(bytes.subarray(at, at + PIECE)),
    }
    if (at === 0) await Filesystem.writeFile(options)
    else await Filesystem.appendFile(options)
  }
  const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Cache })
  await Share.share({ title: name, files: [uri] })
}

type SavePicker = (options: {
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
}) => Promise<{
  createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>
}>

export async function saveFile(file: Blob, title: string): Promise<void> {
  const name = safeFileName(title)
  if (isNativeApp()) return saveNative(file, name)
  const picker = (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker
  if (picker) {
    try {
      const handle = await picker({
        suggestedName: name,
        types: [{ description: 'WAV audio', accept: { 'audio/wav': ['.wav'] } }],
      })
      const writable = await handle.createWritable()
      await writable.write(file)
      await writable.close()
      return
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return // the user cancelled
      throw error
    }
  }
  const url = URL.createObjectURL(file)
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
