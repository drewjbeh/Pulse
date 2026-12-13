import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { BenchMethod, TrackJob, TrackResult } from './analyze'

/**
 * M2 benchmark runner (SPEC §9.2, plan M2): every annotated track of a dataset through the app's
 * pipeline (see analyze.ts) on a pool of worker threads, one Essentia each.
 *   node bench/dist/run.js <ballroom|gtzan> <multifeature|degara|beatthis-<checkpoint>> [--limit N] [--jobs N] [--no-retrack]
 * Writes bench/results/m2/<method>/<dataset>.json; score it with bench/score.py.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const data = join(root, 'bench/datasets/data')
const args = process.argv.slice(2)
const option = (name: string) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? undefined : args[at + 1]
}
const retrack = !args.includes('--no-retrack')
const flags = new Set(['--no-retrack'])
const [dataset = 'ballroom', method = 'multifeature'] = args.filter(
  (a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') && !flags.has(args[i - 1]!)),
)
const isMethod = (value: string): value is BenchMethod =>
  value === 'multifeature' || value === 'degara' || value.startsWith('beatthis-')
if (!isMethod(method)) throw new Error(`unknown method ${method}`)
const engine: BenchMethod = method // narrowed here; closures below would lose the narrowing
const limit = Number(option('limit') ?? Infinity)
const jobs = Number(option('jobs') ?? Math.max(1, availableParallelism() - 2))

/** Tracks with an annotation and audio: the annotation names map onto the audio files. */
function tracks(): TrackJob[] {
  const annotations = join(data, 'annotations', dataset, 'annotations', 'beats')
  const out: TrackJob[] = []
  for (const file of readdirSync(annotations).sort()) {
    const id = file.replace(/\.beats$/, '')
    if (dataset === 'ballroom') {
      // ballroom_<name>.beats → BallroomData/<genre>/<name>.wav
      const name = id.replace(/^ballroom_/, '')
      const genre = readdirSync(join(data, 'ballroom/BallroomData')).find((g) =>
        existsSync(join(data, 'ballroom/BallroomData', g, `${name}.wav`)),
      )
      if (genre)
        out.push({
          id,
          dataset,
          genre,
          audio: join(data, 'ballroom/BallroomData', genre, `${name}.wav`),
          method: engine,
          retrack,
        })
    } else if (dataset === 'gtzan') {
      // gtzan_<genre>_<00000>.beats → genres/<genre>/<genre>.<00000>.wav
      const [, genre, number] = /^gtzan_([a-z]+)_(\d+)$/.exec(id) ?? []
      if (!genre) continue
      out.push({
        id,
        dataset,
        genre,
        audio: join(data, 'gtzan/genres', genre, `${genre}.${number}.wav`),
        method: engine,
        retrack,
      })
    } else throw new Error(`unknown dataset ${dataset}`)
  }
  return out.slice(0, limit)
}

const list = tracks()
const outFile = join(
  root,
  'bench/results/m2',
  retrack ? method : `${method}-noretrack`,
  `${dataset}.json`,
)
mkdirSync(dirname(outFile), { recursive: true })
const results: TrackResult[] = []
const failures: { id: string; error: string }[] = []
const save = () =>
  writeFileSync(
    outFile,
    JSON.stringify({ dataset, method, date: new Date().toISOString(), results, failures }),
  )

console.log(`${dataset}: ${list.length} tracks, ${method}, ${jobs} workers`)
const started = performance.now()
let next = 0
let done = 0
await Promise.all(
  Array.from({ length: Math.min(jobs, list.length) }, async () => {
    const worker = new Worker(join(dirname(fileURLToPath(import.meta.url)), 'worker.js'))
    try {
      while (next < list.length) {
        const job = list[next++]!
        const reply = await new Promise<
          { ok: true; result: TrackResult } | { ok: false; id: string; error: string }
        >((resolve, reject) => {
          worker.once('message', resolve)
          worker.once('error', reject)
          worker.postMessage(job)
        })
        if (reply.ok) results.push(reply.result)
        else failures.push({ id: reply.id, error: reply.error })
        if (++done % 50 === 0 || done === list.length) {
          console.log(
            `  ${done}/${list.length} (${((performance.now() - started) / 1000).toFixed(0)} s)`,
          )
          save()
        }
      }
    } finally {
      await worker.terminate()
    }
  }),
)
save()
console.log(`done: ${results.length} analyzed, ${failures.length} failed → ${outFile}`)
