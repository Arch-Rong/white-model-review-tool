import { createReadStream, createWriteStream } from 'node:fs'
import { access, mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { configuration, InputError, rectangles } from './config.mjs'
import { preview, probe } from './media.mjs'

const samples = {
  stacked: '飞书20261211-104710.mp4',
  source: 'Case230020.mp4',
  model: '飞书20261211-104703.mp4',
}
const uploadLimit = 8 * 1024 ** 3
const id = () => randomUUID().replaceAll('-', '')
const localhost = new Set(['localhost', '127.0.0.1', '[::1]'])

function sendJson(response, data, code = 200) {
  response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

async function sendFile(response, path, contentType, download = false) {
  const { size } = await stat(path)
  response.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': size,
    ...(download && { 'Content-Disposition': `attachment; filename="${basename(path)}"` }),
  })
  await pipeline(createReadStream(path), response)
}

async function body(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 16384) throw new InputError('审核配置长度无效')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks))
  } catch {
    throw new InputError('审核配置格式无效')
  }
}

export function reviewApi(root) {
  const runtime = join(root, '.runtime')
  const inputs = new Map()
  const jobs = new Map()
  const previewTasks = new Map()
  let running = false

  async function prepare(path, name, key) {
    const media = await probe(path, name)
    const directory = join(runtime, 'inputs', key)
    await mkdir(directory, { recursive: true })
    const output = join(directory, 'preview.jpg')
    await preview(media, output)
    inputs.set(key, media)
    return { ...media.info, id: key, previewUrl: `/api/review/media/${key}/preview.jpg` }
  }

  async function upload(request, response) {
    const length = Number(request.headers['content-length'])
    if (!Number.isSafeInteger(length) || length <= 0 || length > uploadLimit) {
      return sendJson(response, { error: '请选择非空视频，单文件上限为 8 GiB' }, 413)
    }
    const name = basename(decodeURIComponent(request.headers['x-file-name'] ?? 'video')).slice(0, 240)
    const key = id()
    const directory = join(runtime, 'inputs', key)
    await mkdir(directory, { recursive: true })
    const path = join(directory, 'video')
    let media
    try {
      await pipeline(request, createWriteStream(path))
      media = await prepare(path, name, key)
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
    sendJson(response, media, 201)
  }

  async function start(request, response) {
    const data = await body(request)
    if (!data || typeof data !== 'object') throw new InputError('审核配置格式无效')
    const config = configuration(data.config)
    const source = inputs.get(data.sourceId)
    const model = config.input_mode === 'stacked' ? source : inputs.get(data.modelId)
    if (!source || !model) throw new InputError('请先选择并加载视频素材')
    rectangles(source.info, model.info, config)
    if (running) return sendJson(response, { error: '已有任务正在分析，请等待该任务完成' }, 409)

    const key = id()
    const directory = join(runtime, 'jobs', key)
    const worker = new Worker(pathToFileURL(join(root, 'analysis/node/worker.mjs')), {
      workerData: { source, model, directory, config },
    })
    running = true
    const job = { source, model, directory, status: 'running', progress: {}, report: null, error: null }
    jobs.set(key, job)
    worker.on('message', ({ progress, report, error }) => {
      if (progress) job.progress = progress
      if (report) {
        job.report = report
        job.frames = new Map(report.frames.map(frame => [frame.frameNumber, frame]))
        job.status = 'complete'
      }
      if (error) Object.assign(job, { status: 'failed', error })
    })
    worker.once('error', error => Object.assign(job, { status: 'failed', error: error.message }))
    worker.once('exit', code => {
      if (job.status === 'running') Object.assign(job, { status: 'failed', error: `分析进程提前退出（${code}）` })
      running = false
    })
    sendJson(response, { jobId: key }, 202)
  }

  async function showJob(response, key, artifact) {
    const job = jobs.get(key)
    if (!job) return sendJson(response, { error: '找不到审核任务' }, 404)
    if (!artifact) {
      const { status, progress, report, error } = job
      return sendJson(response, { status, progress, report, error })
    }
    if (job.status !== 'complete') return sendJson(response, { error: '审核结果尚未生成' }, 404)
    if (artifact === 'report.json') return sendFile(response, join(job.directory, artifact), 'application/json', true)
    if (/^grids\/\d{6,}\.png$/.test(artifact)) return sendFile(response, join(job.directory, artifact), 'image/png')
    const framePath = /^frames\/(\d+)\/(source|model)\.jpg$/.exec(artifact)
    const frame = framePath && job.frames.get(Number(framePath[1]))
    if (!frame) return sendJson(response, { error: '找不到可复核的配对画面' }, 404)
    const side = framePath[2]
    const directory = join(job.directory, 'preview')
    const output = join(directory, `${frame.frameNumber}-${side}.jpg`)
    if (!previewTasks.has(output)) {
      const pending = (async () => {
        if (await access(output).then(() => true, () => false)) return
        await mkdir(directory, { recursive: true })
        const temp = output.replace(/\.jpg$/, '.tmp.jpg')
        await preview(job[side], temp, job.report.media[side].sourceRect, frame[side].frameNumber)
        await rename(temp, output)
      })().finally(() => previewTasks.delete(output))
      previewTasks.set(output, pending)
    }
    await previewTasks.get(output)
    return sendFile(response, output, 'image/jpeg')
  }

  async function route(request, response, path) {
    const host = new URL(`http://${request.headers.host}`).hostname
    const origin = request.headers.origin
    if (!localhost.has(host) || (origin && new URL(origin).host !== request.headers.host)) {
      return sendJson(response, { error: '请从本机页面访问审核服务' }, 403)
    }
    const method = request.method
    if (method === 'PUT' && path === '/api/review/media') return upload(request, response)
    if (method === 'POST' && path === '/api/review/jobs') return start(request, response)
    if (method === 'GET' && path === '/api/review/samples') {
      const found = await Promise.all(Object.entries(samples).map(async ([key, name]) =>
        access(join(root, 'src/assets', name)).then(() => key, () => null)))
      return sendJson(response, { samples: found.filter(Boolean), analyzer: 'node' })
    }
    const sample = /^\/api\/review\/samples\/(stacked|source|model)$/.exec(path)
    if (method === 'POST' && sample) {
      const name = samples[sample[1]]
      return sendJson(response, await prepare(join(root, 'src/assets', name), name, id()), 201)
    }
    const media = /^\/api\/review\/media\/([a-f0-9]{32})\/preview\.jpg$/.exec(path)
    if (method === 'GET' && media && inputs.has(media[1])) {
      return sendFile(response, join(runtime, 'inputs', media[1], 'preview.jpg'), 'image/jpeg')
    }
    const job = /^\/api\/review\/jobs\/([a-f0-9]{32})(?:\/(.*))?$/.exec(path)
    if (method === 'GET' && job) return showJob(response, job[1], job[2])
    return sendJson(response, { error: '找不到请求的资源' }, 404)
  }

  return (request, response, next) => {
    const path = request.url?.split('?')[0]
    if (path !== '/api/review' && !path?.startsWith('/api/review/')) return next()
    void route(request, response, path).catch(error => {
      if (response.headersSent || response.destroyed) return
      const code = error instanceof InputError || error instanceof URIError ? 400 : error.code === 'ENOENT' ? 404 : 500
      sendJson(response, { error: error.message }, code)
    })
  }
}
