import { ApiError, axiosFailure, createPatClient } from '../utils/http'
import { htmlToMarkdown } from '../utils/markdown'
import { getConfig } from '../config'

export type ConfluencePage = {
  pageId: string
  title: string
  markdown: string
  url: string
  spaceKey: string | null
}

type ContentBody = {
  id?: string | number
  title?: string
  body?: {
    export_view?: { value?: string }
    view?: { value?: string }
    storage?: { value?: string }
  }
  space?: { key?: string }
}

/** Tách pageId từ 2 dạng URL Confluence Data Center, hoặc từ id thuần. */
export function extractConfluencePageId(input: string): string | null {
  const raw = input.trim()
  if (/^\d+$/.test(raw)) return raw
  const fromQuery = raw.match(/[?&]pageId=(\d+)/i)
  if (fromQuery?.[1]) return fromQuery[1]
  const fromSpaces = raw.match(/\/spaces\/[^/?#]+\/pages\/(\d+)/i)
  if (fromSpaces?.[1]) return fromSpaces[1]
  return null
}

export function parseDisplayUrl(input: string): { spaceKey: string; title: string } | null {
  const match = input.trim().match(/\/display\/([^/?#]+)\/([^?#]+)/i)
  if (!match?.[1] || !match[2]) return null
  let title = match[2]
  try {
    title = decodeURIComponent(title.replace(/\+/g, ' '))
  } catch {
    title = title.replace(/\+/g, ' ')
  }
  let spaceKey = match[1]
  try {
    spaceKey = decodeURIComponent(spaceKey)
  } catch {
    /* keep raw */
  }
  if (!title.trim() || !spaceKey.trim()) return null
  return { spaceKey, title }
}

function assertConfluenceHost(input: string): void {
  if (/^\d+$/.test(input.trim())) return
  const { confluenceBaseUrl } = getConfig()
  let host = ''
  try {
    host = new URL(input).host
  } catch {
    throw new ApiError(400, 'URL Confluence không hợp lệ')
  }
  const expected = new URL(confluenceBaseUrl).host
  if (host.toLowerCase() !== expected.toLowerCase()) {
    throw new ApiError(400, `URL phải thuộc ${expected}`)
  }
}

function client() {
  const config = getConfig()
  if (!config.confluencePat) {
    throw new ApiError(
      503,
      'Thiếu CONFLUENCE_PAT',
      'Tạo file .env từ .env.example và dán Personal Access Token của Confluence.',
    )
  }
  return createPatClient(config.confluenceBaseUrl, config.confluencePat, config.allowSelfSignedSsl)
}

function pageUrl(pageId: string): string {
  const { confluenceBaseUrl } = getConfig()
  return `${confluenceBaseUrl}/pages/viewpage.action?pageId=${pageId}`
}

function pickHtml(body: ContentBody['body']): { html: string; source: string } | null {
  if (body?.export_view?.value) return { html: body.export_view.value, source: 'export_view' }
  if (body?.view?.value) return { html: body.view.value, source: 'view' }
  if (body?.storage?.value) return { html: body.storage.value, source: 'storage' }
  return null
}

function toPage(content: ContentBody, fallbackUrl: string): ConfluencePage {
  const pageId = String(content.id ?? extractConfluencePageId(fallbackUrl) ?? '')
  if (!pageId) {
    throw new ApiError(404, 'Không tìm thấy page Confluence', fallbackUrl)
  }
  const picked = pickHtml(content.body)
  if (!picked) {
    throw new ApiError(404, 'Trang Confluence không có nội dung export_view', pageId)
  }
  return {
    pageId,
    title: content.title || `Page ${pageId}`,
    markdown: htmlToMarkdown(picked.html),
    url: fallbackUrl.startsWith('http') ? fallbackUrl : pageUrl(pageId),
    spaceKey: content.space?.key ?? null,
  }
}

async function getById(pageId: string, fallbackUrl: string): Promise<ConfluencePage> {
  const res = await client().get<ContentBody>(`/rest/api/content/${encodeURIComponent(pageId)}`, {
    params: { expand: 'body.export_view,title,version,space' },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  return toPage(res.data, fallbackUrl || pageUrl(pageId))
}

async function getByTitle(spaceKey: string, title: string, fallbackUrl: string): Promise<ConfluencePage> {
  const res = await client().get<{ results?: ContentBody[] }>('/rest/api/content', {
    params: {
      spaceKey,
      title,
      expand: 'body.export_view,title,version,space',
    },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  const results = res.data.results ?? []
  const exact = results.find((item) => item.title === title) ?? results[0]
  if (!exact) {
    throw new ApiError(404, 'Không tìm thấy trang Confluence theo title', `${spaceKey}/${title}`)
  }
  return toPage(exact, fallbackUrl)
}

export type ConfluenceSelfInfo = {
  displayName: string
  username: string | null
}

export async function probeConfluencePat(options: {
  baseUrl: string
  pat: string
  allowSelfSignedSsl: boolean
}): Promise<ConfluenceSelfInfo> {
  const cleanUrl = options.baseUrl.trim().replace(/\/+$/, '')
  const cleanPat = options.pat.trim()
  if (!cleanUrl) throw new ApiError(400, 'Thiếu Confluence Base URL')
  if (!cleanPat) throw new ApiError(400, 'Thiếu CONFLUENCE_PAT')

  let res
  try {
    res = await createPatClient(cleanUrl, cleanPat, options.allowSelfSignedSsl).get<{
      type?: string
      displayName?: string
      username?: string
    }>('/rest/api/user/current')
  } catch (error) {
    const err = error as { code?: string; response?: { status?: number; data?: unknown }; message?: string }
    throw axiosFailure(err.response?.status ?? 502, err.response?.data ?? err.message ?? 'Không kết nối được Confluence', err.code, [cleanPat])
  }

  if (res.status >= 400) throw axiosFailure(res.status, res.data, undefined, [cleanPat])
  if (typeof res.data === 'string' && /<html|<!doctype/i.test(res.data)) {
    throw new ApiError(502, 'Confluence trả về trang HTML đăng nhập thay vì JSON — kiểm tra lại URL hoặc PAT')
  }
  if (!res.data || typeof res.data !== 'object') {
    throw new ApiError(502, 'Phản hồi từ Confluence không hợp lệ')
  }
  if (res.data.type === 'anonymous' || (!res.data.username && !res.data.displayName)) {
    throw new ApiError(401, 'PAT Confluence không hợp lệ hoặc đang ở phiên ẩn danh')
  }
  return {
    displayName: res.data.displayName || res.data.username || 'Confluence',
    username: res.data.username ?? null,
  }
}

export async function testConnection(): Promise<ConfluenceSelfInfo> {
  const config = getConfig()
  if (!config.confluencePat) {
    throw new ApiError(
      503,
      'Thiếu CONFLUENCE_PAT',
      'Thiết lập CONFLUENCE_PAT trong Cài đặt kết nối hoặc file .env.',
    )
  }
  return probeConfluencePat({
    baseUrl: config.confluenceBaseUrl,
    pat: config.confluencePat,
    allowSelfSignedSsl: config.allowSelfSignedSsl,
  })
}

export async function fetchPageAsMarkdown(urlOrPageId: string): Promise<ConfluencePage> {
  const input = urlOrPageId.trim()
  if (!input) throw new ApiError(400, 'Thiếu URL Confluence')
  assertConfluenceHost(input)

  const pageId = extractConfluencePageId(input)
  if (pageId) return getById(pageId, /^\d+$/.test(input) ? pageUrl(pageId) : input)

  const display = parseDisplayUrl(input)
  if (display) return getByTitle(display.spaceKey, display.title, input)

  throw new ApiError(
    400,
    'Không tách được pageId từ URL',
    'Hỗ trợ /pages/viewpage.action?pageId=, /spaces/{key}/pages/{id} hoặc /display/{space}/{title}.',
  )
}
