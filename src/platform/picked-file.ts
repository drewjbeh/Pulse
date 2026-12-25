import { isNativeApp } from './runtime'

/** Above any song Pulse takes (15 minutes of 24-bit 96 kHz stereo are 520 MB): it isn't copied. */
const MAX_BYTES = 600e6

/**
 * A picked file that is quick to read. In the Android app a picked file is another app's document:
 * each read takes about 50 ms however little it reads (measured on the Pixel: 50 s more for a
 * 15-minute WAV), and all of them fail once the document is deleted. So it is read once, as a
 * stream, into a blob of Pulse's own. Elsewhere the file is as good as a copy.
 */
export async function ownFile(file: File): Promise<File> {
  if (!isNativeApp() || file.size > MAX_BYTES) return file
  try {
    const { name, type, lastModified } = file
    const blob = await new Response(file.stream()).blob()
    await blob.slice(0, 1).arrayBuffer() // fails if there was no room to keep it
    return new File([blob], name, { type, lastModified })
  } catch {
    return file // slower, but it may do; if not, the import tells what is wrong with it
  }
}
