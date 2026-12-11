import {
  ANALYSIS_HEIGHT,
  ANALYSIS_WIDTH,
  type BrowserReviewConfig,
} from './browser-config'
import { fromImageData, type RgbaImage } from './browser-image'

export type LocalMedia = {
  file: File
  name: string
  width: number
  height: number
  duration: number
  previewUrl: string
  objectUrl: string
  video: HTMLVideoElement
}

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: number, metadata: { mediaTime: number }) => void,
  ) => number
  cancelVideoFrameCallback?: (handle: number) => void
}

function loadVideo(file: File): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.preload = 'auto'
    video.muted = true
    video.playsInline = true
    video.crossOrigin = 'anonymous'
    video.src = objectUrl

    const fail = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error(`无法读取视频：${file.name}（请使用浏览器可解码的 H.264）`))
    }

    video.onerror = fail
    video.onloadeddata = () => resolve(video)
  })
}

function seekOnce(video: HTMLVideoElement, time: number) {
  return new Promise<void>((resolve, reject) => {
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    const target = Math.min(Math.max(time, 0), Math.max(duration - 0.001, 0))

    if (Math.abs(video.currentTime - target) < 0.001) {
      resolve()
      return
    }

    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked)
      resolve()
    }
    video.addEventListener('seeked', onSeeked)
    video.onerror = () => {
      video.removeEventListener('seeked', onSeeked)
      reject(new Error('视频定位失败'))
    }
    video.currentTime = target
  })
}

async function waitForPaintedFrame(video: HTMLVideoElement) {
  const withCb = video as VideoWithFrameCallback
  try {
    await video.play()
  } catch {
    /* ignore */
  }

  await new Promise<void>((resolve) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      resolve()
    }
    if (typeof withCb.requestVideoFrameCallback === 'function') {
      withCb.requestVideoFrameCallback(() => done())
    } else {
      requestAnimationFrame(() => requestAnimationFrame(done))
    }
    window.setTimeout(done, 160)
  })

  video.pause()
}

function frameLooksBlank(data: Uint8ClampedArray) {
  let samples = 0
  let bright = 0
  const step = Math.max(16, Math.floor(data.length / 4000) * 4)
  for (let i = 0; i + 2 < data.length; i += step) {
    samples += 1
    if (data[i]! + data[i + 1]! + data[i + 2]! > 24) bright += 1
  }
  return samples > 0 && bright / samples < 0.01
}

function sourceRect(
  video: HTMLVideoElement,
  config: BrowserReviewConfig,
  side: 'source' | 'model',
): [number, number, number, number] {
  const vw = video.videoWidth
  const vh = video.videoHeight
  let sx = 0
  let sy = 0
  let sw = vw
  let sh = vh

  if (config.inputMode === 'stacked') {
    const split = config.splitY ?? Math.floor(vh / 2)
    if (side === 'source') {
      sh = Math.max(1, split)
    } else {
      sy = Math.min(split, vh - 1)
      sh = Math.max(1, vh - sy)
    }
  }

  const crop = side === 'source' ? config.sourceCrop : config.modelCrop
  if (crop) {
    const [cx, cy, cw, ch] = crop
    sx += cx
    sy += cy
    sw = Math.min(cw, sw - cx)
    sh = Math.min(ch, sh - cy)
  }

  return [sx, sy, Math.max(1, sw), Math.max(1, sh)]
}

/** 复用画布：视频区域直接缩放到分析尺寸 */
export class AnalysisGrabber {
  private readonly sourceCtx: CanvasRenderingContext2D
  private readonly modelCtx: CanvasRenderingContext2D

  constructor() {
    const sourceCanvas = document.createElement('canvas')
    const modelCanvas = document.createElement('canvas')
    sourceCanvas.width = ANALYSIS_WIDTH
    sourceCanvas.height = ANALYSIS_HEIGHT
    modelCanvas.width = ANALYSIS_WIDTH
    modelCanvas.height = ANALYSIS_HEIGHT
    const sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true })
    const modelCtx = modelCanvas.getContext('2d', { willReadFrequently: true })
    if (!sourceCtx || !modelCtx) throw new Error('无法创建分析画布')
    this.sourceCtx = sourceCtx
    this.modelCtx = modelCtx
  }

  drawSide(
    video: HTMLVideoElement,
    config: BrowserReviewConfig,
    side: 'source' | 'model',
  ): RgbaImage {
    const ctx = side === 'source' ? this.sourceCtx : this.modelCtx
    const [sx, sy, sw, sh] = sourceRect(video, config, side)
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT)
    return fromImageData(ctx.getImageData(0, 0, ANALYSIS_WIDTH, ANALYSIS_HEIGHT))
  }

  grabPair(
    sourceVideo: HTMLVideoElement,
    modelVideo: HTMLVideoElement | null,
    config: BrowserReviewConfig,
  ) {
    const source = this.drawSide(sourceVideo, config, 'source')
    const model = this.drawSide(modelVideo ?? sourceVideo, config, 'model')
    return { source, model }
  }
}

export async function openLocalMedia(file: File): Promise<LocalMedia> {
  const video = await loadVideo(file)
  const firstTime = video.duration > 0.05 ? 0.04 : 0
  await seekOnce(video, firstTime)
  await waitForPaintedFrame(video)

  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法预览视频')
  ctx.drawImage(video, 0, 0)
  let previewUrl = canvas.toDataURL('image/jpeg', 0.85)

  if (
    frameLooksBlank(ctx.getImageData(0, 0, canvas.width, canvas.height).data) &&
    video.duration > 0.2
  ) {
    await seekOnce(video, Math.min(0.2, video.duration / 2))
    await waitForPaintedFrame(video)
    ctx.drawImage(video, 0, 0)
    previewUrl = canvas.toDataURL('image/jpeg', 0.85)
  }

  video.pause()

  return {
    file,
    name: file.name,
    width: video.videoWidth,
    height: video.videoHeight,
    duration: video.duration,
    previewUrl,
    objectUrl: video.src,
    video,
  }
}

export function closeLocalMedia(media: LocalMedia) {
  media.video.pause()
  media.video.removeAttribute('src')
  media.video.load()
  URL.revokeObjectURL(media.objectUrl)
}

export function estimateFrameCount(duration: number, fps = 24) {
  return Math.max(1, Math.round(duration * fps))
}

export type SampledFrame = {
  frameNumber: number
  source: RgbaImage
  model: RgbaImage
}

/**
 * 4x 连续播放采样；越过目标帧时暂停、抓取、再继续。
 * 比「每帧 seek + play/pause」快一个数量级。漏帧用轻量 seek 补齐。
 */
export async function sampleByPlayback(options: {
  source: LocalMedia
  model: LocalMedia | null
  config: BrowserReviewConfig
  fps: number
  frameStart: number
  frameEnd: number
  onFrame: (frame: SampledFrame) => void | Promise<void>
  onProgress?: (frameNumber: number, analyzed: number, estimated: number) => void
}) {
  const { source, model, config, fps, frameStart, frameEnd, onFrame, onProgress } = options
  const stacked = config.inputMode === 'stacked'
  const sourceVideo = source.video
  const modelVideo = stacked ? null : model!.video
  const grabber = new AnalysisGrabber()
  const estimated = Math.floor((frameEnd - frameStart) / config.frameStride) + 1
  const pending: number[] = []
  for (let n = frameStart; n <= frameEnd; n += config.frameStride) pending.push(n)

  let nextIndex = 0
  let analyzed = 0
  const missed: number[] = []

  const acceptCurrent = async (frameNumber: number) => {
    if (modelVideo && Math.abs(modelVideo.currentTime - sourceVideo.currentTime) > 0.05) {
      await seekOnce(modelVideo, sourceVideo.currentTime)
    }
    const pair = grabber.grabPair(sourceVideo, modelVideo, config)
    analyzed += 1
    onProgress?.(frameNumber, analyzed, estimated)
    await onFrame({ frameNumber, source: pair.source, model: pair.model })
  }

  await seekOnce(sourceVideo, frameStart / fps)
  if (modelVideo) await seekOnce(modelVideo, frameStart / fps)

  sourceVideo.playbackRate = 4
  if (modelVideo) modelVideo.playbackRate = 4

  await new Promise<void>((resolve, reject) => {
    const withCb = sourceVideo as VideoWithFrameCallback
    let handle: number | undefined
    let finished = false
    let busy = false

    const finish = () => {
      if (finished) return
      finished = true
      sourceVideo.pause()
      modelVideo?.pause()
      if (handle !== undefined && typeof withCb.cancelVideoFrameCallback === 'function') {
        withCb.cancelVideoFrameCallback(handle)
      }
      resolve()
    }

    const schedule = () => {
      if (finished) return
      if (typeof withCb.requestVideoFrameCallback === 'function') {
        handle = withCb.requestVideoFrameCallback((_now, meta) => {
          void onTick(meta.mediaTime)
        })
      } else {
        requestAnimationFrame(() => {
          void onTick(sourceVideo.currentTime)
        })
      }
    }

    const onTick = async (mediaTime: number) => {
      if (finished || busy) return
      busy = true
      try {
        const approx = mediaTime * fps
        let took = false

        // 4x 播放可能一次跨过多帧：当前画面只对应最近目标帧，更早的放入补齐队列
        while (
          nextIndex + 1 < pending.length &&
          pending[nextIndex + 1]! <= approx + 0.51
        ) {
          missed.push(pending[nextIndex]!)
          nextIndex += 1
        }

        if (nextIndex < pending.length && pending[nextIndex]! <= approx + 0.51) {
          sourceVideo.pause()
          modelVideo?.pause()
          const frameNumber = pending[nextIndex]!
          nextIndex += 1
          await acceptCurrent(frameNumber)
          took = true
        }

        if (nextIndex >= pending.length || approx >= frameEnd + 0.51 || sourceVideo.ended) {
          finish()
          return
        }

        if (took) {
          await sourceVideo.play()
          if (modelVideo) await modelVideo.play()
        }
        schedule()
      } catch (error) {
        finished = true
        sourceVideo.pause()
        modelVideo?.pause()
        reject(error instanceof Error ? error : new Error('播放采样失败'))
      } finally {
        busy = false
      }
    }

    const timeoutMs = Math.max(
      12_000,
      ((frameEnd - frameStart + 1) / fps / 4) * 1000 + 6_000,
    )
    window.setTimeout(finish, timeoutMs)

    void Promise.all([sourceVideo.play(), modelVideo ? modelVideo.play() : Promise.resolve()])
      .then(() => schedule())
      .catch(reject)
  })

  while (nextIndex < pending.length) {
    missed.push(pending[nextIndex]!)
    nextIndex += 1
  }

  for (const frameNumber of missed) {
    await seekOnce(sourceVideo, frameNumber / fps)
    if (modelVideo) await seekOnce(modelVideo, frameNumber / fps)
    await acceptCurrent(frameNumber)
  }

  sourceVideo.playbackRate = 1
  if (modelVideo) modelVideo.playbackRate = 1
  sourceVideo.pause()
  modelVideo?.pause()
}
