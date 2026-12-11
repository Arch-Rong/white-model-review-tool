import { GRID_SIZE } from './browser-config'
import type { GrayImage } from './browser-image'

export type AlertCell = {
  row: number
  col: number
  rect: [number, number, number, number]
  validPixels: number
  differentPixels: number
  errorRate: number
}

export type GridResult = {
  scoredCells: number
  alertCount: number
  alertCells: AlertCell[]
}

/** 灰度图上直接按阈值比较，避免再分配二值掩码 */
export function compareGrayGrids(
  source: GrayImage,
  model: GrayImage,
  threshold: number,
  cellErrorPercent: number,
  collectCells: boolean,
): GridResult {
  const { width, height } = source
  const cols = Math.ceil(width / GRID_SIZE)
  const rows = Math.ceil(height / GRID_SIZE)
  let scoredCells = 0
  let alertCount = 0
  const alertCells: AlertCell[] = []
  const src = source.data
  const mdl = model.data

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const x = col * GRID_SIZE
      const y = row * GRID_SIZE
      const w = Math.min(width - x, GRID_SIZE)
      const h = Math.min(height - y, GRID_SIZE)
      const validPixels = w * h
      let differentPixels = 0
      let foreground = 0
      for (let yy = 0; yy < h; yy += 1) {
        const base = (y + yy) * width + x
        for (let xx = 0; xx < w; xx += 1) {
          const a = src[base + xx]! >= threshold ? 255 : 0
          const b = mdl[base + xx]! >= threshold ? 255 : 0
          differentPixels += a !== b ? 1 : 0
          foreground |= a | b
        }
      }
      if (!foreground) continue
      scoredCells += 1
      if (differentPixels * 100 < validPixels * cellErrorPercent) continue
      alertCount += 1
      if (collectCells) {
        alertCells.push({
          row,
          col,
          rect: [x, y, w, h],
          validPixels,
          differentPixels,
          errorRate: differentPixels / validPixels,
        })
      }
    }
  }

  return { scoredCells, alertCount, alertCells }
}

export function compareBinaryGrids(
  source: GrayImage,
  model: GrayImage,
  cellErrorPercent: number,
  collectCells: boolean,
): GridResult {
  return compareGrayGrids(source, model, 1, cellErrorPercent, collectCells)
}
