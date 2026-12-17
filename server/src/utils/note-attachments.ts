import path from 'node:path'
import { ApiError } from './http'

export const NOTE_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024

export const ALLOWED_ATTACHMENT_MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
} as const

export type AllowedAttachmentMime = keyof typeof ALLOWED_ATTACHMENT_MIME_TO_EXT

const EXT_TO_MIME: Record<string, AllowedAttachmentMime> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

const SAFE_NOTE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/
const SAFE_ATTACHMENT_FILENAME_RE = /^[a-zA-Z0-9_-]{1,64}-\d{10,16}(?:-[a-z0-9]{2,8})?\.(?:png|jpg|webp)$/

export type ParsedNoteAttachment = {
  mimeType: AllowedAttachmentMime
  ext: 'png' | 'jpg' | 'webp'
  buffer: Buffer
  safeNoteId: string
  alt: string
}

function normalizeMime(raw: string | undefined): AllowedAttachmentMime | null {
  if (!raw) return null
  const lower = raw.trim().toLowerCase().split(';')[0]?.trim() ?? ''
  if (lower === 'image/jpg') return 'image/jpeg'
  if (lower in ALLOWED_ATTACHMENT_MIME_TO_EXT) {
    return lower as AllowedAttachmentMime
  }
  return null
}

function matchesImageMagicBytes(mimeType: AllowedAttachmentMime, buffer: Buffer): boolean {
  if (buffer.length < 12) return false
  if (mimeType === 'image/png') {
    return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
  }
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    )
  }
  return false
}

export function sanitizeAttachmentNoteId(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return 'capture'
  const cleaned = trimmed.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
  if (!cleaned || !SAFE_NOTE_ID_RE.test(cleaned)) return 'capture'
  return cleaned
}

export function parseNoteAttachmentPayload(input: {
  noteId?: string | null
  mimeType?: string
  dataBase64: string
  alt?: string
}): ParsedNoteAttachment {
  const rawData = (input.dataBase64 ?? '').trim()
  if (!rawData) {
    throw new ApiError(400, 'Thiếu dữ liệu ảnh tải lên')
  }

  let detectedMime = normalizeMime(input.mimeType)
  let base64Body = rawData

  const dataUrlMatch = /^data:([^;,\s]+);base64,(.+)$/is.exec(rawData)
  if (dataUrlMatch) {
    const fromUrl = normalizeMime(dataUrlMatch[1])
    if (!fromUrl) {
      throw new ApiError(400, 'Định dạng ảnh không được hỗ trợ (chỉ nhận PNG, JPEG, WebP)')
    }
    if (detectedMime && detectedMime !== fromUrl) {
      throw new ApiError(400, 'MIME type không khớp với dữ liệu ảnh')
    }
    detectedMime = fromUrl
    base64Body = dataUrlMatch[2]!.trim()
  }

  if (!detectedMime) {
    throw new ApiError(400, 'Định dạng ảnh không được hỗ trợ (chỉ nhận image/png, image/jpeg, image/webp)')
  }

  const compactBase64 = base64Body.replace(/\s+/g, '')
  if (!compactBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compactBase64)) {
    throw new ApiError(400, 'Chuỗi base64 ảnh không hợp lệ')
  }

  // Fast pre-check before allocating oversized buffer
  const estimatedBytes = Math.floor((compactBase64.length * 3) / 4)
  if (estimatedBytes > NOTE_ATTACHMENT_MAX_BYTES + 16) {
    throw new ApiError(413, 'Ảnh vượt quá giới hạn tối đa 5MB')
  }

  const buffer = Buffer.from(compactBase64, 'base64')
  if (buffer.length === 0) {
    throw new ApiError(400, 'Dữ liệu ảnh trống')
  }
  if (buffer.length > NOTE_ATTACHMENT_MAX_BYTES) {
    throw new ApiError(413, 'Ảnh vượt quá giới hạn tối đa 5MB')
  }
  if (!matchesImageMagicBytes(detectedMime, buffer)) {
    throw new ApiError(400, 'Nội dung tệp không phải ảnh PNG/JPEG/WebP hợp lệ')
  }

  const ext = ALLOWED_ATTACHMENT_MIME_TO_EXT[detectedMime]
  const safeNoteId = sanitizeAttachmentNoteId(input.noteId)
  const rawAlt = (input.alt ?? '').replace(/[\r\n\[\]()]/g, ' ').trim().slice(0, 120)
  const alt = rawAlt || 'screenshot'

  return {
    mimeType: detectedMime,
    ext,
    buffer,
    safeNoteId,
    alt,
  }
}

export function buildAttachmentFilename(safeNoteId: string, ext: 'png' | 'jpg' | 'webp', timestampMs: number): string {
  const ts = Math.max(1_000_000_000, Math.floor(timestampMs))
  return `${sanitizeAttachmentNoteId(safeNoteId)}-${ts}.${ext}`
}

export function assertSafeAttachmentFilename(filename: string): { filename: string; mimeType: AllowedAttachmentMime } {
  const trimmed = (filename ?? '').trim()
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    !SAFE_ATTACHMENT_FILENAME_RE.test(trimmed)
  ) {
    throw new ApiError(400, 'Tên tệp ảnh đính kèm không hợp lệ')
  }
  const ext = path.extname(trimmed).slice(1).toLowerCase()
  const mimeType = EXT_TO_MIME[ext]
  if (!mimeType) {
    throw new ApiError(400, 'Định dạng ảnh đính kèm không hợp lệ')
  }
  return { filename: trimmed, mimeType }
}

export function resolveSafeAttachmentAbsPath(attachmentsRoot: string, filename: string): string {
  const { filename: safeName } = assertSafeAttachmentFilename(filename)
  const root = path.resolve(attachmentsRoot)
  const abs = path.resolve(root, safeName)
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`
  if (!abs.toLowerCase().startsWith(prefix.toLowerCase())) {
    throw new ApiError(400, 'Đường dẫn ảnh đính kèm không hợp lệ')
  }
  return abs
}
