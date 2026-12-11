const base = '/api/review'

export function jobUrl(id: string, artifact?: string) {
  return `${base}/jobs${id ? `/${id}` : ''}${artifact ? `/${artifact}` : ''}`
}

export async function reviewRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) {
    throw new Error(data?.error ?? '无法连接本地审核服务，请确认分析服务已启动。')
  }
  return data as T
}

export const mediaUrl = `${base}/media`
export const samplesUrl = `${base}/samples`
