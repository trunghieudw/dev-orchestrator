import crypto from 'node:crypto'

export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
export const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke'
export const GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo'

export const GOOGLE_DOCUMENT_RW_SCOPE = 'https://www.googleapis.com/auth/documents'
export const GOOGLE_DOCUMENT_RO_SCOPE = 'https://www.googleapis.com/auth/documents.readonly'
export const GOOGLE_SHEETS_RW_SCOPE = 'https://www.googleapis.com/auth/spreadsheets'

export const DEFAULT_GOOGLE_BRIDGE_SCOPES = [
  'openid',
  'email',
  GOOGLE_SHEETS_RW_SCOPE,
  GOOGLE_DOCUMENT_RW_SCOPE,
] as const

export function resolveGoogleBridgeScopes(appendProgressLog = true): string[] {
  return [
    'openid',
    'email',
    GOOGLE_SHEETS_RW_SCOPE,
    appendProgressLog ? GOOGLE_DOCUMENT_RW_SCOPE : GOOGLE_DOCUMENT_RO_SCOPE,
  ]
}

const TESTING_TOKEN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

function toBase64Url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

/**
 * RFC 7636 PKCE `code_verifier` (43..128 ký tự URL-safe).
 * 48 random bytes -> 64 ký tự base64url.
 */
export function generateCodeVerifier(byteLength = 48): string {
  const clamped = Math.min(96, Math.max(32, byteLength))
  return toBase64Url(crypto.randomBytes(clamped))
}

/**
 * RFC 7636 `S256` challenge: BASE64URL(SHA256(ASCII(code_verifier))).
 */
export function computeCodeChallengeS256(codeVerifier: string): string {
  if (typeof codeVerifier !== 'string' || codeVerifier.length < 43 || codeVerifier.length > 128) {
    throw new Error('PKCE code_verifier phải dài từ 43 đến 128 ký tự theo RFC 7636')
  }
  const digest = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest()
  return toBase64Url(digest)
}

export function generateState(byteLength = 24): string {
  return toBase64Url(crypto.randomBytes(Math.max(16, byteLength)))
}

export function verifyOAuthState(expectedState: string, actualState: string | null | undefined): boolean {
  if (!expectedState || !actualState) return false
  const left = Buffer.from(expectedState, 'utf8')
  const right = Buffer.from(actualState, 'utf8')
  if (left.length !== right.length) return false
  return crypto.timingSafeEqual(left, right)
}

export type BuildGoogleAuthUrlInput = {
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
  scopes?: readonly string[]
}

/**
 * Xây URL ủy quyền Google OAuth 2.0 Desktop (PKCE S256).
 * Bắt buộc `redirectUri` chỉ trỏ về loopback `http://127.0.0.1:<port>/...`.
 */
export function buildGoogleAuthUrl(input: BuildGoogleAuthUrlInput): string {
  const clientId = input.clientId.trim()
  if (!clientId) {
    throw new Error('Thiếu GOOGLE_OAUTH_CLIENT_ID')
  }
  let parsedRedirect: URL
  try {
    parsedRedirect = new URL(input.redirectUri)
  } catch {
    throw new Error('redirectUri không hợp lệ')
  }
  if (parsedRedirect.protocol !== 'http:' || parsedRedirect.hostname !== '127.0.0.1' || !parsedRedirect.port) {
    throw new Error('redirectUri của Desktop PKCE bắt buộc dùng http://127.0.0.1:<ephemeral-port>')
  }

  const scopes = input.scopes && input.scopes.length > 0 ? input.scopes : DEFAULT_GOOGLE_BRIDGE_SCOPES
  const url = new URL(GOOGLE_AUTH_ENDPOINT)
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', scopes.join(' '))
  url.searchParams.set('state', input.state)
  url.searchParams.set('code_challenge', input.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('access_type', 'offline')
  url.searchParams.set('prompt', 'consent')
  return url.toString()
}

export type TestingTokenExpiryCheck = {
  expired: boolean
  warningSoon: boolean
  daysElapsed: number | null
  remainingHours: number | null
}

/**
 * Google Cloud OAuth Consent Screen ở chế độ "Testing" tự hủy refresh_token sau 7 ngày.
 * Cảnh báo sớm khi còn <= `warnThresholdHours` (mặc định 36h) hoặc đã quá 7 ngày.
 */
export function isTestingRefreshTokenLikelyExpired(
  connectedAtIso: string | null | undefined,
  nowMs: number = Date.now(),
  warnThresholdHours = 36,
): TestingTokenExpiryCheck {
  if (!connectedAtIso) {
    return { expired: false, warningSoon: false, daysElapsed: null, remainingHours: null }
  }
  const connectedMs = Date.parse(connectedAtIso)
  if (!Number.isFinite(connectedMs)) {
    return { expired: false, warningSoon: false, daysElapsed: null, remainingHours: null }
  }
  const elapsedMs = Math.max(0, nowMs - connectedMs)
  const remainingMs = TESTING_TOKEN_MAX_AGE_MS - elapsedMs
  const daysElapsed = Math.round((elapsedMs / (24 * 60 * 60 * 1000)) * 10) / 10
  const remainingHours = Math.round((remainingMs / (60 * 60 * 1000)) * 10) / 10

  if (remainingMs <= 0) {
    return { expired: true, warningSoon: true, daysElapsed, remainingHours: 0 }
  }
  return {
    expired: false,
    warningSoon: remainingHours <= warnThresholdHours,
    daysElapsed,
    remainingHours,
  }
}
