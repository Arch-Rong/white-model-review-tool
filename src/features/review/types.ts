export type InputMode = 'stacked' | 'dual'
export type Side = 'source' | 'model'
export type Sample = Side | 'stacked'

export interface Media {
  id: string
  name: string
  width: number
  height: number
  duration: number | null
  codec: string
  previewUrl: string
}

interface FrameReference {
  frameNumber: number
  ptsUs: number | null
}

export interface ReviewFrame {
  frameNumber: number
  source: FrameReference
  model: FrameReference
  alignmentDeltaUs: number | null
  status: 'REVIEW' | 'CLEAR' | 'NO_VALID_AREA'
  scoredCells: number
  alertCount: number
  /** 浏览器端为 data URL；无告警时为 null */
  gridImage: string | null
}

export interface ReviewReport {
  jobId: string
  config: {
    analysisSize: [number, number]
    primaryThreshold: number
    cellErrorThreshold: number
    modelOffsetUs: number
  }
  media: Record<Side, { name: string; decodedFrames: number }>
  summary: {
    paired: number
    analyzed: number
    review: number
    clear: number
    noValidArea: number
    deferred: number
    unmatchedSource: number
    unmatchedModel: number
  }
  byThreshold: { threshold: number; reviewFrames: number; scoredFrames: number }[]
  frames: ReviewFrame[]
}

export interface ReviewProgress {
  frameNumber?: number
  estimatedFrames?: number | null
  analyzed?: number
}

export interface ReviewJob {
  status: 'running' | 'complete' | 'failed'
  progress: ReviewProgress
  report: ReviewReport | null
  error: string | null
}
