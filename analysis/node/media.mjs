import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { basename } from 'node:path'
import { InputError, height, width } from './config.mjs'

const execute = promisify(execFile)
const ffmpeg = ['-nostdin', '-filter_threads', '2', '-filter_complex_threads', '2']
const stream = '0:V:0'

function processError(error, label) {
  if (error.code === 'ENOENT') return new Error('找不到 FFmpeg 或 ffprobe，请安装后重试')
  return new Error(`${label}：${(error.stderr || error.message).trim().slice(-800)}`)
}

export async function probe(path, name = basename(path)) {
  let stdout
  try {
    ({ stdout } = await execute('ffprobe', [
      '-v', 'error', '-select_streams', 'V:0',
      '-show_entries', 'stream=width,height,nb_frames,codec_name,color_range,pix_fmt,time_base:format=duration',
      '-of', 'json', path,
    ]))
  } catch (error) {
    if (error.code === 'ENOENT') throw processError(error, '探测失败')
    throw new InputError('请选择 FFmpeg 可读取的视频文件')
  }
  const payload = JSON.parse(stdout)
  const video = payload.streams?.[0]
  if (!video?.width || !video.height) throw new InputError('文件中没有可读取的视频流')
  const finite = value => value != null && Number.isFinite(Number(value)) ? Number(value) : null
  return { path, info: {
    name, width: video.width, height: video.height, estimatedFrames: finite(video.nb_frames),
    duration: finite(payload.format?.duration), codec: video.codec_name ?? 'unknown',
    colorRange: video.color_range ?? 'unknown', pixelFormat: video.pix_fmt ?? 'unknown',
    timeBase: video.time_base ?? 'unknown',
  } }
}

function cropFilter([x, y, w, h]) {
  return `crop=${w}:${h}:${x}:${y}:exact=1,scale=${width}:${height}:flags=area:in_range=auto:out_range=full,format=rgb24`
}

export async function preview(media, output, rect, frameNumber) {
  const filter = rect
    ? `select=eq(n\\,${frameNumber - 1}),${cropFilter(rect)},scale=960:402`
    : 'scale=min(960\\,iw):-2'
  try {
    await execute('ffmpeg', [
      ...ffmpeg, '-v', 'error', '-threads', '4', '-noautorotate', '-i', media.path,
      '-map', stream, '-vf', filter, '-frames:v', '1', '-update', '1', '-threads', '1', '-y', output,
    ])
  } catch (error) {
    throw processError(error, '生成预览失败')
  }
}

export function ffmpegPipe(args, options = {}) {
  const child = spawn('ffmpeg', [...ffmpeg, ...args], { stdio: [options.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
  let tail = ''
  child.stdin?.on('error', () => {})
  const lines = createInterface({ input: child.stderr })
  lines.on('line', line => {
    if (!options.onLine?.(line)) tail = `${tail}\n${line}`.slice(-1200)
  })
  const closed = new Promise((resolve) => {
    let cause
    child.once('error', error => { cause = error })
    child.once('close', (code, signal) => resolve({ code, signal, cause }))
  })
  return {
    child, closed,
    async check(label) {
      const { code, signal, cause } = await closed
      if (cause) throw processError(cause, label)
      if (code !== 0) throw new Error(`${label}：${tail.trim() || signal || code}`)
    },
    async close() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      child.stdout.destroy()
      child.stdin?.destroy()
      await closed
    },
  }
}

export class ByteReader {
  constructor(stream) {
    this.iterator = stream[Symbol.asyncIterator]()
    this.chunk = Buffer.alloc(0)
  }

  async read(length) {
    const bytes = Buffer.allocUnsafe(length)
    let offset = 0
    while (offset < length) {
      if (!this.chunk.length) {
        const next = await this.iterator.next()
        if (next.done) return offset ? bytes.subarray(0, offset) : null
        this.chunk = next.value
      }
      const count = this.chunk.copy(bytes, offset, 0, length - offset)
      this.chunk = this.chunk.subarray(count)
      offset += count
    }
    return bytes
  }
}

export function videoReader(media, rects) {
  const filters = rects.map(cropFilter)
  const head = `[${stream}]settb=AVTB,showinfo=checksum=0,`
  const graph = filters.length === 2
    ? `${head}split=2[a][b];[a]${filters[0]}[s];[b]${filters[1]}[m];[s][m]vstack[out]`
    : `${head}${filters[0]}[out]`
  const timestamps = []
  let wake
  const pipe = ffmpegPipe([
    '-v', 'info', '-nostats', '-xerror', '-copyts', '-threads', '4', '-noautorotate', '-i', media.path,
    '-filter_complex', graph, '-map', '[out]', '-fps_mode', 'passthrough',
    '-c:v', 'rawvideo', '-threads', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
  ], {
    onLine(line) {
      const match = /Parsed_showinfo_.*?\bn:\s*(\d+)\s+pts:\s*(\S+)/.exec(line)
      if (match) {
        timestamps.push({ frameNumber: Number(match[1]) + 1, ptsUs: match[2] === 'NOPTS' ? null : Number(match[2]) })
        wake?.()
      }
      return line.includes('Parsed_showinfo')
    },
  })
  const reader = new ByteReader(pipe.child.stdout)
  const size = width * height * 3 * filters.length
  return {
    count: 0, firstPtsUs: null, close: pipe.close,
    async next() {
      const pixels = await reader.read(size)
      if (pixels?.length !== size) {
        await pipe.check('FFmpeg 解码失败')
        if (pixels) throw new Error('FFmpeg 输出了不完整的视频帧')
        return null
      }
      if (!timestamps.length) {
        await Promise.race([new Promise(resolve => { wake = resolve }), pipe.closed])
        wake = undefined
      }
      const ref = timestamps.shift()
      if (ref?.frameNumber !== ++this.count) throw new Error('FFmpeg 帧号与时间戳记录不一致')
      this.firstPtsUs ??= ref.ptsUs
      return { ref, pixels }
    },
  }
}
