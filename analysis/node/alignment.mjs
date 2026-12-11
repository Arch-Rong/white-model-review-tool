import { height, width } from './config.mjs'

const partSize = height * width * 3

async function* timed(reader, unmatched) {
  let previous = -Infinity
  for (let frame; (frame = await reader.next());) {
    const { ptsUs } = frame.ref
    const reason = ptsUs === null ? 'NO_PTS' : ptsUs === previous ? 'DUPLICATE_PTS' : ptsUs < previous ? 'OUT_OF_ORDER_PTS' : null
    if (reason) unmatched.push({ ...frame.ref, reason })
    else {
      previous = ptsUs
      yield frame
    }
  }
}

async function sample(reader, keepHead) {
  const head = []
  if (keepHead) {
    for (let i = 0; i < 9; i++) {
      const { value, done } = await reader.next()
      if (done) break
      head.push(value)
    }
  }
  const intervals = head.slice(1).map((frame, i) => frame.ref.ptsUs - head[i].ref.ptsUs).sort((a, b) => a - b)
  const index = Math.floor(intervals.length / 2)
  const interval = intervals.length ? (intervals[index] + intervals[Math.floor((intervals.length - 1) / 2)]) / 2 : Infinity
  return {
    interval,
    async next() { return head.length ? head.shift() : (await reader.next()).value },
  }
}

export async function* pairs(sourceReader, modelReader, config, unmatched, resolved) {
  if (!modelReader) {
    for (let frame; (frame = await sourceReader.next());) {
      const { ref, pixels } = frame
      yield [
        { ref, pixels: pixels.subarray(0, partSize) },
        { ref, pixels: pixels.subarray(partSize) },
        ref.ptsUs === null ? null : 0,
      ]
    }
    return
  }

  const auto = config.match_tolerance_us === null
  const [source, model] = await Promise.all([
    sample(timed(sourceReader, unmatched.source), auto),
    sample(timed(modelReader, unmatched.model), auto),
  ])
  const interval = Math.min(source.interval, model.interval)
  const tolerance = config.match_tolerance_us ?? Math.floor(Number.isFinite(interval) ? interval / 2 : 20000)
  resolved.matchToleranceUs = tolerance
  let candidate = await model.next()
  let following = candidate ? await model.next() : undefined

  async function advance(reason) {
    if (reason) unmatched.model.push({ ...candidate.ref, reason })
    candidate = following
    following = candidate ? await model.next() : undefined
  }

  for (let frame; (frame = await source.next());) {
    const relativeTime = frame.ref.ptsUs - sourceReader.firstPtsUs
    const delta = other => other.ref.ptsUs - modelReader.firstPtsUs + config.model_offset_us - relativeTime
    while (candidate && delta(candidate) < -tolerance) await advance('OUTSIDE_TOLERANCE')
    while (following && Math.abs(delta(following)) < Math.abs(delta(candidate))) await advance('NO_SOURCE_MATCH')
    if (candidate && Math.abs(delta(candidate)) <= tolerance) {
      yield [frame, candidate, delta(candidate)]
      await advance()
    } else {
      unmatched.source.push({ ...frame.ref, reason: candidate ? 'OUTSIDE_TOLERANCE' : 'NO_MODEL_MATCH' })
    }
  }
  while (candidate) await advance('NO_SOURCE_MATCH')
}
