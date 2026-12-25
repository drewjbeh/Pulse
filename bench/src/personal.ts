import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainThread, parentPort, Worker } from 'node:worker_threads'
import { retrackAtTempo } from '../../src/core/analysis/post/hint'
import type { BeatMap } from '../../src/core/beatmap/types'
import { playedBeats, type PlayedBeat } from '../../src/core/click/events'
import type { BeatsExport } from '../../src/core/export/beats-json'
import { analyzeAudio, type BenchMethod } from './analyze'
import { globalFixes, netFixes, type NetFixes } from './fixes'

/**
 * Gate B, step 1 (SPEC §9.2, plan M3): the personal set's exports ("… – beats.json", corrected in
 * the editor) against what Pulse found, and against each single global fix of it.
 *   node bench/dist/personal.js [--dir bench/personal] [--rerun] [--jobs N]
 * What Pulse found comes from the export. Exports from before 2026-12-24 lack it: those songs are
 * analyzed again from their audio, which must lie next to the export under its original name
 * (decoded with ffmpeg). --rerun does that for all songs, to score the current code.
 * Writes bench/results/personal/songs.json; score it with bench/score_personal.py.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const AUDIO = new Set('.mp3 .m4a .aac .wav .aif .aiff .aifc .flac .ogg .opus .webm'.split(' '))

interface Job {
  file: string
  data: BeatsExport
  audio: string | null
  rerun: boolean
}

export interface SongResult {
  title: string
  file: string
  /** Where "as found" comes from: the export, or the analysis run again here. */
  source: 'export' | 'rerun'
  edits: string[] | null
  net: NetFixes | null
  reference: { clicks: PlayedBeat[]; meter: number | null; mode: string; sections: number }
  found: {
    engine: string
    globalBpm: number
    bpmCandidates: number[]
    meter: number | null
    meterConfidence: number
    phaseConfidence: number
    mode: string
    follow: PlayedBeat[]
    fixed: PlayedBeat[]
  }
  /** The clicks as found, then after each single global fix. */
  variants: { fix: string; clicks: PlayedBeat[] }[]
}

const rounded = (beats: PlayedBeat[]) =>
  beats.map(({ t, barPos }) => ({ t: Math.round(t * 1e4) / 1e4, barPos }))
/** The song's file name without its extension: the title may have been changed in the app. */
const nameOf = ({ title, fileName }: BeatsExport) =>
  (fileName ? basename(fileName, extname(fileName)) : title).normalize('NFC')
const meterOf = (map: BeatMap) => map.sections[0]?.meter ?? null

function medianBpm(clicks: readonly PlayedBeat[]): number {
  const gaps = clicks
    .slice(1)
    .map((c, i) => c.t - clicks[i]!.t)
    .sort((a, b) => a - b)
  return gaps.length ? 60 / gaps[gaps.length >> 1]! : 0
}

async function analyzeAgain(job: Job, audio: string) {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-personal-'))
  try {
    const wav = join(dir, 'song.wav')
    execFileSync('ffmpeg', ['-v', 'error', '-i', audio, '-map', '0:a:0', '-c:a', 'pcm_s16le', wav])
    const engine = job.data.analysis?.beatMap.engine ?? job.data.beatMap.engine
    const method = (
      engine.startsWith('beatthis') ? engine : engine.replace('essentia-', '')
    ) as BenchMethod
    // The size tells apart two versions of a song in the cache of the model's output.
    const id = `${job.data.title.replace(/[^\p{L}\p{N}]+/gu, '_')}-${statSync(audio).size}`
    return await analyzeAudio({ id, dataset: 'personal', audio: wav, method })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function compare(job: Job): Promise<SongResult> {
  const { data, audio } = job
  const embedded = job.rerun ? undefined : data.analysis
  // With the audio at hand the model's activations are too, so chips and hints can re-track.
  const again = audio ? await analyzeAgain(job, audio) : null
  const found = embedded?.beatMap ?? again?.beatMap
  if (!found) throw new Error('no analysis in the export, and no audio file with its title')
  const raw = again?.raw
  const clicks = data.clicks
  const target = { map: data.beatMap, bpm: medianBpm(clicks) }
  const fixes = globalFixes(found, target, raw && ((map, bpm) => retrackAtTempo(raw, map, bpm)))
  const edits = data.edits ?? null
  return {
    title: data.title,
    file: job.file,
    source: embedded ? 'export' : 'rerun',
    edits,
    net:
      edits && embedded // edits of the exported analysis say nothing about one run again
        ? netFixes(
            edits,
            { mode: embedded.beatMap.mode, meter: meterOf(embedded.beatMap) },
            { mode: data.beatMap.mode, meter: meterOf(data.beatMap) },
          )
        : null,
    reference: {
      clicks,
      meter: meterOf(data.beatMap)?.num ?? null,
      mode: data.beatMap.mode,
      sections: data.beatMap.sections.length,
    },
    found: {
      engine: found.engine,
      globalBpm: found.globalBpm,
      bpmCandidates: found.bpmCandidates.map((c) => c.bpm),
      meter: meterOf(found)?.num ?? null,
      meterConfidence: found.meterConfidence,
      phaseConfidence: found.phaseConfidence,
      mode: found.mode,
      follow: rounded(playedBeats(found, 'follow')),
      fixed: rounded(playedBeats(found, 'fixed')),
    },
    variants: [
      { fix: 'as found', clicks: rounded(playedBeats(found)) },
      ...fixes.map(({ label, map }) => ({ fix: label, clicks: rounded(playedBeats(map)) })),
    ],
  }
}

type Reply = { ok: true; result: SongResult } | { ok: false; error: string }

async function main() {
  const args = process.argv.slice(2)
  const option = (name: string) => {
    const at = args.indexOf(`--${name}`)
    return at === -1 ? undefined : args[at + 1]
  }
  const dir = option('dir') ?? join(root, 'bench/personal')
  const files = readdirSync(dir)
  // Names compare in one Unicode form: macOS may store "é" as two code points.
  const audio = files
    .filter((f) => AUDIO.has(extname(f).toLowerCase()))
    .map((f) => ({ name: basename(f, extname(f)).normalize('NFC'), path: join(dir, f) }))
  // A fingerprint starts with the file's size: two songs may share a name.
  const audioOf = (data: BeatsExport) =>
    audio.find(
      ({ name, path }) =>
        name === nameOf(data) &&
        (!data.fingerprint || data.fingerprint.startsWith(`${statSync(path).size}-`)),
    )?.path ?? null
  // A song exported twice: the latest export counts. The same song is the one with the same
  // fingerprint, whatever its file is called now; older exports have only the name.
  const latest: { file: string; data: BeatsExport }[] = []
  const isSame = (a: BeatsExport, b: BeatsExport) =>
    a.fingerprint && b.fingerprint ? a.fingerprint === b.fingerprint : nameOf(a) === nameOf(b)
  const skipped: string[] = []
  for (const file of files.filter((f) => f.toLowerCase().endsWith('.json')).sort()) {
    let data: BeatsExport
    try {
      data = JSON.parse(readFileSync(join(dir, file), 'utf8')) as BeatsExport
    } catch {
      skipped.push(`${file}: not JSON`)
      continue
    }
    if (data?.pulse !== 1 || !data.beatMap || !data.clicks?.length) {
      skipped.push(`${file}: not a Pulse beats export`)
      continue
    }
    const at = latest.findIndex((other) => isSame(other.data, data))
    if (at === -1) {
      latest.push({ file, data })
      continue
    }
    const newer = latest[at]!.data.exportedAt < data.exportedAt
    skipped.push(`${newer ? latest[at]!.file : file}: older export of the same song`)
    if (newer) latest[at] = { file, data }
  }
  const jobs: Job[] = latest.map(({ file, data }) => ({
    file,
    data,
    audio: audioOf(data),
    rerun: args.includes('--rerun'),
  }))
  const results: SongResult[] = []
  const failures: { file: string; error: string }[] = []
  const workers = Math.min(
    jobs.length,
    Number(option('jobs') ?? Math.max(1, availableParallelism() - 2)),
  )
  const started = performance.now()
  let next = 0
  await Promise.all(
    Array.from({ length: workers }, async () => {
      const worker = new Worker(fileURLToPath(import.meta.url))
      try {
        while (next < jobs.length) {
          const job = jobs[next++]!
          const reply = await new Promise<Reply>((resolve, reject) => {
            worker.once('message', resolve)
            worker.once('error', reject)
            worker.postMessage(job)
          })
          if (reply.ok) results.push(reply.result)
          else failures.push({ file: job.file, error: reply.error })
        }
      } finally {
        await worker.terminate()
      }
    }),
  )
  for (const { file, error } of failures) console.error(`  failed: ${file}: ${error}`)
  results.sort((a, b) => a.title.localeCompare(b.title))
  const out = join(root, 'bench/results/personal/songs.json')
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), results, failures, skipped }))
  console.log(
    `${results.length} songs compared, ${failures.length} failed, ${skipped.length} files skipped (${((performance.now() - started) / 1000).toFixed(0)} s) → ${out}`,
  )
}

if (isMainThread) await main()
else
  parentPort!.on('message', (job: Job) => {
    compare(job).then(
      (result) => parentPort!.postMessage({ ok: true, result } satisfies Reply),
      (error: unknown) =>
        parentPort!.postMessage({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        } satisfies Reply),
    )
  })
