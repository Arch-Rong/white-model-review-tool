export const width = 1920
export const height = 804
export const gridSize = 40
export const defaults = {
  input_mode: 'stacked', thresholds: [40, 80, 120, 160, 200], primary_threshold: 120,
  cell_error_percent: 5, split_y: null, source_crop: null, model_crop: null,
  model_offset_us: 0, match_tolerance_us: null, frame_start: 1, frame_end: null,
  frame_stride: 1, excluded_rects: [], deferred_ranges: [],
}

export class InputError extends Error {}

const integers = (value, length) =>
  Array.isArray(value) && value.length === length && value.every(Number.isSafeInteger)

export function configuration(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('审核配置格式无效')
  const c = { ...defaults, ...input }
  if (!['stacked', 'dual'].includes(c.input_mode)) throw new InputError('请选择上下合成或双文件')
  if (!Array.isArray(c.thresholds) || c.thresholds.length < 1 || c.thresholds.length > 5 ||
      new Set(c.thresholds).size !== c.thresholds.length ||
      c.thresholds.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new InputError('请输入 1～5 个不同的 0～255 整数阈值')
  }
  if (!c.thresholds.includes(c.primary_threshold)) throw new InputError('主阈值必须在二值阈值列表中')
  if (!Number.isFinite(c.cell_error_percent) || c.cell_error_percent <= 0 || c.cell_error_percent > 100) {
    throw new InputError('格内告警比例须大于 0% 且不超过 100%')
  }
  if (![c.frame_start, c.frame_stride].every(n => Number.isSafeInteger(n) && n > 0) ||
      (c.frame_end !== null && (!Number.isSafeInteger(c.frame_end) || c.frame_end < c.frame_start))) {
    throw new InputError('请检查起始帧、结束帧和步长')
  }
  if (!Number.isSafeInteger(c.model_offset_us) ||
      (c.match_tolerance_us !== null && (!Number.isSafeInteger(c.match_tolerance_us) || c.match_tolerance_us < 0))) {
    throw new InputError('请检查时间偏移和配对容差')
  }
  if (!Array.isArray(c.deferred_ranges) || c.deferred_ranges.some(span => !integers(span, 2) || span[0] < 1 || span[0] > span[1])) {
    throw new InputError('待对齐区间须使用有效的起止帧号')
  }
  if (!Array.isArray(c.excluded_rects)) throw new InputError('排除区域格式为 x,y,宽,高')
  for (const rect of c.excluded_rects) validateRect(rect, width, height, '排除区域')
  return c
}

function validateRect(rect, availableWidth, availableHeight, label) {
  if (!integers(rect, 4)) throw new InputError(`${label}格式为 x,y,宽,高`)
  const [x, y, w, h] = rect
  if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > availableWidth || y + h > availableHeight) {
    throw new InputError(`${label}须在对应画面内`)
  }
}

function crop(bounds, rect, label) {
  const [offsetX, offsetY, boundWidth, boundHeight] = bounds
  const area = rect ?? [0, 0, boundWidth, boundHeight]
  validateRect(area, boundWidth, boundHeight, label)
  const [x, y, w, h] = area
  if (Math.abs(w * height - h * width) > width) {
    throw new InputError(`${label}比例与 1920×804 不符，请在预览中确认分割线或裁切范围`)
  }
  return [x + offsetX, y + offsetY, w, h]
}

export function rectangles(source, model, config) {
  const stacked = config.input_mode === 'stacked'
  const split = stacked ? config.split_y ?? Math.floor(source.height / 2) : null
  if (stacked && (!Number.isInteger(split) || split <= 0 || split >= source.height)) {
    throw new InputError('分割线须位于合成画面内')
  }
  return {
    split,
    source: crop([0, 0, source.width, split ?? source.height], config.source_crop, '原片裁切区域'),
    model: crop([0, split ?? 0, model.width, model.height - (split ?? 0)], config.model_crop, '白模裁切区域'),
  }
}
