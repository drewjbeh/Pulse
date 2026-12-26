import { Capacitor } from '@capacitor/core'

/** A file another app opened with Pulse or shared with it: a copy in the app's cache. */
export interface SharedFile {
  name: string
  path: string
  size: number
}

/** Reads the copy into memory. */
export async function readShared({ name, path, size }: SharedFile): Promise<File> {
  const response = await fetch(Capacitor.convertFileSrc(path))
  const blob = response.ok ? await response.blob() : null
  if (blob?.size !== size) throw new Error(`“${name}” could not be read. Share it again.`)
  await blob.slice(0, 1).arrayBuffer() // fails if there was no room to keep it
  return new File([blob], name)
}

const MAX_NAME = 120
/**
 * Control characters, line breaks, and invisible ones, among them those that turn the direction of
 * text around. Not the joiners (U+200C, U+200D): Persian, Sinhala and many emoji need them.
 */
const UNSEEN =
  /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu

/** Another app's name for a file as one to show and keep: no path, no tricks, not endless. */
export function cleanName(name: string): string {
  const last = name.split(/[/\\]/).at(-1)!
  const seen = last.replace(UNSEEN, '').replace(/^[\s.]+|\s+$/g, '')
  const [, stem = '', extension = ''] = /^(.*?)(\.[A-Za-z0-9]{1,5})?$/su.exec(seen)!
  const short = [...stem].slice(0, MAX_NAME).join('').trimEnd()
  return `${/[^\u200C\u200D]/.test(short) ? short : 'Shared audio'}${extension}`
}
