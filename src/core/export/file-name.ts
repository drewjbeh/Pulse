import type { ExportSettings } from '../beatmap/types'

/** A title as a file name: without the characters a file system takes as a path or refuses. */
export const safeFileName = (name: string): string =>
  // eslint-disable-next-line no-control-regex
  name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')

/** What a file system takes for one name, in UTF-8. */
const MAX_BYTES = 255
const bytesOf = (text: string) => new TextEncoder().encode(text).length

/** `title` + `suffix` as a file name; a very long title is cut, the suffix never. */
export function fileName(title: string, suffix: string): string {
  const characters = [...safeFileName(title)]
  const room = MAX_BYTES - bytesOf(suffix)
  while (bytesOf(characters.join('')) > room) characters.pop()
  return characters.join('').trimEnd() + suffix
}

const EXTENSIONS: Record<ExportSettings['format'], string> = {
  wav16: 'wav',
  wav24: 'wav',
  mp3: 'mp3',
  midi: 'mid',
  csv: 'csv',
  audacity: 'txt',
}

export const isAudio = (format: ExportSettings['format']): format is 'wav16' | 'wav24' | 'mp3' =>
  format === 'wav16' || format === 'wav24' || format === 'mp3'

/** "Song – click mix – loop – 75%.mp3": what the file holds (FR-X5). */
export function exportName(
  title: string,
  { format, mode, splitClickSide }: Pick<ExportSettings, 'format' | 'mode' | 'splitClickSide'>,
  { loop, speed }: { loop: boolean; speed: number },
): string {
  const audio = {
    click: 'click',
    mix: 'click mix',
    split: `click ${splitClickSide} split`,
  }[mode]
  const content = isAudio(format)
    ? audio
    : { midi: 'click', csv: 'beats', audacity: 'labels' }[format]
  const parts = ['', content]
  if (loop) parts.push('loop')
  if (speed !== 1) parts.push(`${Math.round(speed * 100)}%`)
  return fileName(title, `${parts.join(' – ')}.${EXTENSIONS[format]}`)
}
