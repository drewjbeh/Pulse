import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { isNativeApp } from './runtime'
import { cleanName, type SharedFile } from './shared-file'

const PROBLEMS = {
  unsupported: "Pulse can't open what the other app sent. Try “Open audio file”.",
  own: 'This is an export of Pulse itself. To open it, choose “Open audio file”.',
  unreadable:
    'The file from the other app could not be read. Share it again, or try “Open audio file”.',
  large: 'The file from the other app is too large: Pulse takes songs up to 15 minutes.',
  full: "There isn't enough storage left for the file from the other app.",
}

/** android/app/src/main/java/app/pulse/metronome/OpenWithPlugin.java */
const OpenWith = registerPlugin<{
  take(): Promise<{ pending?: string; file?: SharedFile; error?: keyof typeof PROBLEMS }>
  decline(): Promise<void>
  discard(options: { path: string }): Promise<void>
  addListener(event: 'changed', listener: () => void): Promise<PluginListenerHandle>
}>('OpenWith')

/** Files that arrive sooner than this are opened without a word about it. */
const SOON_MS = 700

export interface SharedFileHandlers {
  /** A file takes a while to arrive; `name` as far as it is known. */
  onpending: (name: string | null) => void
  /** It is there. `soon`: before `onpending` was called. */
  onfile: (file: SharedFile, soon: boolean) => void
  onproblem: (message: string) => void
}

/** `onpending` was called for the file on its way. */
let told = false
/** How often the user declined one: an answer asked for before that is about the declined file. */
let declined = 0

/**
 * Tells of each file another app gives to Pulse, the one that started it included. Returns a
 * function that ends it.
 */
export function onSharedFile({ onpending, onfile, onproblem }: SharedFileHandlers): () => void {
  if (!isNativeApp()) return () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  const look = async (late = false) => {
    const before = declined
    const { pending, file, error } = await OpenWith.take()
    if (before !== declined) {
      if (file) discardShared(file)
      return
    }
    if (!late) clearTimeout(timer)
    if (pending !== undefined) {
      if (late) {
        told = true
        onpending(pending ? cleanName(pending) : null)
      } else {
        told = false // a new one
        timer = setTimeout(() => void look(true).catch(() => {}), SOON_MS)
      }
      return
    }
    const soon = !told
    told = false // the next one is new
    if (file) onfile({ ...file, name: cleanName(file.name) }, soon)
    else if (error) onproblem(PROBLEMS[error])
  }
  const changed = () => void look().catch(() => {})
  const listening = OpenWith.addListener('changed', changed).catch(() => null)
  changed() // sent before the page was there
  return () => {
    clearTimeout(timer)
    void listening.then((listener) => listener?.remove())
  }
}

/** The user doesn't want the file that is still arriving. */
export function declineShared() {
  declined++
  told = false
  void OpenWith.decline().catch(() => {})
}

/** The copy isn't needed any more. */
export const discardShared = ({ path }: SharedFile) =>
  void OpenWith.discard({ path }).catch(() => {})
