import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { configuration } from './config.mjs'
import { probe } from './media.mjs'
import { runReview } from './pipeline.mjs'

const options = {
  help: { type: 'boolean' },
  ...Object.fromEntries([
    'mode', 'stacked', 'source', 'model', 'out', 'thresholds', 'threshold', 'cell-error-percent',
    'split-y', 'source-crop', 'model-crop', 'model-offset-us', 'match-tolerance-us',
    'frame-start', 'frame-end', 'frame-stride',
  ].map(name => [name, { type: 'string' }])),
  exclude: { type: 'string', multiple: true },
  defer: { type: 'string', multiple: true },
}

const list = input => input.split(',').map(value => /^\d+$/.test(value.trim()) ? Number(value) : NaN)
const optional = value => value === undefined ? null : /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : NaN

try {
  const { values: args } = parseArgs({ options })
  if (args.help) {
    console.log('pnpm review --mode stacked --stacked VIDEO')
    console.log('pnpm review --mode dual --source VIDEO --model VIDEO')
    console.log('选项：' + Object.keys(options).filter(name => name !== 'help').map(name => `--${name}`).join(' '))
    console.log('阈值、裁切、排除区域和待对齐区间内的数值以逗号分隔。')
  } else {
    const sourcePath = args.mode === 'stacked' ? args.stacked : args.source
    if (!['stacked', 'dual'].includes(args.mode) || !sourcePath || (args.mode === 'dual' && !args.model)) {
      throw new Error('请选择 --mode stacked --stacked VIDEO 或 --mode dual --source VIDEO --model VIDEO')
    }
    const config = configuration({
      input_mode: args.mode,
      ...(args.thresholds !== undefined && { thresholds: list(args.thresholds) }),
      primary_threshold: optional(args.threshold) ?? 120,
      cell_error_percent: optional(args['cell-error-percent']) ?? 5,
      split_y: optional(args['split-y']),
      source_crop: args['source-crop'] ? list(args['source-crop']) : null,
      model_crop: args['model-crop'] ? list(args['model-crop']) : null,
      model_offset_us: optional(args['model-offset-us']) ?? 0,
      match_tolerance_us: optional(args['match-tolerance-us']),
      frame_start: optional(args['frame-start']) ?? 1,
      frame_end: optional(args['frame-end']),
      frame_stride: optional(args['frame-stride']) ?? 1,
      excluded_rects: (args.exclude ?? []).map(list),
      deferred_ranges: (args.defer ?? []).map(list),
    })
    const source = await probe(resolve(sourcePath))
    const model = args.mode === 'stacked' ? source : await probe(resolve(args.model))
    const root = args.out ? resolve(args.out) : fileURLToPath(new URL('../../', import.meta.url))
    const directory = join(root, '.runtime', 'jobs', randomUUID().replaceAll('-', ''))
    const report = await runReview({ source, model, directory, config })
    console.log(JSON.stringify({ jobId: report.jobId, outputDir: directory, ...report.summary }))
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
