import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { normalizeThresholds, type BrowserReviewConfig, type InputMode } from './browser-config'
import {
  closeLocalMedia,
  openLocalMedia,
  type LocalMedia,
} from './browser-extract'
import { runBrowserReview } from './browser-run-review'
import type { ReviewFrame, ReviewProgress, ReviewReport, Sample } from './types'
import './review.css'

type MediaSlot = Sample

type UiMedia = {
  name: string
  width: number
  height: number
  duration: number
  previewUrl: string
  objectUrl: string
  codec: string
}

const statusNames: Record<ReviewFrame['status'], string> = {
  REVIEW: '待复核',
  CLEAR: '未触发告警',
  NO_VALID_AREA: '无有效比较区域',
}

const frameLabel = (number: number) => `F${String(number).padStart(6, '0')}`
const timeLabel = (value: number | null) =>
  value === null ? '—' : `${(value / 1_000_000).toFixed(3)} s`
const errorText = (error: unknown) => (error instanceof Error ? error.message : '审核失败')

function integerList(value: string) {
  const items = value.trim().split(/[,，\s]+/).filter(Boolean)
  if (items.length === 0 || items.some((item) => !/^\d+$/.test(item))) {
    throw new Error('请使用逗号分隔整数。')
  }
  return items.map(Number)
}

function readConfig(form: HTMLFormElement, mode: InputMode): BrowserReviewConfig | undefined {
  const invalid = form.querySelector<HTMLInputElement>('input:invalid')
  if (invalid) {
    const details = invalid.closest('details')
    if (details) details.open = true
    invalid.reportValidity()
    return
  }
  const values = new FormData(form)
  const get = (name: string) => String(values.get(name) ?? '').trim()
  const optionalNumber = (name: string) => (get(name) === '' ? null : Number(get(name)))
  const thresholds = normalizeThresholds(integerList(get('thresholds')))
  const primary = Number(get('primary'))
  if (!thresholds.includes(primary)) throw new Error('主阈值必须在二值阈值列表中。')
  const crop = (name: string): [number, number, number, number] | null => {
    if (!get(name)) return null
    const parts = integerList(get(name))
    if (parts.length !== 4) throw new Error('裁切请填写 x, y, 宽, 高 四个整数。')
    return [parts[0]!, parts[1]!, parts[2]!, parts[3]!]
  }
  return {
    inputMode: mode,
    thresholds,
    primaryThreshold: primary,
    cellErrorPercent: Number(get('error')),
    splitY: mode === 'stacked' ? optionalNumber('split') : null,
    sourceCrop: crop('sourceCrop'),
    modelCrop: crop('modelCrop'),
    frameStart: 0,
    frameEnd: null,
    frameStride: Math.max(1, Math.round(Number(get('stride') || 1))),
  }
}

function downloadJson(report: ReviewReport) {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${report.jobId}-report.json`
  anchor.click()
  URL.revokeObjectURL(url)
}

function FileInput({
  label,
  media,
  disabled,
  onFile,
}: {
  label: string
  media?: UiMedia
  disabled: boolean
  onFile: (file: File) => void
}) {
  return (
    <label className="media-picker">
      <span>{label}</span>
      <strong title={media?.name}>{media?.name ?? '选择本机视频'}</strong>
      {media ? (
        <small>
          {media.width} × {media.height} · {media.codec.toUpperCase()}
        </small>
      ) : null}
      <input
        aria-label={label}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onFile(file)
        }}
      />
    </label>
  )
}

function FrameResults({
  report,
  videoUrl,
  fps = 24,
}: {
  report: ReviewReport
  videoUrl?: string
  fps?: number
}) {
  const [onlyReview, setOnlyReview] = useState(report.summary.review > 0)
  const [showAnnotations, setShowAnnotations] = useState(true)
  const [frameNumber, setFrameNumber] = useState<number>()
  const [playingReview, setPlayingReview] = useState(false)
  const [playingSource, setPlayingSource] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const browseFrames = useMemo(() => {
    const filtered = report.frames.filter(
      (frame) => !onlyReview || frame.status === 'REVIEW',
    )
    if (!onlyReview) return filtered.sort((a, b) => a.frameNumber - b.frameNumber)
    return filtered.sort((a, b) => {
      const priority = (f: ReviewFrame) =>
        Number(f.alertCount >= 3 && f.alertCount / Math.max(f.scoredCells, 1) >= 0.02)
      return priority(b) - priority(a) || a.frameNumber - b.frameNumber
    })
  }, [report.frames, onlyReview])

  // 自动播放时按时间顺序，避免「严重优先」打乱时间线
  const playFrames = useMemo(
    () =>
      report.frames
        .filter((frame) => !onlyReview || frame.status === 'REVIEW')
        .sort((a, b) => a.frameNumber - b.frameNumber),
    [report.frames, onlyReview],
  )

  const primaryFrames = playingReview || playingSource ? playFrames : browseFrames
  const index = Math.max(
    primaryFrames.findIndex((frame) => frame.frameNumber === frameNumber),
    0,
  )
  const selected = primaryFrames[index]
  const { summary } = report
  const grid = selected?.gridImage ?? undefined

  // 选中帧时：把原片 seek 到对应时间（连续播原片时不抢进度）
  useEffect(() => {
    const video = videoRef.current
    if (!video || frameNumber === undefined || playingSource) return
    const target = frameNumber / fps
    if (Math.abs(video.currentTime - target) > 0.04) {
      video.currentTime = target
    }
  }, [frameNumber, fps, playingSource])

  // 播放复核帧：按列表自动翻帧（证据图 + 原片定位），不是连续播片
  useEffect(() => {
    if (!playingReview || playFrames.length === 0) return
    const timer = window.setInterval(() => {
      setFrameNumber((current) => {
        const at = Math.max(
          playFrames.findIndex((frame) => frame.frameNumber === current),
          0,
        )
        if (at >= playFrames.length - 1) {
          setPlayingReview(false)
          return playFrames[at]!.frameNumber
        }
        return playFrames[at + 1]!.frameNumber
      })
    }, 700)
    return () => window.clearInterval(timer)
  }, [playingReview, playFrames])

  // 播放原片：连续播视频，并跟随最近的审核帧
  useEffect(() => {
    const video = videoRef.current
    if (!video || !playingSource) return
    let cancelled = false
    const onTime = () => {
      if (cancelled || playFrames.length === 0) return
      const approx = video.currentTime * fps
      let best = playFrames[0]!
      let bestDist = Math.abs(best.frameNumber - approx)
      for (const frame of playFrames) {
        const dist = Math.abs(frame.frameNumber - approx)
        if (dist < bestDist) {
          best = frame
          bestDist = dist
        }
        if (frame.frameNumber > approx + 2) break
      }
      setFrameNumber((current) =>
        current === best.frameNumber ? current : best.frameNumber,
      )
    }
    const onEnded = () => setPlayingSource(false)
    video.addEventListener('timeupdate', onTime)
    video.addEventListener('ended', onEnded)
    void video.play().catch(() => setPlayingSource(false))
    return () => {
      cancelled = true
      video.removeEventListener('timeupdate', onTime)
      video.removeEventListener('ended', onEnded)
      video.pause()
    }
  }, [playingSource, playFrames, fps])

  useEffect(() => {
    const active = listRef.current?.querySelector('[aria-current="true"]')
    active?.scrollIntoView({ block: 'nearest' })
  }, [selected?.frameNumber])

  function startReviewPlayback() {
    if (playFrames.length === 0) return
    setPlayingSource(false)
    videoRef.current?.pause()
    if (frameNumber === undefined) setFrameNumber(playFrames[0]!.frameNumber)
    setPlayingReview(true)
  }

  function startSourcePlayback() {
    if (!videoUrl || playFrames.length === 0) return
    setPlayingReview(false)
    const startAt = (selected ?? playFrames[0]!).frameNumber / fps
    const video = videoRef.current
    if (video) video.currentTime = startAt
    setPlayingSource(true)
  }

  function stopPlayback() {
    setPlayingReview(false)
    setPlayingSource(false)
    videoRef.current?.pause()
  }

  return (
    <>
      <section className="review-summary" aria-label="审核摘要">
        <div>
          <span>已分析 / 已配对</span>
          <strong>
            {summary.analyzed} <small>/ {summary.paired}</small>
          </strong>
        </div>
        <div className="needs-review">
          <span>待复核</span>
          <strong>{summary.review}</strong>
        </div>
        <div>
          <span>未触发告警</span>
          <strong>{summary.clear}</strong>
        </div>
        <div>
          <span>无有效区域</span>
          <strong>{summary.noValidArea}</strong>
        </div>
      </section>
      <div className="review-coverage">
        <span>
          解码约 {report.media.source.decodedFrames} / {report.media.model.decodedFrames} 帧
        </span>
        <span>
          未匹配原片 {summary.unmatchedSource}，白模 {summary.unmatchedModel}
        </span>
      </div>
      <section className="frame-section" aria-label="逐帧复核">
        <div className="frame-section-bar">
          <h2>逐帧复核</h2>
          <label>
            <input
              type="checkbox"
              checked={onlyReview}
              onChange={(event) => {
                stopPlayback()
                setOnlyReview(event.target.checked)
              }}
            />{' '}
            仅待复核
          </label>
          {playingReview || playingSource ? (
            <button type="button" className="review-button" onClick={stopPlayback}>
              停止播放
            </button>
          ) : (
            <>
              <button
                type="button"
                className="review-button"
                disabled={playFrames.length === 0}
                onClick={startReviewPlayback}
              >
                播放复核帧
              </button>
              <button
                type="button"
                className="review-button"
                disabled={!videoUrl || playFrames.length === 0}
                onClick={startSourcePlayback}
              >
                播放原片
              </button>
            </>
          )}
          <button type="button" className="review-button" onClick={() => downloadJson(report)}>
            下载 JSON
          </button>
        </div>
        <p className="playback-hint">
          「播放复核帧」按审核结果跳着翻（约 0.7 秒一帧，可只看待复核）；「播放原片」是连续播视频，并自动对齐最近审核帧。
        </p>
        <div className="frame-layout">
          <div className="frame-list" aria-label="审核帧列表" ref={listRef}>
            {primaryFrames.map((frame) => (
              <button
                type="button"
                key={frame.frameNumber}
                aria-current={frame === selected ? 'true' : undefined}
                onClick={() => {
                  stopPlayback()
                  setFrameNumber(frame.frameNumber)
                }}
              >
                <strong>{frameLabel(frame.frameNumber)}</strong>
                <small>
                  {frame.alertCount ? `${frame.alertCount} 格` : statusNames[frame.status]}
                </small>
              </button>
            ))}
          </div>
          {selected ? (
            <div className="frame-view">
              <div className="frame-nav">
                <button
                  type="button"
                  className="review-button"
                  disabled={index === 0 || playingReview || playingSource}
                  onClick={() => setFrameNumber(primaryFrames[index - 1]!.frameNumber)}
                >
                  上一帧
                </button>
                <span>
                  {index + 1} / {primaryFrames.length}
                  {playingReview ? ' · 复核播放中' : ''}
                  {playingSource ? ' · 原片播放中' : ''}
                </span>
                <button
                  type="button"
                  className="review-button"
                  disabled={
                    index === primaryFrames.length - 1 || playingReview || playingSource
                  }
                  onClick={() => setFrameNumber(primaryFrames[index + 1]!.frameNumber)}
                >
                  下一帧
                </button>
              </div>
              <div className="frame-meta">
                <strong>{frameLabel(selected.frameNumber)}</strong>
                <span>
                  {statusNames[selected.status]} · {selected.alertCount} / {selected.scoredCells}{' '}
                  格
                </span>
                {grid ? (
                  <a href={grid} download={`${frameLabel(selected.frameNumber)}-grid.jpg`}>
                    下载格子图
                  </a>
                ) : null}
              </div>
              <div className="frame-times">
                原片 {frameLabel(selected.source.frameNumber)} {timeLabel(selected.source.ptsUs)} ·
                白模 {frameLabel(selected.model.frameNumber)} {timeLabel(selected.model.ptsUs)}
              </div>
              {videoUrl ? (
                <div className="source-player">
                  <video
                    ref={videoRef}
                    src={videoUrl}
                    muted
                    playsInline
                    preload="auto"
                    controls={!playingReview}
                    onPlay={() => {
                      setPlayingReview(false)
                      setPlayingSource(true)
                    }}
                    onPause={() => {
                      if (playingSource) setPlayingSource(false)
                    }}
                  />
                  <small>原片画面（与当前审核帧时间对齐）</small>
                </div>
              ) : null}
              {grid ? (
                <label className="grid-toggle">
                  <input
                    type="checkbox"
                    checked={showAnnotations}
                    onChange={(event) => setShowAnnotations(event.target.checked)}
                  />{' '}
                  显示超差格
                </label>
              ) : null}
              {grid && showAnnotations ? (
                <img
                  className="evidence-image"
                  src={grid}
                  alt={`${frameLabel(selected.frameNumber)} 格子图，上方原片，下方白模`}
                />
              ) : (
                <div className="review-empty">
                  {selected.status === 'REVIEW'
                    ? '已关闭标注显示。重新勾选「显示超差格」可查看证据图。'
                    : '本帧无告警格子图。可看上方原片画面。'}
                </div>
              )}
            </div>
          ) : (
            <div className="review-empty">当前筛选下没有可显示的帧。</div>
          )}
        </div>
      </section>
      <details className="threshold-results">
        <summary>各二值阈值的告警分布</summary>
        <table>
          <thead>
            <tr>
              <th>阈值</th>
              <th>告警帧</th>
              <th>有评分格的帧</th>
            </tr>
          </thead>
          <tbody>
            {report.byThreshold.map((item) => (
              <tr key={item.threshold}>
                <td>
                  {item.threshold}
                  {item.threshold === report.config.primaryThreshold ? '（主）' : ''}
                </td>
                <td>{item.reviewFrames}</td>
                <td>{item.scoredFrames}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  )
}

export function ReviewPage() {
  const [mode, setMode] = useState<InputMode>('stacked')
  const [uiMedia, setUiMedia] = useState<Partial<Record<MediaSlot, UiMedia>>>({})
  const localRef = useRef<Partial<Record<MediaSlot, LocalMedia>>>({})
  const [loading, setLoading] = useState(false)
  const [split, setSplit] = useState<number | null>(null)
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<ReviewProgress>({})
  const [report, setReport] = useState<ReviewReport>()
  const [error, setError] = useState('')
  const sourceKey: MediaSlot = mode === 'stacked' ? 'stacked' : 'source'
  const source = uiMedia[sourceKey]
  const model = mode === 'dual' ? uiMedia.model : undefined
  const busy = loading || running

  useEffect(() => {
    const locals = localRef.current
    return () => {
      for (const media of Object.values(locals)) {
        if (media) closeLocalMedia(media)
      }
    }
  }, [])

  async function loadMedia(key: MediaSlot, file: File) {
    setError('')
    setLoading(true)
    try {
      const previous = localRef.current[key]
      if (previous) closeLocalMedia(previous)
      const media = await openLocalMedia(file)
      localRef.current[key] = media
      setReport(undefined)
      setUiMedia((current) => ({
        ...current,
        [key]: {
          name: media.name,
          width: media.width,
          height: media.height,
          duration: media.duration,
          previewUrl: media.previewUrl,
          objectUrl: media.objectUrl,
          codec: 'h.264',
        },
      }))
      if (key === 'stacked') setSplit(null)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setLoading(false)
    }
  }

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const sourceMedia = localRef.current[sourceKey]
    if (!sourceMedia || busy) return
    setError('')
    try {
      const config = readConfig(event.currentTarget, mode)
      if (!config) return
      const modelMedia = mode === 'dual' ? (localRef.current.model ?? null) : null
      if (mode === 'dual' && !modelMedia) {
        throw new Error('请选择白模视频。')
      }
      setRunning(true)
      setProgress({})
      setReport(undefined)
      const next = await runBrowserReview({
        source: sourceMedia,
        model: modelMedia,
        config,
        onProgress: setProgress,
      })
      setReport(next)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setRunning(false)
    }
  }

  const estimatedProgress =
    progress.estimatedFrames && progress.analyzed != null
      ? Math.min(99, Math.floor((progress.analyzed * 100) / progress.estimatedFrames))
      : undefined

  return (
    <main className="review-shell">
      <header className="review-header">
        <h1>白模视频审核</h1>
        <p>纯前端审核：视频在浏览器内解码计算，适合轻量 H.264。无需本地分析服务。</p>
      </header>
      <div className="review-layout">
        <aside className="review-controls">
          <form onSubmit={(event) => void start(event)}>
            <fieldset disabled={busy}>
              <legend>审核任务</legend>
              <div className="mode-picker" role="group" aria-label="输入模式">
                <button
                  type="button"
                  aria-pressed={mode === 'stacked'}
                  onClick={() => {
                    if (mode !== 'stacked') setReport(undefined)
                    setMode('stacked')
                  }}
                >
                  上下合成
                </button>
                <button
                  type="button"
                  aria-pressed={mode === 'dual'}
                  onClick={() => {
                    if (mode !== 'dual') setReport(undefined)
                    setMode('dual')
                  }}
                >
                  双文件
                </button>
              </div>
              <FileInput
                label={mode === 'stacked' ? '合成视频' : '原片视频'}
                media={source}
                disabled={busy}
                onFile={(file) => void loadMedia(sourceKey, file)}
              />
              {mode === 'dual' ? (
                <FileInput
                  label="白模视频"
                  media={model}
                  disabled={busy}
                  onFile={(file) => void loadMedia('model', file)}
                />
              ) : null}
              <p className="browser-hint">
                请用浏览器可播的 H.264（MP4）。审核以约 4 倍速连续解码，长片可在高级设置加大抽帧间隔。
              </p>
              <label className="review-field">
                格内告警（%）
                <input
                  name="error"
                  type="number"
                  min="0.01"
                  max="100"
                  step="any"
                  defaultValue="5"
                  required
                />
              </label>
              <details className="advanced">
                <summary>高级设置</summary>
                <label className="review-field">
                  抽帧间隔
                  <input name="stride" type="number" min="1" max="30" step="1" defaultValue="1" required />
                </label>
                <p>1=逐帧；2=隔一帧，速度约翻倍，适合长片粗筛。</p>
                <label className="review-field">
                  二值阈值
                  <input name="thresholds" defaultValue="40, 80, 120, 160, 200" required />
                </label>
                <label className="review-field">
                  主阈值
                  <input
                    name="primary"
                    type="number"
                    min="0"
                    max="255"
                    defaultValue="120"
                    required
                  />
                </label>
                {mode === 'stacked' ? (
                  <label className="review-field">
                    分割线 Y（px）
                    <input
                      name="split"
                      type="number"
                      min="1"
                      max={source ? source.height - 1 : undefined}
                      placeholder={
                        source ? String(Math.floor(source.height / 2)) : '高度的一半'
                      }
                      value={split ?? ''}
                      onChange={(event) =>
                        setSplit(event.target.value === '' ? null : Number(event.target.value))
                      }
                    />
                  </label>
                ) : null}
                <label className="review-field">
                  原片裁切
                  <input name="sourceCrop" placeholder="x, y, 宽, 高" />
                </label>
                <label className="review-field">
                  白模裁切
                  <input name="modelCrop" placeholder="x, y, 宽, 高" />
                </label>
                <p>裁切坐标相对于各自画面左上角。双文件按同序号帧对齐。</p>
              </details>
              <button
                className="review-button primary"
                type="submit"
                formNoValidate
                disabled={!source || (mode === 'dual' && !model) || busy}
              >
                {running ? '审核中' : loading ? '载入素材中' : '开始审核'}
              </button>
            </fieldset>
          </form>
          {error ? (
            <p className="review-error" role="alert">
              {error}
            </p>
          ) : null}
        </aside>
        <div className="review-main">
          {running ? (
            <section className="working" aria-live="polite">
              <h2>正在逐帧分析</h2>
              <progress aria-label="审核进度" max={100} value={estimatedProgress} />
              <p>
                {progress.frameNumber
                  ? `原片 ${frameLabel(progress.frameNumber)} · 已分析 ${progress.analyzed ?? 0} 帧`
                  : '正在解码视频帧…'}
              </p>
            </section>
          ) : null}
          {report ? (
            <FrameResults
              key={report.jobId}
              report={report}
              videoUrl={source?.objectUrl}
              fps={24}
            />
          ) : (
            <section className="input-preview" aria-label="素材预览">
              <div className="input-preview-header">
                <h2>素材预览</h2>
                <span>1920 × 804 · 40 px 网格</span>
              </div>
              {source ? (
                <figure>
                  <figcaption>
                    {mode === 'stacked' ? '合成片首帧' : '原片首帧'} <span>{source.name}</span>
                  </figcaption>
                  <div className="media-preview">
                    <img src={source.previewUrl} alt="原片素材首帧" />
                    {mode === 'stacked' ? (
                      <div
                        className="split-guide"
                        style={{
                          top: `${
                            (100 * (split ?? Math.floor(source.height / 2))) / source.height
                          }%`,
                        }}
                      >
                        <span>分割线 Y={split ?? Math.floor(source.height / 2)}</span>
                      </div>
                    ) : null}
                  </div>
                </figure>
              ) : (
                <div className="review-empty">选择视频后，可在这里核对画面和分割线。</div>
              )}
              {model ? (
                <figure>
                  <figcaption>
                    白模首帧 <span>{model.name}</span>
                  </figcaption>
                  <img className="evidence-image" src={model.previewUrl} alt="白模素材首帧" />
                </figure>
              ) : null}
            </section>
          )}
        </div>
      </div>
    </main>
  )
}
