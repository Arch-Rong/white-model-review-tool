import { mkdir, writeFile, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import sharp from 'sharp'
import { configuration, gridSize, height, rectangles, width, InputError } from './config.mjs'
import { videoReader } from './media.mjs'
import { pairs } from './alignment.mjs'
import { createFeatures } from './features.mjs'
import { grid } from './grid.mjs'

const frameBytes = width * height
const frameName = number => String(number).padStart(6, '0')
const header = 42

async function saveGrid(directory, source, model, alerts, threshold) {
  const frame = frameName(source.ref.frameNumber)
  const fullHeight = (height + header) * 2
  const raw = { width, height, channels: 3 }
  const overlays = [source, model].map((entry, index) => {
    const top = index * (height + header)
    const boxes = alerts.map(({ rect: [x, y, w, h] }) =>
      `<rect x="${x + 1}" y="${y + 1}" width="${Math.max(0, w - 2)}" height="${Math.max(0, h - 2)}" />`).join('')
    const side = index ? 'MODEL' : 'SOURCE'
    return `<text x="16" y="${top + 28}">F${frame}    ${side} F${frameName(entry.ref.frameNumber)}    Threshold ${threshold}    Alerts ${alerts.length}</text>
      <g transform="translate(0 ${top + header})" fill="none" stroke="#ff5037" stroke-width="2">${boxes}</g>`
  })
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${fullHeight}">
    <g fill="white" font-family="sans-serif" font-size="20" font-weight="bold">${overlays.join('')}</g></svg>`)
  const relative = `grids/${frame}.png`
  await sharp({ create: { width, height: fullHeight, channels: 3, background: '#171a1c' } }).composite([
    { input: source.pixels, raw, top: header, left: 0 },
    { input: model.pixels, raw, top: height + 2 * header, left: 0 },
    { input: overlay },
  ]).png({ compressionLevel: 1 }).toFile(join(directory, relative))
  return relative
}

export async function runReview({ source, model, directory, config: input, progress = () => {} }) {
  const config = configuration(input)
  const rect = rectangles(source.info, model.info, config)
  const resolved = {
    inputMode: config.input_mode, analysisSize: [width, height], gridSize,
    cellErrorThreshold: config.cell_error_percent / 100, thresholds: config.thresholds,
    primaryThreshold: config.primary_threshold, frameStride: config.frame_stride,
    frameStart: config.frame_start, frameEnd: config.frame_end, splitY: rect.split,
    modelOffsetUs: config.model_offset_us, matchToleranceUs: null,
    deferredRanges: config.deferred_ranges, excludedRects: config.excluded_rects,
    preprocessing: { pixelFormat: 'rgb24', colorRange: 'full', grayBits: 8, gaussianKernel: [5, 5] },
  }
  const frames = []
  const unmatched = { source: [], model: [] }
  const deferred = []
  const summary = { paired: 0, analyzed: 0, review: 0, clear: 0, noValidArea: 0 }
  const byThreshold = config.thresholds.map(threshold => ({ threshold, reviewFrames: 0, scoredFrames: 0 }))
  const compareGrid = grid(config.excluded_rects)
  await mkdir(join(directory, 'grids'), { recursive: true })
  const stacked = config.input_mode === 'stacked'
  const sourceReader = videoReader(source, stacked ? [rect.source, rect.model] : [rect.source])
  const modelReader = stacked ? null : videoReader(model, [rect.model])
  let features

  try {
    for await (const [src, mdl, delta] of pairs(sourceReader, modelReader, config, unmatched, resolved)) {
      const { frameNumber } = src.ref
      summary.paired++
      if (summary.paired === 1 || summary.paired % 5 === 0) {
        progress({ frameNumber, analyzed: summary.analyzed, estimatedFrames: source.info.estimatedFrames })
      }
      if (frameNumber < config.frame_start || (config.frame_end !== null && frameNumber > config.frame_end) ||
          (frameNumber - config.frame_start) % config.frame_stride) continue
      const held = config.deferred_ranges.some(([start, end]) => frameNumber >= start && frameNumber <= end)
      if (held || src.ref.ptsUs === null) {
        deferred.push({ source: src.ref, model: mdl.ref, reason: held ? 'ALIGNMENT_REVIEW' : 'NO_PTS' })
        continue
      }

      features ??= await createFeatures(config.thresholds)
      const masks = await features.compare(src.pixels, mdl.pixels)
      let primary
      for (const [index, entry] of byThreshold.entries()) {
        const isPrimary = entry.threshold === config.primary_threshold
        const slice = mask => mask.subarray(index * frameBytes, (index + 1) * frameBytes)
        const result = compareGrid(slice(masks.source), slice(masks.model), slice(masks.difference),
          config.cell_error_percent, isPrimary)
        entry.reviewFrames += result.alertCount > 0
        entry.scoredFrames += result.scoredCells > 0
        if (isPrimary) primary = result
      }
      const { scoredCells, alertCells, alertCount } = primary
      const status = alertCount ? 'REVIEW' : scoredCells ? 'CLEAR' : 'NO_VALID_AREA'
      const gridImage = alertCount ? await saveGrid(directory, src, mdl, alertCells, config.primary_threshold) : null
      summary.analyzed++
      summary[{ REVIEW: 'review', CLEAR: 'clear', NO_VALID_AREA: 'noValidArea' }[status]]++
      frames.push({ frameNumber, source: src.ref, model: mdl.ref, alignmentDeltaUs: delta, status, scoredCells, alertCells, gridImage })
    }
  } finally {
    await Promise.all([sourceReader.close(), modelReader?.close(), features?.close()])
  }

  if (config.frame_start > sourceReader.count) throw new InputError(`起始帧超出原片的 ${sourceReader.count} 帧`)
  const streamInfo = (entry, reader, sourceRect) => ({
    ...entry.info, decodedFrames: reader.count, firstPtsUs: reader.firstPtsUs, sourceRect,
    scale: [width / sourceRect[2], height / sourceRect[3]],
  })
  Object.assign(summary, { deferred: deferred.length, unmatchedSource: unmatched.source.length, unmatchedModel: unmatched.model.length })
  const report = {
    schemaVersion: 1, jobId: basename(directory), config: resolved,
    media: {
      source: streamInfo(source, sourceReader, rect.source),
      model: streamInfo(model, modelReader ?? sourceReader, rect.model),
    },
    summary, byThreshold, deferred, unmatched, frames,
  }
  const temporary = join(directory, 'report.tmp')
  await writeFile(temporary, JSON.stringify(report))
  await rename(temporary, join(directory, 'report.json'))
  return report
}
