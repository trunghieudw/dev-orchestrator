import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { saveGoogleBridgeConfig } from './google-bridge-config.service'
import { GoogleOAuthService, type GoogleVaultBrokerAdapter, type StoredGoogleTokens } from './google-oauth.service'

function createMemoryVault(): {
  adapter: GoogleVaultBrokerAdapter
  getClearCalls: () => number
  getStored: () => StoredGoogleTokens | null
} {
  let stored: StoredGoogleTokens | null = null
  let clearCalls = 0
  return {
    getClearCalls: () => clearCalls,
    getStored: () => stored,
    adapter: {
      mode: async () => 'dpapi',
      read: async () => stored,
      write: async (tokens) => {
        stored = { ...tokens }
      },
      clear: async () => {
        clearCalls += 1
        stored = null
      },
    },
  }
}

async function assertPortClosed(url: string): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(400) })
      await new Promise((resolve) => setTimeout(resolve, 25))
    } catch {
      return
    }
  }
  assert.fail(`Expected loopback callback server at ${url} to be closed`)
}

describe('GoogleOAuthService (DO-019)', () => {
  const tempDirs: string[] = []
  const services: GoogleOAuthService[] = []

  afterEach(() => {
    for (const svc of services.splice(0)) {
      svc.stopPendingCallbackServer(true)
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('closes loopback server after success callback (ignoring prior /favicon.ico 404) and clears both RAM + vault on disconnect', async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-oauth-svc-'))
    tempDirs.push(homeDir)

    await saveGoogleBridgeConfig(
      {
        enabled: true,
        oauthClientId: 'demo-client.apps.googleusercontent.com',
        docs: { appendProgressLog: false },
      },
      homeDir,
    )

    const vault = createMemoryVault()
    const svc = new GoogleOAuthService({
      homeDirOverride: homeDir,
      vault: vault.adapter,
      fetchFn: async (input) => {
        const url = String(input)
        if (url.includes('oauth2.googleapis.com/token')) {
          return new Response(
            JSON.stringify({
              access_token: 'ya29.mock-fresh-access',
              refresh_token: '1//mock-refresh',
              expires_in: 3600,
              scope: 'openid email https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/documents.readonly',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (url.includes('openidconnect.googleapis.com/v1/userinfo')) {
          return new Response(JSON.stringify({ email: 'user@example.com' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        throw new Error('ENOTFOUND simulated offline revoke')
      },
    })
    services.push(svc)

    const started = await svc.startInteractiveOAuth({ timeoutMs: 10_000 })
    const authParsed = new URL(started.authUrl)
    const state = authParsed.searchParams.get('state')!
    const requestedScopes = (authParsed.searchParams.get('scope') ?? '').split(' ')
    assert.ok(requestedScopes.includes('https://www.googleapis.com/auth/documents.readonly'))
    assert.equal(requestedScopes.includes('https://www.googleapis.com/auth/documents'), false)

    // Browser probing /favicon.ico must NOT kill the pending callback server
    const faviconUrl = started.redirectUri.replace('/oauth2/callback', '/favicon.ico')
    const favRes = await fetch(faviconUrl)
    assert.equal(favRes.status, 404)
    assert.equal((await svc.getAuthStatus()).pendingAuthInProgress, true)

    // Real callback succeeds and closes the loopback server
    const cbRes = await fetch(`${started.redirectUri}?code=mock-code&state=${encodeURIComponent(state)}`)
    assert.equal(cbRes.status, 200)
    await assertPortClosed(started.redirectUri)

    const status = await svc.getAuthStatus()
    assert.equal(status.connected, true)
    assert.equal(status.pendingAuthInProgress, false)
    assert.equal(await svc.getValidAccessToken(), 'ya29.mock-fresh-access')

    // Disconnect wipes BOTH RAM cache and vault even when revoke endpoint fails offline
    await svc.disconnect()
    assert.equal(vault.getClearCalls(), 1)
    assert.equal(vault.getStored(), null)
    await assert.rejects(() => svc.getValidAccessToken(), /Chưa kết nối tài khoản Google Workspace/)
  })

  it('closes loopback server on OAuth error callback, timeout, and Electron clearInMemoryState', async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-oauth-err-'))
    tempDirs.push(homeDir)

    await saveGoogleBridgeConfig(
      {
        enabled: true,
        oauthClientId: 'demo-client.apps.googleusercontent.com',
      },
      homeDir,
    )

    const vault = createMemoryVault()
    const svc = new GoogleOAuthService({
      homeDirOverride: homeDir,
      vault: vault.adapter,
    })
    services.push(svc)

    // 1. Error callback closes server
    const flowErr = await svc.startInteractiveOAuth({ timeoutMs: 10_000 })
    const errRes = await fetch(`${flowErr.redirectUri}?error=access_denied`)
    assert.equal(errRes.status, 400)
    await assertPortClosed(flowErr.redirectUri)
    assert.equal((await svc.getAuthStatus()).pendingAuthInProgress, false)

    // 2. Timeout closes server
    const flowTimeout = await svc.startInteractiveOAuth({ timeoutMs: 50 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await assertPortClosed(flowTimeout.redirectUri)
    assert.equal((await svc.getAuthStatus()).pendingAuthInProgress, false)

    // 3. Simulated Electron Main clearGoogleVault synchronously clears RAM cache
    await vault.adapter.write({
      schemaVersion: 1,
      accessToken: 'ya29.ram-only-stale',
      refreshToken: '1//ram-only-stale',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      connectedAt: new Date().toISOString(),
      email: 'user@example.com',
      scopes: ['openid'],
    })
    assert.equal(await svc.getValidAccessToken(), 'ya29.ram-only-stale')
    await vault.adapter.clear()
    svc.clearInMemoryState()
    await assert.rejects(() => svc.getValidAccessToken(), /Chưa kết nối tài khoản Google Workspace/)
  })
})
