import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { ApiError } from '../utils/http'
import {
  buildGoogleAuthUrl,
  computeCodeChallengeS256,
  DEFAULT_GOOGLE_BRIDGE_SCOPES,
  generateCodeVerifier,
  generateState,
  GOOGLE_REVOKE_ENDPOINT,
  GOOGLE_TOKEN_ENDPOINT,
  GOOGLE_USERINFO_ENDPOINT,
  isTestingRefreshTokenLikelyExpired,
  resolveGoogleBridgeScopes,
  verifyOAuthState,
  type TestingTokenExpiryCheck,
} from '../utils/oauth-pkce'
import {
  readGoogleBridgeConfig,
  resolveEffectiveGoogleOAuthCredentials,
  updateGoogleAuthMeta,
} from './google-bridge-config.service'

export type GoogleVaultMode = 'dpapi' | 'session_memory_only' | 'unavailable'

export type StoredGoogleTokens = {
  schemaVersion: 1
  accessToken: string
  refreshToken: string | null
  expiresAt: string | null
  connectedAt: string
  email: string | null
  scopes: string[]
}

export type GoogleOAuthPublicStatus = {
  connected: boolean
  email: string | null
  scopes: string[]
  connectedAt: string | null
  expiresAt: string | null
  needsReconnect: boolean
  appModeHint: 'testing' | 'production'
  vaultMode: GoogleVaultMode
  testingTokenCheck: TestingTokenExpiryCheck
  clientIdConfigured: boolean
  pendingAuthInProgress: boolean
}

export type GoogleVaultBrokerAdapter = {
  mode: () => Promise<GoogleVaultMode>
  read: () => Promise<StoredGoogleTokens | null>
  write: (tokens: StoredGoogleTokens) => Promise<void>
  clear: () => Promise<void>
}

type ElectronParentPort = {
  postMessage: (message: unknown) => void
  on: (event: 'message', listener: (messageEvent: { data?: unknown }) => void) => void
  off?: (event: 'message', listener: (messageEvent: { data?: unknown }) => void) => void
  removeListener?: (event: 'message', listener: (messageEvent: { data?: unknown }) => void) => void
}

function getElectronParentPort(): ElectronParentPort | null {
  const proc = process as unknown as { parentPort?: ElectronParentPort }
  if (
    process.env.DEV_ORCHESTRATOR_RUNTIME === 'desktop' &&
    proc.parentPort &&
    typeof proc.parentPort.postMessage === 'function' &&
    typeof proc.parentPort.on === 'function'
  ) {
    return proc.parentPort
  }
  return null
}

function invokeParentPortVault<T>(
  port: ElectronParentPort,
  action: 'status' | 'read' | 'write' | 'clear',
  payload?: unknown,
  timeoutMs = 3500,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const requestId = crypto.randomUUID()
    const cleanup = (listener: (ev: { data?: unknown }) => void, timer: ReturnType<typeof setTimeout>) => {
      clearTimeout(timer)
      if (typeof port.off === 'function') port.off('message', listener)
      else if (typeof port.removeListener === 'function') port.removeListener('message', listener)
    }
    const listener = (ev: { data?: unknown }) => {
      const raw = (ev && typeof ev === 'object' && 'data' in ev ? ev.data : ev) as {
        type?: string
        requestId?: string
        ok?: boolean
        data?: T
        error?: string
        code?: string
      }
      if (!raw || raw.type !== 'google-vault:res' || raw.requestId !== requestId) return
      cleanup(listener, timer)
      if (raw.ok) {
        resolve(raw.data as T)
      } else {
        const err = new ApiError(
          raw.code === 'VAULT_ENCRYPTION_UNAVAILABLE' ? 503 : 500,
          raw.error || 'Lỗi truy cập Google OAuth Vault',
          { code: raw.code ?? 'VAULT_ERROR' },
        )
        reject(err)
      }
    }
    const timer = setTimeout(() => {
      cleanup(listener, timer)
      reject(new ApiError(504, 'Quá thời gian chờ phản hồi từ Desktop Token Vault'))
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    port.on('message', listener)
    port.postMessage({
      type: 'google-vault:req',
      requestId,
      action,
      payload,
    })
  })
}

let sessionMemoryTokens: StoredGoogleTokens | null = null

function createDefaultVaultAdapter(): GoogleVaultBrokerAdapter {
  return {
    mode: async () => {
      const port = getElectronParentPort()
      if (!port) return 'session_memory_only'
      try {
        const status = await invokeParentPortVault<{ encryptionAvailable: boolean }>(port, 'status')
        return status.encryptionAvailable ? 'dpapi' : 'unavailable'
      } catch {
        return 'unavailable'
      }
    },
    read: async () => {
      const port = getElectronParentPort()
      if (!port) return sessionMemoryTokens
      return invokeParentPortVault<StoredGoogleTokens | null>(port, 'read')
    },
    write: async (tokens: StoredGoogleTokens) => {
      const port = getElectronParentPort()
      if (!port) {
        sessionMemoryTokens = { ...tokens }
        return
      }
      await invokeParentPortVault(port, 'write', tokens)
    },
    clear: async () => {
      sessionMemoryTokens = null
      const port = getElectronParentPort()
      if (!port) return
      await invokeParentPortVault(port, 'clear').catch(() => undefined)
    },
  }
}

export type GoogleOAuthServiceDeps = {
  fetchFn: typeof fetch
  vault: GoogleVaultBrokerAdapter
  now: () => number
  homeDirOverride?: string
}

function isOfflineNetworkError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message} ${(err as { cause?: unknown }).cause ?? ''}` : String(err)
  return /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|fetch failed|TimeoutError|AbortError/i.test(msg)
}

function buildCallbackHtml(ok: boolean, title: string, detail: string): string {
  const badgeColor = ok ? '#166534' : '#991B1B'
  const badgeBg = ok ? '#DCFCE7' : '#FEE2E2'
  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Dev Orchestrator — Google OAuth</title>
  <style>
    :root { color-scheme: light dark; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; display: grid; place-items: center; min-height: 100vh; background: #fafafa; color: #111; }
    @media (prefers-color-scheme: dark) { body { background: #09090b; color: #f4f4f5; } .card { background: #18181b !important; border-color: #27272a !important; } }
    .card { max-width: 440px; padding: 28px; border-radius: 16px; background: #fff; border: 1px solid #e4e4e7; box-shadow: 0 4px 20px rgba(0,0,0,0.06); }
    .pill { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; color: ${badgeColor}; background: ${badgeBg}; margin-bottom: 12px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 13.5px; line-height: 1.55; opacity: 0.82; margin: 0; }
  </style>
</head>
<body>
  <div class="card">
    <span class="pill">${ok ? 'Đã kết nối' : 'Kết nối thất bại'}</span>
    <h1>${title}</h1>
    <p>${detail}</p>
  </div>
</body>
</html>`
}

export class GoogleOAuthService {
  private readonly deps: GoogleOAuthServiceDeps
  private ramCache: StoredGoogleTokens | null = null
  private pendingServer: http.Server | null = null
  private pendingTimeout: ReturnType<typeof setTimeout> | null = null
  private refreshInFlight: Promise<string> | null = null

  constructor(depsOverride?: Partial<GoogleOAuthServiceDeps>) {
    this.deps = {
      fetchFn: globalThis.fetch,
      vault: createDefaultVaultAdapter(),
      now: () => Date.now(),
      ...depsOverride,
    }
  }

  clearInMemoryState(): void {
    this.ramCache = null
    sessionMemoryTokens = null
    this.stopPendingCallbackServer(true)
  }

  stopPendingCallbackServer(forceCloseConnections = false): void {
    if (this.pendingTimeout) {
      clearTimeout(this.pendingTimeout)
      this.pendingTimeout = null
    }
    const server = this.pendingServer
    this.pendingServer = null
    if (server) {
      try {
        if (forceCloseConnections && typeof server.closeAllConnections === 'function') {
          server.closeAllConnections()
        } else if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections()
        }
      } catch {
        // Ignore socket teardown error
      }
      try {
        server.close()
      } catch {
        // Ignore close error
      }
    }
  }

  async getAuthStatus(): Promise<GoogleOAuthPublicStatus> {
    const cfg = readGoogleBridgeConfig(this.deps.homeDirOverride)
    const creds = resolveEffectiveGoogleOAuthCredentials(cfg)
    const vaultMode = await this.deps.vault.mode()

    let stored: StoredGoogleTokens | null = this.ramCache
    if (!stored && vaultMode !== 'unavailable') {
      stored = await this.deps.vault.read().catch(() => null)
      if (stored) this.ramCache = stored
    }

    const connectedAt = stored?.connectedAt ?? cfg.authMeta.connectedAt
    const expiresAt = stored?.expiresAt ?? cfg.authMeta.expiresAt
    const email = stored?.email ?? cfg.authMeta.email
    const scopes = stored?.scopes?.length ? stored.scopes : cfg.authMeta.scopes
    const connected = Boolean(stored?.accessToken) && !cfg.authMeta.needsReconnect
    const testingCheck =
      cfg.appModeHint === 'testing'
        ? isTestingRefreshTokenLikelyExpired(connectedAt, this.deps.now())
        : { expired: false, warningSoon: false, daysElapsed: null, remainingHours: null }

    return {
      connected,
      email,
      scopes,
      connectedAt,
      expiresAt,
      needsReconnect: cfg.authMeta.needsReconnect || Boolean(!stored && cfg.authMeta.connectedAt),
      appModeHint: cfg.appModeHint,
      vaultMode,
      testingTokenCheck: testingCheck,
      clientIdConfigured: Boolean(creds.clientId),
      pendingAuthInProgress: Boolean(this.pendingServer),
    }
  }

  async startInteractiveOAuth(opts?: {
    scopes?: readonly string[]
    timeoutMs?: number
  }): Promise<{
    authUrl: string
    redirectUri: string
    expiresInSec: number
    vaultMode: GoogleVaultMode
  }> {
    const cfg = readGoogleBridgeConfig(this.deps.homeDirOverride)
    const creds = resolveEffectiveGoogleOAuthCredentials(cfg)
    if (!creds.clientId) {
      throw new ApiError(
        400,
        'Chưa cấu hình Google OAuth Client ID. Vui lòng nhập Client ID loại Desktop App trong Cài đặt → Google Bridge.',
      )
    }

    const vaultMode = await this.deps.vault.mode()
    if (vaultMode === 'unavailable') {
      throw new ApiError(
        503,
        'DPAPI safeStorage không khả dụng trên máy này; hệ thống từ chối lưu OAuth token dạng rõ (fail-closed).',
        { code: 'VAULT_ENCRYPTION_UNAVAILABLE' },
      )
    }

    this.stopPendingCallbackServer(true)

    const codeVerifier = generateCodeVerifier()
    const codeChallenge = computeCodeChallengeS256(codeVerifier)
    const expectedState = generateState()
    const scopes =
      opts?.scopes && opts.scopes.length > 0
        ? [...opts.scopes]
        : resolveGoogleBridgeScopes(cfg.docs.appendProgressLog)
    const timeoutMs = opts?.timeoutMs ?? 120_000

    const server = http.createServer((req, res) => {
      void this.handleLoopbackCallback(req, res, {
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        codeVerifier,
        expectedState,
        scopes,
        redirectUri: `http://127.0.0.1:${(server.address() as AddressInfo | null)?.port ?? 0}/oauth2/callback`,
      })
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    server.on('error', () => {
      this.stopPendingCallbackServer(true)
    })

    const address = server.address() as AddressInfo
    const redirectUri = `http://127.0.0.1:${address.port}/oauth2/callback`
    const authUrl = buildGoogleAuthUrl({
      clientId: creds.clientId,
      redirectUri,
      state: expectedState,
      codeChallenge,
      scopes,
    })

    this.pendingServer = server
    this.pendingTimeout = setTimeout(() => {
      this.stopPendingCallbackServer(true)
    }, timeoutMs)
    if (typeof this.pendingTimeout.unref === 'function') {
      this.pendingTimeout.unref()
    }

    return {
      authUrl,
      redirectUri,
      expiresInSec: Math.round(timeoutMs / 1000),
      vaultMode,
    }
  }

  private async handleLoopbackCallback(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    ctx: {
      clientId: string
      clientSecret: string
      codeVerifier: string
      expectedState: string
      scopes: string[]
      redirectUri: string
    },
  ): Promise<void> {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (reqUrl.pathname !== '/oauth2/callback') {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        Connection: 'close',
      })
      res.end('Not Found')
      return
    }

    try {
      const oauthError = reqUrl.searchParams.get('error')
      const actualState = reqUrl.searchParams.get('state')
      const code = reqUrl.searchParams.get('code')

      if (oauthError) {
        res.writeHead(400, {
          'Content-Type': 'text/html; charset=utf-8',
          Connection: 'close',
        })
        res.end(buildCallbackHtml(false, 'Ủy quyền Google bị từ chối', `Google trả về lỗi: ${oauthError}.`))
        return
      }

      if (!verifyOAuthState(ctx.expectedState, actualState) || !code) {
        res.writeHead(400, {
          'Content-Type': 'text/html; charset=utf-8',
          Connection: 'close',
        })
        res.end(buildCallbackHtml(false, 'State OAuth không hợp lệ', 'Yêu cầu callback không khớp phiên PKCE hiện tại.'))
        return
      }

      await this.exchangeAuthorizationCode({
        code,
        clientId: ctx.clientId,
        clientSecret: ctx.clientSecret,
        codeVerifier: ctx.codeVerifier,
        redirectUri: ctx.redirectUri,
        fallbackScopes: ctx.scopes,
      })

      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        Connection: 'close',
      })
      res.end(
        buildCallbackHtml(
          true,
          'Đã kết nối Google Workspace với Dev Orchestrator',
          'Bạn có thể đóng tab trình duyệt này và quay lại cửa sổ ứng dụng.',
        ),
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể trao đổi mã ủy quyền OAuth.'
      res.writeHead(500, {
        'Content-Type': 'text/html; charset=utf-8',
        Connection: 'close',
      })
      res.end(buildCallbackHtml(false, 'Lỗi trao đổi OAuth Token', msg))
    } finally {
      this.stopPendingCallbackServer(false)
    }
  }

  async exchangeAuthorizationCode(input: {
    code: string
    clientId: string
    clientSecret?: string
    codeVerifier: string
    redirectUri: string
    fallbackScopes?: string[]
  }): Promise<GoogleOAuthPublicStatus> {
    const params = new URLSearchParams({
      client_id: input.clientId,
      code: input.code,
      code_verifier: input.codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: input.redirectUri,
    })
    if (input.clientSecret?.trim()) {
      params.set('client_secret', input.clientSecret.trim())
    }

    let tokenRes: Response
    try {
      tokenRes = await this.deps.fetchFn(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (err) {
      if (isOfflineNetworkError(err)) {
        throw new ApiError(503, 'Không thể kết nối máy chủ Google OAuth khi đang ngoại tuyến.')
      }
      throw err
    }

    const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
      scope?: string
      error?: string
      error_description?: string
    }
    if (!tokenRes.ok || !tokenJson.access_token) {
      throw new ApiError(
        400,
        `Trao đổi Google OAuth token thất bại: ${tokenJson.error_description || tokenJson.error || `HTTP ${tokenRes.status}`}`,
      )
    }

    const nowIso = new Date(this.deps.now()).toISOString()
    const expiresAt =
      typeof tokenJson.expires_in === 'number' && tokenJson.expires_in > 0
        ? new Date(this.deps.now() + tokenJson.expires_in * 1000).toISOString()
        : null
    const scopes = tokenJson.scope
      ? tokenJson.scope.split(/\s+/).filter(Boolean)
      : input.fallbackScopes ?? [...DEFAULT_GOOGLE_BRIDGE_SCOPES]

    let email: string | null = null
    try {
      const infoRes = await this.deps.fetchFn(GOOGLE_USERINFO_ENDPOINT, {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
        signal: AbortSignal.timeout(6000),
      })
      if (infoRes.ok) {
        const info = (await infoRes.json()) as { email?: string }
        if (typeof info.email === 'string' && info.email.trim()) {
          email = info.email.trim()
        }
      }
    } catch {
      // Email lookup is optional
    }

    const previous = await this.deps.vault.read().catch(() => null)
    const record: StoredGoogleTokens = {
      schemaVersion: 1,
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token || previous?.refreshToken || null,
      expiresAt,
      connectedAt: nowIso,
      email: email ?? previous?.email ?? null,
      scopes,
    }

    await this.deps.vault.write(record)
    this.ramCache = record
    await updateGoogleAuthMeta(
      {
        email: record.email,
        scopes: record.scopes,
        connectedAt: record.connectedAt,
        expiresAt: record.expiresAt,
        needsReconnect: false,
      },
      this.deps.homeDirOverride,
    )

    return this.getAuthStatus()
  }

  async getValidAccessToken(opts?: { forceRefresh?: boolean }): Promise<string> {
    let stored = this.ramCache
    if (!stored) {
      stored = await this.deps.vault.read()
      if (stored) this.ramCache = stored
    }
    if (!stored?.accessToken) {
      throw new ApiError(401, 'Chưa kết nối tài khoản Google Workspace. Vui lòng kết nối OAuth PKCE trong Cài đặt.')
    }

    const expiresMs = stored.expiresAt ? Date.parse(stored.expiresAt) : null
    const isExpiring = expiresMs !== null && Number.isFinite(expiresMs) && expiresMs - this.deps.now() <= 60_000

    if (!opts?.forceRefresh && !isExpiring) {
      return stored.accessToken
    }

    if (!stored.refreshToken) {
      await this.markNeedsReconnect()
      throw new ApiError(401, 'Google accessToken đã hết hạn và không có refreshToken; cần kết nối lại.')
    }

    if (this.refreshInFlight) {
      return this.refreshInFlight
    }

    this.refreshInFlight = this.performSingleRefresh(stored).finally(() => {
      this.refreshInFlight = null
    })
    return this.refreshInFlight
  }

  private async performSingleRefresh(current: StoredGoogleTokens): Promise<string> {
    const cfg = readGoogleBridgeConfig(this.deps.homeDirOverride)
    const creds = resolveEffectiveGoogleOAuthCredentials(cfg)
    if (!creds.clientId || !current.refreshToken) {
      await this.markNeedsReconnect()
      throw new ApiError(401, 'Thiếu Client ID hoặc refreshToken để làm mới phiên Google OAuth.')
    }

    const params = new URLSearchParams({
      client_id: creds.clientId,
      refresh_token: current.refreshToken,
      grant_type: 'refresh_token',
    })
    if (creds.clientSecret) {
      params.set('client_secret', creds.clientSecret)
    }

    let res: Response
    try {
      res = await this.deps.fetchFn(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (err) {
      if (isOfflineNetworkError(err)) {
        throw new ApiError(503, 'Đang ngoại tuyến — không thể làm mới Google OAuth token (tạm hoãn đồng bộ).')
      }
      throw err
    }

    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
      error?: string
      error_description?: string
    }

    if (!res.ok || !data.access_token) {
      if (data.error === 'invalid_grant' || res.status === 400 || res.status === 401) {
        await this.markNeedsReconnect()
        throw new ApiError(
          401,
          'Refresh token đã hết hạn hoặc bị thu hồi (invalid_grant). Vui lòng bấm Kết nối lại Google.',
          { code: 'GOOGLE_RECONNECT_REQUIRED' },
        )
      }
      throw new ApiError(502, `Làm mới Google OAuth token thất bại (HTTP ${res.status}).`)
    }

    const expiresAt =
      typeof data.expires_in === 'number' && data.expires_in > 0
        ? new Date(this.deps.now() + data.expires_in * 1000).toISOString()
        : current.expiresAt

    const updated: StoredGoogleTokens = {
      ...current,
      accessToken: data.access_token,
      refreshToken: data.refresh_token || current.refreshToken,
      expiresAt,
    }
    await this.deps.vault.write(updated)
    this.ramCache = updated
    await updateGoogleAuthMeta(
      {
        expiresAt,
        needsReconnect: false,
      },
      this.deps.homeDirOverride,
    )
    return updated.accessToken
  }

  private async markNeedsReconnect(): Promise<void> {
    this.ramCache = null
    await this.deps.vault.clear().catch(() => undefined)
    await updateGoogleAuthMeta({ needsReconnect: true }, this.deps.homeDirOverride).catch(() => undefined)
  }

  async disconnect(): Promise<{ ok: true }> {
    this.stopPendingCallbackServer(true)
    const current = this.ramCache ?? (await this.deps.vault.read().catch(() => null))
    const tokenToRevoke = current?.refreshToken || current?.accessToken || null

    if (tokenToRevoke) {
      try {
        const body = new URLSearchParams({ token: tokenToRevoke }).toString()
        await this.deps.fetchFn(GOOGLE_REVOKE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
          signal: AbortSignal.timeout(5000),
        })
      } catch {
        // Ignore network failure during revoke; local vault MUST still be wiped cleanly
      }
    }

    this.ramCache = null
    sessionMemoryTokens = null
    await this.deps.vault.clear()
    await updateGoogleAuthMeta(
      {
        email: null,
        scopes: [],
        connectedAt: null,
        expiresAt: null,
        needsReconnect: false,
      },
      this.deps.homeDirOverride,
    )
    return { ok: true }
  }
}

export const googleOAuthService = new GoogleOAuthService()

const desktopParentPort = getElectronParentPort()
if (desktopParentPort) {
  desktopParentPort.on('message', (ev: { data?: unknown }) => {
    const raw = (ev && typeof ev === 'object' && 'data' in ev ? ev.data : ev) as {
      type?: string
      requestId?: string
    }
    if (!raw || raw.type !== 'google-vault:clear-ram' || typeof raw.requestId !== 'string') return
    googleOAuthService.clearInMemoryState()
    void updateGoogleAuthMeta({
      email: null,
      scopes: [],
      connectedAt: null,
      expiresAt: null,
      needsReconnect: false,
    })
      .catch(() => undefined)
      .finally(() => {
        desktopParentPort.postMessage({
          type: 'google-vault:clear-ram-ack',
          requestId: raw.requestId,
          ok: true,
        })
      })
  })
}
