import {
  storageTotals,
  type SessionAnalysis,
  type SessionBody,
  type SessionSummary,
  type SongFile,
  type StorageUse,
} from '../../core/session/session'
import { deviceFree } from '../../platform/device-storage'
import type { StoreAudioRequest, StoreAudioResponse } from '../../workers/protocol'

/**
 * Saved songs (SPEC §4.7): the records in IndexedDB, one store each, and the audio in OPFS, one
 * file per session under its id.
 */

const NAME = 'pulse'
/** Raise it when a record's shape changes, and convert the old ones in `upgrade`. */
const VERSION = 1
const AUDIO_FOLDER = 'songs'

/** Runs in the version-change transaction, for each version the database is behind. */
function upgrade(db: IDBDatabase, from: number) {
  if (from < 1) {
    const sessions = db.createObjectStore('sessions', { keyPath: 'id' })
    sessions.createIndex('fingerprint', 'file.fingerprint')
    db.createObjectStore('bodies', { keyPath: 'id' })
    db.createObjectStore('analyses', { keyPath: 'id' })
  }
}

let db: IDBDatabase | null = null
let opening: Promise<IDBDatabase> | null = null
/** The analysis known to be stored for each song, so that a save writes it only when it changed. */
const storedAnalyses = new Map<string, SessionAnalysis>()

/** The connection is gone, and the data perhaps with it (cleared storage). */
function disconnect() {
  db?.close()
  db = null
  opening = null
  storedAnalyses.clear()
}

function database(): Promise<IDBDatabase> {
  if (db) return Promise.resolve(db)
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION)
    request.onupgradeneeded = (event) => upgrade(request.result, event.oldVersion)
    request.onsuccess = () => {
      db = request.result
      db.onclose = disconnect
      db.onversionchange = disconnect // another tab runs a newer Pulse: let it upgrade
      resolve(db)
    }
    request.onerror = () =>
      reject(
        request.error?.name === 'VersionError'
          ? new Error('your songs were saved by a newer version of Pulse; reload the page')
          : request.error,
      )
  }).catch((error: unknown) => {
    opening = null
    throw error
  })
  return opening
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/**
 * After a failure on `open`: the next try gets a new connection, since Safari can lose one without
 * saying so. A full disk isn't a lost connection.
 */
function suspect(open: IDBDatabase, error: unknown) {
  const full = error instanceof DOMException && error.name === 'QuotaExceededError'
  if (!full && open === db) disconnect()
}

/** Runs `action` on the database, and once more on a new connection if that fails. */
async function use<T>(action: (open: IDBDatabase) => Promise<T>): Promise<T> {
  const open = await database()
  try {
    return await action(open)
  } catch (error) {
    suspect(open, error)
    return action(await database())
  }
}

type StoreName = 'sessions' | 'bodies' | 'analyses'

/** Writes in one transaction: all or nothing. */
async function write(
  names: StoreName[],
  action: (store: (name: StoreName) => IDBObjectStore) => void,
): Promise<void> {
  // No await with the database open: a save while the page closes must be sent right away.
  const open = db ?? (await database())
  try {
    const transaction = open.transaction(names, 'readwrite')
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error ?? new Error('the save was aborted'))
    })
    action((name) => transaction.objectStore(name))
    transaction.commit()
    await done
  } catch (error) {
    suspect(open, error)
    throw error
  }
}

/**
 * Claims a song (by its file's fingerprint, so from before it has a session) for this tab: an
 * older copy in another tab can't overwrite newer edits, nor the same file start two sessions.
 * Returns the release function, or null if the song is open elsewhere.
 */
export async function holdSong(fingerprint: string): Promise<(() => void) | null> {
  await recovering // it holds songs for a moment
  return claim(fingerprint)
}

function claim(fingerprint: string): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(`pulse-song-${fingerprint}`, { ifAvailable: true }, (lock) => {
        if (!lock) return resolve(null)
        return new Promise<void>((release) => resolve(release))
      })
      .catch(reject)
  })
}

/**
 * Drafts: edits the page closed on before they were saved. Safari drops the database writes a
 * closing page starts, but localStorage is written before the page goes. A draft is never older
 * than its song's records: it is taken back as soon as they are saved.
 */
interface Draft {
  summary: SessionSummary
  body: SessionBody
}

const DRAFT = 'pulse-draft-'

export function keepDraft(draft: Draft): void {
  try {
    localStorage.setItem(DRAFT + draft.summary.id, JSON.stringify(draft))
  } catch {
    // Full or not allowed: the save that starts now is all there is.
  }
}

export function dropDraft(id: string): void {
  try {
    localStorage.removeItem(DRAFT + id)
  } catch {
    // Not allowed: then there is none.
  }
}

function readDraft(id: string): Draft | null {
  try {
    return JSON.parse(localStorage.getItem(DRAFT + id) ?? 'null') as Draft | null
  } catch {
    return null
  }
}

/** What can change without the song being open stays as stored. */
const withDraft = (stored: SessionSummary | undefined, { summary }: Draft): SessionSummary =>
  stored ? { ...summary, title: stored.title, audio: stored.audio || summary.audio } : summary

let recovering: Promise<void> | null = null

/** Saves the drafts of songs that aren't open. One that can't be saved now stays a draft. */
async function saveDrafts(): Promise<void> {
  let ids: string[]
  try {
    ids = Object.keys(localStorage).flatMap((key) =>
      key.startsWith(DRAFT) ? key.slice(DRAFT.length) : [],
    )
  } catch {
    return
  }
  for (const id of ids) {
    const fingerprint = readDraft(id)?.summary.file.fingerprint
    const release = fingerprint ? await claim(fingerprint).catch(() => null) : null
    if (!release) continue
    try {
      const draft = readDraft(id) // again: another tab may have saved it meanwhile
      if (!draft) continue
      const stored = await use((open) =>
        result<SessionSummary | undefined>(
          open.transaction('sessions').objectStore('sessions').get(id),
        ),
      )
      await saveSession(withDraft(stored, draft), draft.body, null)
      dropDraft(id)
    } catch {
      // Still a draft: opening the song uses it.
    } finally {
      release()
    }
  }
}

/** All songs, the last opened first. */
export async function listSessions(): Promise<SessionSummary[]> {
  recovering ??= saveDrafts().finally(() => (recovering = null))
  await recovering
  const all = (await use((open) =>
    result(open.transaction('sessions').objectStore('sessions').getAll()),
  )) as SessionSummary[]
  return all.sort((a, b) => b.openedAt - a.openedAt)
}

/** The song's session, the last opened one should there be several. */
export async function findSession(fingerprint: string): Promise<SessionSummary | null> {
  const found = (await use((open) =>
    result(
      open.transaction('sessions').objectStore('sessions').index('fingerprint').getAll(fingerprint),
    ),
  )) as SessionSummary[]
  return found.sort((a, b) => b.openedAt - a.openedAt)[0] ?? null
}

/** Null if the song is gone. The analysis can be missing: the beat map is what counts. */
export async function loadSession(id: string): Promise<{
  summary: SessionSummary
  body: SessionBody
  analysis: SessionAnalysis | null
} | null> {
  const [summary, body, analysis] = (await use((open) => {
    const transaction = open.transaction(['sessions', 'bodies', 'analyses'])
    return Promise.all([
      result(transaction.objectStore('sessions').get(id)),
      result(transaction.objectStore('bodies').get(id)),
      result(transaction.objectStore('analyses').get(id)),
    ])
  })) as [SessionSummary?, SessionBody?, SessionAnalysis?]
  if (!summary || !body) return null
  if (analysis) storedAnalyses.set(id, analysis)
  const draft = readDraft(id)
  return {
    summary: draft ? withDraft(summary, draft) : summary,
    body: draft?.body ?? body,
    analysis: analysis ?? null,
  }
}

/** Saves a song, new or not; `analysis` is written only if it isn't the one stored. */
export async function saveSession(
  summary: SessionSummary,
  body: SessionBody,
  analysis: SessionAnalysis | null,
): Promise<void> {
  const { id } = summary
  // If the connection was lost, opening it again forgets which analyses are stored.
  if (!db) await database()
  const fresh = analysis && storedAnalyses.get(id) !== analysis
  await write(fresh ? ['sessions', 'bodies', 'analyses'] : ['sessions', 'bodies'], (store) => {
    store('sessions').put(summary)
    store('bodies').put(body)
    if (fresh) store('analyses').put(analysis)
  })
  if (fresh) storedAnalyses.set(id, analysis)
}

/** Changes a song's title only; false if the song is gone. */
export async function renameSession(id: string, title: string): Promise<boolean> {
  return updateSummary(id, { title })
}

async function updateSummary(id: string, change: Partial<SessionSummary>): Promise<boolean> {
  return use(async (open) => {
    const store = open.transaction('sessions', 'readwrite').objectStore('sessions')
    const summary = (await result(store.get(id))) as SessionSummary | undefined
    if (!summary) return false
    await result(store.put({ ...summary, ...change }))
    return true
  })
}

/** Deletes a song's records, then its audio copy. */
export async function deleteSession(id: string): Promise<void> {
  dropDraft(id)
  await write(['sessions', 'bodies', 'analyses'], (store) => {
    store('sessions').delete(id)
    store('bodies').delete(id)
    store('analyses').delete(id)
  })
  storedAnalyses.delete(id)
  await removeAudio(id)
}

async function audioFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(AUDIO_FOLDER, { create: true })
}

async function removeAudio(id: string): Promise<void> {
  try {
    await (await audioFolder()).removeEntry(id)
  } catch {
    // It wasn't there, or this browser has no OPFS.
  }
}

/** Why a song's audio couldn't be kept; the message is for the user. */
export class AudioStoreError extends Error {
  override name = 'AudioStoreError'
}

/** Copies on their way, by session. */
const copying = new Map<string, Promise<void>>()

/** Keeps a copy of a song's file, and notes it in the session unless that was deleted meanwhile. */
export function storeAudio(id: string, file: File): Promise<void> {
  const running = copying.get(id)
  if (running) return running
  const copy = copyAudio(id, file).finally(() => copying.delete(id))
  copying.set(id, copy)
  return copy
}

async function copyAudio(id: string, file: File): Promise<void> {
  const storage = await storageUse()
  if (storage && storage.quota - storage.usage < file.size * 1.05)
    throw new AudioStoreError('not enough storage')
  const worker = new Worker(new URL('../../workers/audio-store.worker.ts', import.meta.url), {
    type: 'module',
    name: 'pulse-audio-store',
  })
  try {
    const reply = await new Promise<StoreAudioResponse>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<StoreAudioResponse>) => resolve(event.data)
      worker.onerror = (event) => reject(new Error(event.message || 'the copy failed'))
      worker.postMessage({ folder: AUDIO_FOLDER, name: id, file } satisfies StoreAudioRequest)
    })
    if (!reply.ok) throw new AudioStoreError(reply.full ? 'not enough storage' : reply.message)
  } finally {
    worker.terminate()
  }
  if (!(await updateSummary(id, { audio: true }))) await removeAudio(id)
}

/** The song's file as it was opened, or null if there is no (complete) copy. */
export async function readAudio({ id, file }: SessionSummary): Promise<File | null> {
  await copying.get(id)?.catch(() => undefined)
  try {
    const stored = await (await (await audioFolder()).getFileHandle(id)).getFile()
    if (stored.size !== file.size) return null
    return new File([stored], file.name, { type: file.type })
  } catch {
    return null
  }
}

const EDGE = 256 * 1024
const SAMPLES = 32
const SAMPLE = 16 * 1024

/**
 * What identifies a file as a song Pulse knows: its size and a hash of its first and last 256 KB
 * and of 32 pieces in between. So a renamed file is recognized, a large one isn't read twice, and
 * two exports of one length that start and end in silence are told apart.
 */
export async function describeFile(file: File): Promise<SongFile> {
  const tail = Math.max(EDGE, file.size - EDGE)
  const pieces = [file.slice(0, EDGE), file.slice(tail)]
  for (let i = 0; i < SAMPLES; i++) {
    const at = EDGE + Math.floor(((tail - EDGE) * i) / SAMPLES)
    pieces.push(file.slice(at, Math.min(tail, at + SAMPLE)))
  }
  const bytes = await new Blob(pieces).arrayBuffer()
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return { name: file.name, type: file.type, size: file.size, fingerprint: `${file.size}-${hex}` }
}

/** The size of all audio copies, a half written one included. */
async function audioBytes(): Promise<number> {
  let bytes = 0
  try {
    for await (const entry of (await audioFolder()).values())
      if (entry.kind === 'file') bytes += (await (entry as FileSystemFileHandle).getFile()).size
  } catch {
    // No OPFS, or a file went away meanwhile.
  }
  return bytes
}

/** FR-S3: what Pulse uses (the app's own files included) and may use; null if unknown. */
export async function storageUse(): Promise<StorageUse | null> {
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined)
  if (!estimate?.quota) return null
  const [persisted, audio, free] = await Promise.all([
    navigator.storage.persisted?.().catch(() => false),
    audioBytes(),
    deviceFree(),
  ])
  return { ...storageTotals(estimate, audio, free), persisted: persisted ?? false }
}

/** Asks the browser not to clear Pulse's storage when the device runs low. */
export async function keepStorage(): Promise<void> {
  await navigator.storage?.persist?.().catch(() => false)
}
