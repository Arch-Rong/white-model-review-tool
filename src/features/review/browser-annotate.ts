import { ANALYSIS_HEIGHT, ANALYSIS_WIDTH } from './browser-config'
import type { AlertCell } from './browser-grid'
import { type RgbaImage } from './browser-image'

let sharedCanvas: HTMLCanvasElement | null = null
let sharedCtx: CanvasRenderingContext2D | null = null

function getShared() {
  if (!sharedCanvas || !sharedCtx) {
    sharedCanvas = document.createElement('canvas')
    sharedCtx = sharedCanvas.getContext('2d')
    if (!sharedCtx) throw new Error('无法绘制格子图')
  }
  return { canvas: sharedCanvas, ctx: sharedCtx }
}

function putRgba(ctx: CanvasRenderingContext2D, rgba: RgbaImage, x: number, y: number) {
  // ImageData 需要独立 buffer；复制一次即可
  const copy = new Uint8ClampedArray(rgba.data)
  ctx.putImageData(new ImageData(copy, rgba.width, rgba.height), x, y)
}

export function renderStackedGrid(
  source: RgbaImage,
  model: RgbaImage,
  alerts: AlertCell[],
  frameNumber: number,
  threshold: number,
): string {
  const header = 42
  const { canvas, ctx } = getShared()
  canvas.width = ANALYSIS_WIDTH
  canvas.height = (ANALYSIS_HEIGHT + header) * 2

  ctx.fillStyle = '#171a1c'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  putRgba(ctx, source, 0, header)
  putRgba(ctx, model, 0, ANALYSIS_HEIGHT + 2 * header)

  ctx.fillStyle = '#fff'
  ctx.font = 'bold 20px sans-serif'
  const frame = String(frameNumber).padStart(6, '0')
  ctx.fillText(
    `F${frame}    SOURCE    Threshold ${threshold}    Alerts ${alerts.length}`,
    16,
    28,
  )
  ctx.fillText(
    `F${frame}    MODEL    Threshold ${threshold}    Alerts ${alerts.length}`,
    16,
    ANALYSIS_HEIGHT + header + 28,
  )

  ctx.strokeStyle = '#ff5037'
  ctx.lineWidth = 2
  for (const cell of alerts) {
    const [x, y, w, h] = cell.rect
    ctx.strokeRect(x + 1, header + y + 1, Math.max(0, w - 2), Math.max(0, h - 2))
    ctx.strokeRect(
      x + 1,
      ANALYSIS_HEIGHT + 2 * header + y + 1,
      Math.max(0, w - 2),
      Math.max(0, h - 2),
    )
  }

  return canvas.toDataURL('image/jpeg', 0.72)
}
