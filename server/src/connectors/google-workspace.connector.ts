import { ApiError } from '../utils/http'
import { googleOAuthService } from '../services/google-oauth.service'

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets'
const DOCS_API_BASE = 'https://docs.googleapis.com/v1/documents'
const DEFAULT_TIMEOUT_MS = 15_000

export type GoogleSheetCellUpdate = {
  range: string
  values: string[][]
}

export type GoogleConnectorDeps = {
  fetchFn?: typeof fetch
  getAccessToken?: (opts?: { forceRefresh?: boolean }) => Promise<string>
}

/**
 * Chuyển chữ cái cột Sheets (`A`..`ZZ`) sang chỉ số 0-based (`A` -> 0, `Z` -> 25, `AA` -> 26).
 */
export function columnLetterToIndex(letterRaw: string): number {
  const clean = letterRaw.trim().toUpperCase()
  if (!/^[A-Z]{1,2}$/.test(clean)) {
    throw new ApiError(400, `Cột Google Sheets không hợp lệ: "${letterRaw}" (chỉ hỗ trợ A..ZZ)`)
  }
  let idx = 0
  for (let i = 0; i < clean.length; i += 1) {
    idx = idx * 26 + (clean.charCodeAt(i) - 64)
  }
  return idx - 1
}

export function indexToColumnLetter(indexZeroBased: number): string {
  if (!Number.isInteger(indexZeroBased) || indexZeroBased < 0) {
    throw new ApiError(400, `Chỉ số cột không hợp lệ: ${indexZeroBased}`)
  }
  let n = indexZeroBased + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

export function formatSheetA1Cell(sheetTabName: string, columnLetter: string, rowNumberOneBased: number): string {
  const col = columnLetter.trim().toUpperCase()
  const needsQuotes = /[^A-Za-z0-9_]/.test(sheetTabName)
  const escapedTab = needsQuotes ? `'${sheetTabName.replace(/'/g, "''")}'` : sheetTabName
  return `${escapedTab}!${col}${rowNumberOneBased}`
}

async function googleAuthedFetch(
  url: string,
  init: RequestInit,
  deps: GoogleConnectorDeps = {},
): Promise<Response> {
  const fetchFn = deps.fetchFn ?? globalThis.fetch
  const getToken = deps.getAccessToken ?? ((opts) => googleOAuthService.getValidAccessToken(opts))

  const attempt = async (forceRefresh: boolean): Promise<Response> => {
    const token = await getToken({ forceRefresh })
    try {
      return await fetchFn(url, {
        ...init,
        headers: {
          ...(init.headers ?? {}),
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|fetch failed|TimeoutError|AbortError/i.test(msg)) {
        throw new ApiError(503, 'Không thể kết nối Google Workspace API khi đang ngoại tuyến.')
      }
      throw err
    }
  }

  let res = await attempt(false)
  if (res.status === 401) {
    res = await attempt(true)
  }
  return res
}

export async function readGoogleSheetValues(
  input: { spreadsheetId: string; range: string },
  deps: GoogleConnectorDeps = {},
): Promise<string[][]> {
  const url = `${SHEETS_API_BASE}/${encodeURIComponent(input.spreadsheetId)}/values/${encodeURIComponent(input.range)}`
  const res = await googleAuthedFetch(url, { method: 'GET' }, deps)
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
    throw new ApiError(
      res.status >= 400 && res.status < 600 ? res.status : 502,
      `Đọc Google Sheets thất bại: ${body.error?.message || `HTTP ${res.status}`}`,
    )
  }
  const data = (await res.json()) as { values?: unknown[][] }
  if (!Array.isArray(data.values)) return []
  return data.values.map((row) => (Array.isArray(row) ? row.map((cell) => (cell == null ? '' : String(cell))) : []))
}

/**
 * Ghi lô các ô cụ thể trên Google Sheets với `valueInputOption: 'RAW'` bắt buộc (chống Formula Injection).
 */
export async function batchUpdateGoogleSheetValues(
  input: { spreadsheetId: string; updates: GoogleSheetCellUpdate[] },
  deps: GoogleConnectorDeps = {},
): Promise<{ totalUpdatedCells: number }> {
  if (input.updates.length === 0) return { totalUpdatedCells: 0 }
  const url = `${SHEETS_API_BASE}/${encodeURIComponent(input.spreadsheetId)}/values:batchUpdate`
  const res = await googleAuthedFetch(
    url,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: input.updates.map((u) => ({
          range: u.range,
          majorDimension: 'ROWS',
          values: u.values,
        })),
      }),
    },
    deps,
  )
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
    throw new ApiError(
      res.status >= 400 && res.status < 600 ? res.status : 502,
      `Cập nhật Google Sheets thất bại: ${body.error?.message || `HTTP ${res.status}`}`,
    )
  }
  const data = (await res.json().catch(() => ({}))) as { totalUpdatedCells?: number }
  return { totalUpdatedCells: typeof data.totalUpdatedCells === 'number' ? data.totalUpdatedCells : input.updates.length }
}

export async function getGoogleDocumentJson(
  docId: string,
  deps: GoogleConnectorDeps = {},
): Promise<Record<string, unknown>> {
  const url = `${DOCS_API_BASE}/${encodeURIComponent(docId)}`
  const res = await googleAuthedFetch(url, { method: 'GET' }, deps)
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
    throw new ApiError(
      res.status >= 400 && res.status < 600 ? res.status : 502,
      `Đọc Google Docs thất bại: ${body.error?.message || `HTTP ${res.status}`}`,
    )
  }
  return (await res.json()) as Record<string, unknown>
}

export async function appendGoogleDocumentText(
  input: { docId: string; endIndex: number; text: string },
  deps: GoogleConnectorDeps = {},
): Promise<{ ok: true }> {
  const insertAt = Math.max(1, input.endIndex - 1)
  const url = `${DOCS_API_BASE}/${encodeURIComponent(input.docId)}:batchUpdate`
  const res = await googleAuthedFetch(
    url,
    {
      method: 'POST',
      body: JSON.stringify({
        requests: [
          {
            insertText: {
              location: { index: insertAt },
              text: input.text.startsWith('\n') ? input.text : `\n${input.text}`,
            },
          },
        ],
      }),
    },
    deps,
  )
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
    throw new ApiError(
      res.status >= 400 && res.status < 600 ? res.status : 502,
      `Ghi nhật ký Google Docs thất bại: ${body.error?.message || `HTTP ${res.status}`}`,
    )
  }
  return { ok: true }
}
