import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { jobUrl, mediaUrl, reviewRequest, samplesUrl } from './api'
import type { InputMode, Media, ReviewFrame, ReviewJob, ReviewProgress, ReviewReport, Sample } from './types'
import './review.css'

const statusNames: Record<ReviewFrame['status'], string> = {
  REVIEW: '待复核',
  CLEAR: '未触发告警',
  NO_VALID_AREA: '无有效比较区域',
}

const frameLabel = (number: number) => `F${String(number).padStart(6, '0')}`
const timeLabel = (value: number | null) => value === null ? '—' : `${(value / 1000000).toFixed(3)} s`
const errorText = (error: unknown) => error instanceof Error ? error.message : '审核失败'

function integerList(value: string) {
  const items = value.trim().split(/[,，\s]+/)
  if (items.some((item) => !/^\d+$/.test(item))) throw new Error('请使用逗号分隔整数。')
  return items.map(Number)
}

function readConfig(form: HTMLFormElement, mode: InputMode) {
  const invalid = form.querySelector<HTMLInputElement>('input:invalid')
  if (invalid) {
    const details = invalid.closest('details')
    if (details) details.open = true
    invalid.reportValidity()
    return
  }
  const values = new FormData(form)
  const get = (name: string) => String(values.get(name) ?? '').trim()
  const optionalNumber = (name: string) => get(name) === '' ? null : Number(get(name))
  const thresholds = integerList(get('thresholds'))
  if (thresholds.length > 5 || thresholds.some((value) => value > 255) || new Set(thresholds).size !== thresholds.length) {
    throw new Error('请输入 1～5 个不同的 0～255 整数阈值。')
  }
  const primary = Number(get('primary'))
  if (!thresholds.includes(primary)) throw new Error('主阈值必须在二值阈值列表中。')
  return {
    input_mode: mode,
    thresholds,
    primary_threshold: primary,
    cell_error_percent: Number(get('error')),
    split_y: mode === 'stacked' ? optionalNumber('split') : null,
    source_crop: get('sourceCrop') ? integerList(get('sourceCrop')) : null,
    model_crop: get('modelCrop') ? integerList(get('modelCrop')) : null,
    model_offset_us: mode === 'dual' ? Math.round(Number(get('offset')) * 1000) : 0,
  }
}

function FileInput({ label, media, disabled, onFile }: {
  label: string
  media?: Media
  disabled: boolean
  onFile: (file: File) => void
}) {
  return (
    <label className="media-picker">
      <span>{label}</span>
      <strong title={media?.name}>{media?.name ?? '选择本机视频'}</strong>
      {media ? <small>{media.width} × {media.height} · {media.codec.toUpperCase()}</small> : null}
      <input aria-label={label} type="file" accept="video/*,.mov,.mkv,.mxf,.avi" disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onFile(file)
        }} />
    </label>
  )
}

function FrameResults({ report }: { report: ReviewReport }) {
  const [onlyReview, setOnlyReview] = useState(report.summary.review > 0)
  const [showAnnotations, setShowAnnotations] = useState(true)
  const [frameNumber, setFrameNumber] = useState<number>()
  const primaryFrames = report.frames.filter((frame) => !onlyReview || frame.status === 'REVIEW').sort((a, b) => {
    if (!onlyReview) return a.frameNumber - b.frameNumber
    const priority = (f: ReviewFrame) => Number(f.alertCount >= 3 && f.alertCount / f.scoredCells >= 0.02)
    return priority(b) - priority(a) || a.frameNumber - b.frameNumber
  })
  const index = Math.max(primaryFrames.findIndex((frame) => frame.frameNumber === frameNumber), 0)
  const selected = primaryFrames[index]
  const { summary } = report
  const grid = selected?.gridImage ? jobUrl(report.jobId, selected.gridImage) : undefined

  return (
    <>
      <section className="review-summary" aria-label="审核摘要">
        <div><span>已分析 / 已配对</span><strong>{summary.analyzed} <small>/ {summary.paired}</small></strong></div>
        <div className="needs-review"><span>待复核</span><strong>{summary.review}</strong></div>
        <div><span>未触发告警</span><strong>{summary.clear}</strong></div>
        <div><span>无有效区域</span><strong>{summary.noValidArea}</strong></div>
      </section>
      <div className="review-coverage">
        <span>解码 {report.media.source.decodedFrames} / {report.media.model.decodedFrames} 帧</span>
        <span>未匹配原片 {summary.unmatchedSource}，白模 {summary.unmatchedModel}</span>
        {summary.deferred > 0 ? <span>待对齐 {summary.deferred}</span> : null}
      </div>
      <section className="frame-section" aria-label="逐帧复核">
        <div className="frame-section-bar">
          <h2>逐帧复核</h2>
          <label><input type="checkbox" checked={onlyReview} onChange={(event) => setOnlyReview(event.target.checked)} /> 仅待复核</label>
          <a className="review-button" href={jobUrl(report.jobId, 'report.json')} download>下载 JSON</a>
        </div>
        <div className="frame-layout">
          <div className="frame-list" aria-label="审核帧列表">
            {primaryFrames.map((frame) => (
              <button type="button" key={frame.frameNumber} aria-current={frame === selected ? 'true' : undefined}
                onClick={() => setFrameNumber(frame.frameNumber)}>
                <strong>{frameLabel(frame.frameNumber)}</strong>
                <small>{frame.alertCount ? `${frame.alertCount} 格` : statusNames[frame.status]}</small>
              </button>
            ))}
          </div>
          {selected ? (
            <div className="frame-view">
              <div className="frame-nav">
                <button type="button" className="review-button" disabled={index === 0} onClick={() => setFrameNumber(primaryFrames[index - 1].frameNumber)}>上一帧</button>
                <span>{index + 1} / {primaryFrames.length}</span>
                <button type="button" className="review-button" disabled={index === primaryFrames.length - 1} onClick={() => setFrameNumber(primaryFrames[index + 1].frameNumber)}>下一帧</button>
              </div>
              <div className="frame-meta">
                <strong>{frameLabel(selected.frameNumber)}</strong>
                <span>{statusNames[selected.status]} · {selected.alertCount} / {selected.scoredCells} 格</span>
                {grid ? <a href={grid} download>下载格子图</a> : null}
              </div>
              <div className="frame-times">
                原片 {frameLabel(selected.source.frameNumber)} {timeLabel(selected.source.ptsUs)} · 白模 {frameLabel(selected.model.frameNumber)} {timeLabel(selected.model.ptsUs)}
                {selected.alignmentDeltaUs !== null ? ` · 残差 ${selected.alignmentDeltaUs / 1000} ms` : ''}
              </div>
              {grid ? <label className="grid-toggle"><input type="checkbox" checked={showAnnotations} onChange={(event) => setShowAnnotations(event.target.checked)} /> 显示超差格</label> : null}
              {grid && showAnnotations ? <img className="evidence-image" src={grid} alt={`${frameLabel(selected.frameNumber)} 格子图，上方原片，下方白模`} /> :
                (['source', 'model'] as const).map((side) => (
                  <figure key={side}>
                    <figcaption>{side === 'source' ? '原片' : '白模'} {frameLabel(selected[side].frameNumber)}</figcaption>
                    <img className="evidence-image" src={jobUrl(report.jobId, `frames/${selected.frameNumber}/${side}.jpg`)}
                      alt={`${side === 'source' ? '原片' : '白模'} ${frameLabel(selected[side].frameNumber)}`} />
                  </figure>
                ))}
            </div>
          ) : <div className="review-empty">当前筛选下没有可显示的帧。请查看覆盖统计与报告中的未匹配记录。</div>}
        </div>
      </section>
      <details className="threshold-results">
        <summary>各二值阈值的告警分布</summary>
        <table><thead><tr><th>阈值</th><th>告警帧</th><th>有评分格的帧</th></tr></thead>
          <tbody>{report.byThreshold.map((item) => (
            <tr key={item.threshold}><td>{item.threshold}{item.threshold === report.config.primaryThreshold ? '（主）' : ''}</td>
              <td>{item.reviewFrames}</td><td>{item.scoredFrames}</td></tr>
          ))}</tbody>
        </table>
      </details>
    </>
  )
}

export function ReviewPage() {
  const [mode, setMode] = useState<InputMode>('stacked')
  const [media, setMedia] = useState<Partial<Record<Sample, Media>>>({})
  const [samples, setSamples] = useState<Sample[]>([])
  const [uploading, setUploading] = useState(false)
  const [split, setSplit] = useState<number | null>(null)
  const [running, setRunning] = useState(false)
  const [jobId, setJobId] = useState<string>()
  const [progress, setProgress] = useState<ReviewProgress>({})
  const [report, setReport] = useState<ReviewReport>()
  const [error, setError] = useState('')
  const [serviceError, setServiceError] = useState('')
  const source = media[mode === 'stacked' ? 'stacked' : 'source']
  const model = mode === 'dual' ? media.model : undefined
  const busy = uploading || running

  useEffect(() => {
    const controller = new AbortController()
    reviewRequest<{ samples: Sample[] }>(samplesUrl, { signal: controller.signal })
      .then((data) => setSamples(data.samples))
      .catch((cause) => { if (!controller.signal.aborted) setServiceError(errorText(cause)) })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!jobId) return
    const controller = new AbortController()
    let timer: number | undefined
    async function poll(id: string) {
      try {
        const job = await reviewRequest<ReviewJob>(jobUrl(id), { signal: controller.signal })
        if (controller.signal.aborted) return
        setProgress(job.progress)
        if (job.status === 'running') {
          timer = window.setTimeout(() => void poll(id), 500)
          return
        }
        if (job.report) setReport(job.report)
        if (job.error) setError(job.error)
      } catch (cause) {
        if (controller.signal.aborted) return
        setError(errorText(cause))
      }
      setRunning(false)
      setJobId(undefined)
    }
    void poll(jobId)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [jobId])

  async function loadMedia(key: Sample, file?: File) {
    setError('')
    setUploading(true)
    try {
      const entry = file
        ? await reviewRequest<Media>(mediaUrl, { method: 'PUT', headers: { 'X-File-Name': encodeURIComponent(file.name) }, body: file })
        : await reviewRequest<Media>(`${samplesUrl}/${key}`, { method: 'POST' })
      setReport(undefined)
      setMedia((current) => ({ ...current, [key]: entry }))
      if (key === 'stacked') setSplit(null)
      setServiceError('')
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setUploading(false)
    }
  }

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!source || busy) return
    setError('')
    try {
      const config = readConfig(event.currentTarget, mode)
      if (!config) return
      setRunning(true)
      setProgress({})
      setReport(undefined)
      const job = await reviewRequest<{ jobId: string }>(jobUrl(''), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId: source.id, modelId: model?.id, config }),
      })
      setJobId(job.jobId)
    } catch (cause) {
      setRunning(false)
      setError(errorText(cause))
    }
  }

  const estimatedProgress = progress.estimatedFrames && progress.frameNumber
    ? Math.min(99, Math.floor(progress.frameNumber * 100 / progress.estimatedFrames)) : undefined

  return (
    <main className="review-shell">
      <header className="review-header">
        <h1>白模视频审核</h1>
        <p>逐帧核对构图、位置和动作，定位需要人工复核的格子。</p>
      </header>
      {serviceError ? <p className="review-error" role="alert">{serviceError}</p> : null}
      <div className="review-layout">
        <aside className="review-controls">
          <form onSubmit={start}>
            <fieldset disabled={busy}>
              <legend>审核任务</legend>
              <div className="mode-picker" role="group" aria-label="输入模式">
                <button type="button" aria-pressed={mode === 'stacked'} onClick={() => { if (mode !== 'stacked') setReport(undefined); setMode('stacked') }}>上下合成</button>
                <button type="button" aria-pressed={mode === 'dual'} onClick={() => { if (mode !== 'dual') setReport(undefined); setMode('dual') }}>双文件</button>
              </div>
              <FileInput label={mode === 'stacked' ? '合成视频' : '原片视频'} media={source} disabled={busy}
                onFile={(file) => void loadMedia(mode === 'stacked' ? 'stacked' : 'source', file)} />
              {mode === 'dual' ? <FileInput label="白模视频" media={model} disabled={busy} onFile={(file) => void loadMedia('model', file)} /> : null}
              <div className="sample-actions">
                {samples.includes('stacked') && mode === 'stacked' ? <button type="button" onClick={() => void loadMedia('stacked')}>载入合成样片</button> : null}
                {mode === 'dual' && samples.includes('source') ? <button type="button" onClick={() => void loadMedia('source')}>载入原片样片</button> : null}
                {mode === 'dual' && samples.includes('model') ? <button type="button" onClick={() => void loadMedia('model')}>载入白模样片</button> : null}
              </div>
              <label className="review-field">格内告警（%）<input name="error" type="number" min="0.01" max="100" step="any" defaultValue="5" required /></label>
              <details className="advanced">
                <summary>高级设置</summary>
                <label className="review-field">二值阈值<input name="thresholds" defaultValue="40, 80, 120, 160, 200" required /></label>
                <label className="review-field">主阈值<input name="primary" type="number" min="0" max="255" defaultValue="120" required /></label>
                {mode === 'stacked' ? (
                  <label className="review-field">分割线 Y（px）
                    <input name="split" type="number" min="1" max={source ? source.height - 1 : undefined}
                      placeholder={source ? String(Math.floor(source.height / 2)) : '高度的一半'}
                      value={split ?? ''} onChange={(event) => setSplit(event.target.value === '' ? null : Number(event.target.value))} />
                  </label>
                ) : (
                  <label className="review-field">白模偏移（ms）<input name="offset" type="number" step="any" defaultValue="0" /></label>
                )}
                <label className="review-field">原片裁切<input name="sourceCrop" placeholder="x, y, 宽, 高" /></label>
                <label className="review-field">白模裁切<input name="modelCrop" placeholder="x, y, 宽, 高" /></label>
                <p>裁切坐标相对于各自画面左上角。</p>
              </details>
              <button className="review-button primary" type="submit" formNoValidate disabled={!source || (mode === 'dual' && !model) || busy}>
                {running ? '审核中' : uploading ? '载入素材中' : '开始审核'}
              </button>
            </fieldset>
          </form>
          {error ? <p className="review-error" role="alert">{error}</p> : null}
        </aside>
        <div className="review-main">
          {running ? (
            <section className="working" aria-live="polite">
              <h2>正在逐帧分析</h2>
              <progress aria-label="审核进度" max={100} value={estimatedProgress} />
              <p>{progress.frameNumber ? `原片 ${frameLabel(progress.frameNumber)} · 已分析 ${progress.analyzed ?? 0} 帧` : '正在解码并读取帧时间戳…'}</p>
            </section>
          ) : null}
          {report ? <FrameResults key={report.jobId} report={report} /> : (
            <section className="input-preview" aria-label="素材预览">
              <div className="input-preview-header"><h2>素材预览</h2><span>1920 × 804 · 40 px 网格</span></div>
              {source ? (
                <figure>
                  <figcaption>{mode === 'stacked' ? '合成片首帧' : '原片首帧'} <span>{source.name}</span></figcaption>
                  <div className="media-preview">
                    <img src={source.previewUrl} alt="原片素材首帧" />
                    {mode === 'stacked' ? <div className="split-guide" style={{ top: `${100 * (split ?? Math.floor(source.height / 2)) / source.height}%` }}>
                      <span>分割线 Y={split ?? Math.floor(source.height / 2)}</span>
                    </div> : null}
                  </div>
                </figure>
              ) : <div className="review-empty">选择视频后，可在这里核对画面和分割线。</div>}
              {model ? <figure><figcaption>白模首帧 <span>{model.name}</span></figcaption><img className="evidence-image" src={model.previewUrl} alt="白模素材首帧" /></figure> : null}
            </section>
          )}
        </div>
      </div>
    </main>
  )
}
