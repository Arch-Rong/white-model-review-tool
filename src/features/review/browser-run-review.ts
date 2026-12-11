import {
  ANALYSIS_HEIGHT,
  ANALYSIS_WIDTH,
  type BrowserReviewConfig,
  normalizeThresholds,
} from './browser-config'
import { renderStackedGrid } from './browser-annotate'
import {
  closeLocalMedia,
  estimateFrameCount,
  sampleByPlayback,
  type LocalMedia,
} from './browser-extract'
import { compareGrayGrids } from './browser-grid'
import { blurGray, rgbaToGray } from './browser-image'
import type { ReviewFrame, ReviewProgress, ReviewReport } from './types'

export type BrowserReviewInput = {
  source: LocalMedia
  model: LocalMedia | null
  config: BrowserReviewConfig
  fps?: number
  onProgress?: (progress: ReviewProgress) => void
}

function yieldToUi() {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0)
  })
}

function frameRef(frameNumber: number, fps: number) {
  return {
    frameNumber,
    ptsUs: Math.round((frameNumber / fps) * 1_000_000),
  }
}

export async function runBrowserReview({
  source,
  model,
  config,
  fps = 24,
  onProgress,
}: BrowserReviewInput): Promise<ReviewReport> {
  const thresholds = normalizeThresholds(config.thresholds)
  if (!thresholds.includes(config.primaryThreshold)) {
    throw new Error('主阈值必须在二值阈值列表中。')
  }

  const stacked = config.inputMode === 'stacked'
  if (!stacked && !model) throw new Error('双文件模式需要白模视频。')

  const sourceFrames = estimateFrameCount(source.duration, fps)
  const modelFrames = stacked ? sourceFrames : estimateFrameCount(model!.duration, fps)
  const maxFrames = stacked ? sourceFrames : Math.min(sourceFrames, modelFrames)
  const frameEnd = config.frameEnd ?? maxFrames - 1
  if (config.frameStart > frameEnd) throw new Error('起始帧超出可分析范围。')

  const frames: ReviewFrame[] = []
  const byThreshold = thresholds.map((threshold) => ({
    threshold,
    reviewFrames: 0,
    scoredFrames: 0,
  }))
  const summary = {
    paired: 0,
    analyzed: 0,
    review: 0,
    clear: 0,
    noValidArea: 0,
    deferred: 0,
    unmatchedSource: Math.max(0, sourceFrames - maxFrames),
    unmatchedModel: Math.max(0, modelFrames - maxFrames),
  }

  const estimated =
    Math.floor((frameEnd - config.frameStart) / config.frameStride) + 1
  let sinceYield = 0

  await sampleByPlayback({
    source,
    model,
    config,
    fps,
    frameStart: config.frameStart,
    frameEnd,
    onProgress: (frameNumber, analyzed) => {
      onProgress?.({
        frameNumber,
        analyzed,
        estimatedFrames: estimated,
      })
    },
    onFrame: async ({ frameNumber, source: sourceRgba, model: modelRgba }) => {
      summary.paired += 1
      sinceYield += 1
      if (sinceYield >= 8) {
        sinceYield = 0
        await yieldToUi()
      }

      const sourceGray = blurGray(rgbaToGray(sourceRgba))
      const modelGray = blurGray(rgbaToGray(modelRgba))

      let primaryScored = 0
      let primaryAlerts = 0
      let primaryCells: ReturnType<typeof compareGrayGrids>['alertCells'] = []

      for (const entry of byThreshold) {
        const isPrimary = entry.threshold === config.primaryThreshold
        const result = compareGrayGrids(
          sourceGray,
          modelGray,
          entry.threshold,
          config.cellErrorPercent,
          isPrimary,
        )
        entry.reviewFrames += result.alertCount > 0 ? 1 : 0
        entry.scoredFrames += result.scoredCells > 0 ? 1 : 0
        if (isPrimary) {
          primaryScored = result.scoredCells
          primaryAlerts = result.alertCount
          primaryCells = result.alertCells
        }
      }

      const status =
        primaryAlerts > 0 ? 'REVIEW' : primaryScored > 0 ? 'CLEAR' : 'NO_VALID_AREA'
      const gridImage =
        primaryAlerts > 0
          ? renderStackedGrid(
              sourceRgba,
              modelRgba,
              primaryCells,
              frameNumber,
              config.primaryThreshold,
            )
          : null

      summary.analyzed += 1
      if (status === 'REVIEW') summary.review += 1
      else if (status === 'CLEAR') summary.clear += 1
      else summary.noValidArea += 1

      frames.push({
        frameNumber,
        source: frameRef(frameNumber, fps),
        model: frameRef(frameNumber, fps),
        alignmentDeltaUs: 0,
        status,
        scoredCells: primaryScored,
        alertCount: primaryAlerts,
        gridImage,
      })
    },
  })

  frames.sort((a, b) => a.frameNumber - b.frameNumber)

  onProgress?.({
    frameNumber: frameEnd,
    analyzed: summary.analyzed,
    estimatedFrames: summary.analyzed,
  })

  return {
    jobId: `browser-${Date.now()}`,
    config: {
      analysisSize: [ANALYSIS_WIDTH, ANALYSIS_HEIGHT],
      primaryThreshold: config.primaryThreshold,
      cellErrorThreshold: config.cellErrorPercent / 100,
      modelOffsetUs: 0,
    },
    media: {
      source: { name: source.name, decodedFrames: sourceFrames },
      model: {
        name: stacked ? source.name : model!.name,
        decodedFrames: modelFrames,
      },
    },
    summary,
    byThreshold,
    frames,
  }
}

export { closeLocalMedia }
