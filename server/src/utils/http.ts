import https from 'node:https'
import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios'

export class ApiError extends Error {
  status: number
  detail: unknown

  constructor(status: number, message: string, detail?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail ?? null
  }
}

export function redactSecrets(text: string, extraSecrets: string[] = []): string {
  if (!text) return ''
  const secrets = [process.env.JIRA_PAT, process.env.CONFLUENCE_PAT, process.env.POSTMAN_API_KEY, process.env.GITLAB_PAT, ...extraSecrets]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter((value) => value.length > 0)
    .sort((a, b) => b.length - a.length)
  let out = text
  for (const secret of secrets) {
    out = out.split(secret).join('[redacted]')
  }
  return out
}

export function createPatClient(baseURL: string, pat: string, allowSelfSignedSsl: boolean): AxiosInstance {
  const config: AxiosRequestConfig = {
    baseURL,
    timeout: 30000,
    headers: {
      Authorization: `Bearer ${pat}`,
      Accept: 'application/json',
    },
    validateStatus: () => true,
  }
  if (allowSelfSignedSsl) {
    config.httpsAgent = new https.Agent({ rejectUnauthorized: false })
  }
  return axios.create(config)
}

export function createGitLabPatClient(baseURL: string, pat: string, allowSelfSignedSsl: boolean): AxiosInstance {
  const config: AxiosRequestConfig = {
    baseURL: baseURL.replace(/\/+$/, ''),
    timeout: 30000,
    headers: {
      'PRIVATE-TOKEN': pat,
      Accept: 'application/json',
    },
    validateStatus: () => true,
  }
  if (allowSelfSignedSsl) {
    config.httpsAgent = new https.Agent({ rejectUnauthorized: false })
  }
  return axios.create(config)
}

export function axiosFailure(status: number, data: unknown, code?: string, extraSecrets: string[] = []): ApiError {
  let error = 'Lỗi gọi API'
  if (status === 401) error = 'PAT không hợp lệ hoặc đã hết hạn'
  else if (status === 403) error = 'PAT không đủ quyền'
  else if (status === 404) error = 'Không tìm thấy tài nguyên'
  else if (code === 'ECONNREFUSED') error = 'Không kết nối được máy chủ (ECONNREFUSED)'
  else if (code === 'ENOTFOUND') error = 'Không phân giải được host'
  else if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') error = 'Hết thời gian chờ kết nối'
  else if (code && /CERT|UNABLE_TO_VERIFY|SELF_SIGNED/i.test(code)) {
    error = 'Lỗi chứng chỉ SSL. Kiểm tra ALLOW_SELF_SIGNED_SSL'
  }

  let detail = ''
  if (data == null) detail = ''
  else if (typeof data === 'string') detail = data
  else {
    try {
      detail = JSON.stringify(data) ?? ''
    } catch {
      detail = String(data)
    }
  }
  return new ApiError(status || 502, error, redactSecrets(detail, extraSecrets).slice(0, 4000))
}
