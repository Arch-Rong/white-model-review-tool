import { parentPort, workerData } from 'node:worker_threads'
import { runReview } from './pipeline.mjs'

try {
  const report = await runReview({
    ...workerData,
    progress: progress => parentPort.postMessage({ progress }),
  })
  const { frames, unmatched: _unmatched, deferred: _deferred, ...summary } = report
  const publicFrames = frames.map(({ alertCells, ...frame }) => ({ ...frame, alertCount: alertCells.length }))
  parentPort.postMessage({ report: { ...summary, frames: publicFrames } })
} catch (error) {
  parentPort.postMessage({ error: error.message })
}
