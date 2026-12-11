import { parentPort } from 'node:worker_threads'
import { analyzeTrack, type TrackJob } from './analyze'

/** A bench worker thread: one Essentia instance, tracks one after another. */
parentPort!.on('message', async (job: TrackJob) => {
  try {
    parentPort!.postMessage({ ok: true, result: await analyzeTrack(job) })
  } catch (error) {
    parentPort!.postMessage({
      ok: false,
      id: job.id,
      error: error instanceof Error ? error.message : String(error),
    })
  }
})
