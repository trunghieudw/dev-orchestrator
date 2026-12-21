const JIRA_ATTACHMENT_PATH_RE = /^\/api\/jira\/attachments\/[A-Za-z0-9_-]+\/content(?:\?thumb=(?:1|true))?$/
const VERIFICATION_ASSET_PATH_RE =
  /^\/api\/task-pack\/verification-asset\?folderKey=[A-Za-z0-9-]+&file=[A-Za-z0-9._-]+\.(?:png|jpe?g|webp)$/i
const RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i

/**
 * Validates and normalizes an external URL, permitting strictly `http:` and `https:`.
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, and malformed URLs.
 */
export function toSafeHttpUrl(rawUrl?: string | null): string | undefined {
  if (typeof rawUrl !== 'string') return undefined
  const trimmed = rawUrl.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined
    }
    return parsed.href
  } catch {
    return undefined
  }
}

/**
 * Validates image sources used in preview/lightbox surfaces:
 * allows `http(s):`, local Jira attachment / verification screenshot proxy paths, and raster `data:image/*` (excluding SVG).
 */
export function toSafeImageSrc(rawUrl?: string | null): string | undefined {
  if (typeof rawUrl !== 'string') return undefined
  const trimmed = rawUrl.trim()
  if (!trimmed) return undefined
  const httpUrl = toSafeHttpUrl(trimmed)
  if (httpUrl) return httpUrl
  if (JIRA_ATTACHMENT_PATH_RE.test(trimmed)) return trimmed
  if (VERIFICATION_ASSET_PATH_RE.test(trimmed)) return trimmed
  if (RASTER_DATA_IMAGE_RE.test(trimmed)) return trimmed
  return undefined
}
