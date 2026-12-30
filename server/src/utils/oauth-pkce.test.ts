import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildGoogleAuthUrl,
  computeCodeChallengeS256,
  generateCodeVerifier,
  generateState,
  GOOGLE_DOCUMENT_RO_SCOPE,
  GOOGLE_DOCUMENT_RW_SCOPE,
  isTestingRefreshTokenLikelyExpired,
  resolveGoogleBridgeScopes,
  verifyOAuthState,
} from './oauth-pkce'

describe('oauth-pkce (DO-019)', () => {
  it('generates RFC 7636 S256 code_verifier and code_challenge accurately', () => {
    // RFC 7636 Appendix B official test vector
    const rfcVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    assert.equal(computeCodeChallengeS256(rfcVerifier), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')

    const verifier = generateCodeVerifier()
    assert.ok(verifier.length >= 43 && verifier.length <= 128)
    assert.match(verifier, /^[A-Za-z0-9_-]+$/)
    const challenge = computeCodeChallengeS256(verifier)
    assert.equal(challenge.length, 43)
    assert.match(challenge, /^[A-Za-z0-9_-]+$/)

    assert.throws(() => computeCodeChallengeS256('too-short'))
  })

  it('verifies OAuth state with timing-safe equality', () => {
    const state = generateState()
    assert.equal(verifyOAuthState(state, state), true)
    assert.equal(verifyOAuthState(state, `${state}x`), false)
    assert.equal(verifyOAuthState(state, 'mismatch_same_length_placeholder'), false)
    assert.equal(verifyOAuthState(state, null), false)
  })

  it('enforces http://127.0.0.1:<port> redirectUri in buildGoogleAuthUrl', () => {
    const verifier = generateCodeVerifier()
    const challenge = computeCodeChallengeS256(verifier)
    const state = generateState()

    const authUrl = buildGoogleAuthUrl({
      clientId: 'demo-desktop-client.apps.googleusercontent.com',
      redirectUri: 'http://127.0.0.1:54321/oauth2/callback',
      state,
      codeChallenge: challenge,
    })
    const parsed = new URL(authUrl)
    assert.equal(parsed.origin, 'https://accounts.google.com')
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(parsed.searchParams.get('code_challenge'), challenge)
    assert.equal(parsed.searchParams.get('state'), state)
    assert.equal(parsed.searchParams.get('redirect_uri'), 'http://127.0.0.1:54321/oauth2/callback')

    assert.throws(() =>
      buildGoogleAuthUrl({
        clientId: 'demo-desktop-client.apps.googleusercontent.com',
        redirectUri: 'https://evil.example.com/oauth2/callback',
        state,
        codeChallenge: challenge,
      }),
    )
    assert.throws(() =>
      buildGoogleAuthUrl({
        clientId: 'demo-desktop-client.apps.googleusercontent.com',
        redirectUri: 'http://0.0.0.0:54321/oauth2/callback',
        state,
        codeChallenge: challenge,
      }),
    )
  })

  it('detects 7-day Google Testing refresh token expiry and early warning window', () => {
    const connectedAt = '2026-12-20T00:00:00.000Z'
    const baseMs = Date.parse(connectedAt)

    const day2 = isTestingRefreshTokenLikelyExpired(connectedAt, baseMs + 2 * 24 * 3600 * 1000)
    assert.equal(day2.expired, false)
    assert.equal(day2.warningSoon, false)

    const day6 = isTestingRefreshTokenLikelyExpired(connectedAt, baseMs + 6 * 24 * 3600 * 1000)
    assert.equal(day6.expired, false)
    assert.equal(day6.warningSoon, true)

    const day8 = isTestingRefreshTokenLikelyExpired(connectedAt, baseMs + 8 * 24 * 3600 * 1000)
    assert.equal(day8.expired, true)
    assert.equal(day8.warningSoon, true)
    assert.equal(day8.remainingHours, 0)
  })

  it('selects least-privilege documents.readonly scope when appendProgressLog is disabled', () => {
    const rwScopes = resolveGoogleBridgeScopes(true)
    assert.ok(rwScopes.includes(GOOGLE_DOCUMENT_RW_SCOPE))
    assert.equal(rwScopes.includes(GOOGLE_DOCUMENT_RO_SCOPE), false)

    const roScopes = resolveGoogleBridgeScopes(false)
    assert.ok(roScopes.includes(GOOGLE_DOCUMENT_RO_SCOPE))
    assert.equal(roScopes.includes(GOOGLE_DOCUMENT_RW_SCOPE), false)
  })
})
