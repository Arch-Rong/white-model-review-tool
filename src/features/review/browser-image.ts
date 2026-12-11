export type RgbaImage = {
  width: number
  height: number
  data: Uint8ClampedArray
}

export type GrayImage = {
  width: number
  height: number
  data: Uint8ClampedArray
}

function toImageData(data: Uint8ClampedArray, width: number, height: number) {
  const copy = new Uint8ClampedArray(data.length)
  copy.set(data)
  return new ImageData(copy, width, height)
}

export function fromImageData(image: ImageData): RgbaImage {
  return {
    width: image.width,
    height: image.height,
    data: new Uint8ClampedArray(image.data),
  }
}

export function cropRgba(
  source: RgbaImage,
  x: number,
  y: number,
  width: number,
  height: number,
): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let row = 0; row < height; row += 1) {
    const src = ((y + row) * source.width + x) * 4
    data.set(source.data.subarray(src, src + width * 4), row * width * 4)
  }
  return { width, height, data }
}

export function resizeRgba(source: RgbaImage, width: number, height: number): RgbaImage {
  const sourceCanvas = document.createElement('canvas')
  sourceCanvas.width = source.width
  sourceCanvas.height = source.height
  const sourceCtx = sourceCanvas.getContext('2d')
  if (!sourceCtx) throw new Error('无法创建画布')
  sourceCtx.putImageData(toImageData(source.data, source.width, source.height), 0, 0)

  const target = document.createElement('canvas')
  target.width = width
  target.height = height
  const ctx = target.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('无法缩放画面')
  ctx.drawImage(sourceCanvas, 0, 0, width, height)
  return fromImageData(ctx.getImageData(0, 0, width, height))
}

export function rgbaToGray(rgba: RgbaImage): GrayImage {
  const data = new Uint8ClampedArray(rgba.width * rgba.height)
  const src = rgba.data
  for (let i = 0, p = 0; i < src.length; i += 4, p += 1) {
    data[p] = (src[i]! * 0.299 + src[i + 1]! * 0.587 + src[i + 2]! * 0.114) | 0
  }
  return { width: rgba.width, height: rgba.height, data }
}

/** 可分离 3×3 盒式模糊，比嵌套 9 点循环快很多 */
export function blurGray(gray: GrayImage): GrayImage {
  const { width, height, data } = gray
  const temp = new Uint8ClampedArray(width * height)
  const out = new Uint8ClampedArray(width * height)

  for (let y = 0; y < height; y += 1) {
    const row = y * width
    for (let x = 0; x < width; x += 1) {
      const left = x > 0 ? x - 1 : x
      const right = x < width - 1 ? x + 1 : x
      temp[row + x] = ((data[row + left]! + data[row + x]! + data[row + right]!) / 3) | 0
    }
  }

  for (let y = 0; y < height; y += 1) {
    const up = (y > 0 ? y - 1 : y) * width
    const mid = y * width
    const down = (y < height - 1 ? y + 1 : y) * width
    for (let x = 0; x < width; x += 1) {
      out[mid + x] = ((temp[up + x]! + temp[mid + x]! + temp[down + x]!) / 3) | 0
    }
  }

  return { width, height, data: out }
}

export function thresholdGray(gray: GrayImage, threshold: number): GrayImage {
  const data = new Uint8ClampedArray(gray.data.length)
  for (let i = 0; i < data.length; i += 1) {
    data[i] = gray.data[i]! >= threshold ? 255 : 0
  }
  return { width: gray.width, height: gray.height, data }
}

export function rgbaToJpegUrl(rgba: RgbaImage, quality = 0.85) {
  const canvas = document.createElement('canvas')
  canvas.width = rgba.width
  canvas.height = rgba.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法导出图片')
  ctx.putImageData(toImageData(rgba.data, rgba.width, rgba.height), 0, 0)
  return canvas.toDataURL('image/jpeg', quality)
}
