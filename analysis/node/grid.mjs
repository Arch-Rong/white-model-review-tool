import { gridSize, height, width } from './config.mjs'

export function grid(excluded) {
  const cols = Math.ceil(width / gridSize)
  const rows = Math.ceil(height / gridSize)
  const cells = Array.from({ length: rows * cols }, (_, index) => {
    const row = Math.floor(index / cols)
    const col = index % cols
    const x = col * gridSize
    const y = row * gridSize
    return { row, col, rect: [x, y, Math.min(width - x, gridSize), Math.min(height - y, gridSize)] }
  })
  const exclusionMask = excluded.length ? new Uint8Array(width * height) : null
  for (const [x, y, w, h] of excluded) {
    for (let row = y; row < y + h; row++) exclusionMask.fill(1, row * width + x, row * width + x + w)
  }
  const areas = cells.map(({ rect: [x, y, w, h] }) => {
    if (!exclusionMask) return w * h
    let area = 0
    for (let row = y; row < y + h; row++) {
      for (let pos = row * width + x; pos < row * width + x + w; pos++) area += 1 - exclusionMask[pos]
    }
    return area
  })

  return (source, model, difference, percent, collectCells) => {
    let scoredCells = 0
    let alertCount = 0
    const alertCells = []
    cells.forEach((cell, index) => {
      const validPixels = areas[index]
      if (!validPixels) return
      const [x, y, w, h] = cell.rect
      let differentPixels = 0
      let foreground = 0
      for (let row = y; row < y + h; row++) {
        for (let pos = row * width + x, end = pos + w; pos < end; pos++) {
          if (exclusionMask?.[pos]) continue
          differentPixels += difference[pos] !== 0
          foreground |= source[pos] | model[pos]
        }
      }
      if (!foreground) return
      scoredCells++
      if (differentPixels * 100 < validPixels * percent) return
      alertCount++
      if (collectCells) alertCells.push({ ...cell, validPixels, differentPixels, errorRate: differentPixels / validPixels })
    })
    return { scoredCells, alertCount, alertCells }
  }
}
