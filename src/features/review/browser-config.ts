export const ANALYSIS_WIDTH = 1920
export const ANALYSIS_HEIGHT = 804
export const GRID_SIZE = 40

export type InputMode = 'stacked' | 'dual'

export type BrowserReviewConfig = {
  inputMode: InputMode
  thresholds: number[]
  primaryThreshold: number
  cellErrorPercent: number
  splitY: number | null
  sourceCrop: [number, number, number, number] | null
  modelCrop: [number, number, number, number] | null
  frameStart: number
  frameEnd: number | null
  frameStride: number
}

export function normalizeThresholds(values: number[]) {
  const unique = [...new Set(values.map((v) => Math.round(v)).filter((v) => v >= 0 && v <= 255))]
  unique.sort((a, b) => a - b)
  if (unique.length < 1 || unique.length > 5) {
    throw new Error('请输入 1～5 个不同的 0～255 整数阈值。')
  }
  return unique
}
