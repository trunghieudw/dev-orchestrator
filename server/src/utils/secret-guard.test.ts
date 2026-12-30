import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { detectSecrets, redactText } from './secret-guard'

describe('secret-guard', () => {
  it('detects Bearer, JWT, Auth/Cookie headers, prefixes, KV passwords, and connection strings', () => {
    const sample = [
      'Authorization: Bearer my-super-secret-bearer-token',
      'X-Api-Key: internal-key-998877',
      'Cookie: JSESSIONID=AABBCCDD112233; atlassian.xsrf.token=xsrf1234',
      'token=glpat-abcdefghijklmnopqrstuv',
      'JWT: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'postgres://dbuser:Sup3rSecretPass@10.0.0.5:5432/erp',
    ].join('\n')

    const warnings = detectSecrets(sample, { runtimeSecrets: ['runtime-pat-secret-value'] })
    assert.ok(warnings.some((w) => w.type === 'auth_header'))
    assert.ok(warnings.some((w) => w.type === 'bearer_token'))
    assert.ok(warnings.some((w) => w.type === 'cookie'))
    assert.ok(warnings.some((w) => w.type === 'known_token_prefix'))
    assert.ok(warnings.some((w) => w.type === 'jwt'))
    assert.ok(warnings.some((w) => w.type === 'connection_string'))

    const redacted = redactText(sample, { runtimeSecrets: ['runtime-pat-secret-value'] })
    assert.equal(redacted.includes('my-super-secret-bearer-token'), false)
    assert.equal(redacted.includes('internal-key-998877'), false)
    assert.equal(redacted.includes('AABBCCDD112233'), false)
    assert.equal(redacted.includes('glpat-abcdefghijklmnopqrstuv'), false)
    assert.equal(redacted.includes('Sup3rSecretPass'), false)
    assert.equal(redacted.includes('dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'), false)
  })

  it('preserves {{variable}} placeholders and does not trigger false positives on normal Vietnamese text', () => {
    const safeText = [
      'Gọi POST {{baseUrl}}/api/receipts với Authorization: Bearer {{accessToken}}',
      'Kiểm tra rounding decimal #ACME-1042 tại dòng 120 (#FFAA00 color)',
      'PAT: [REDACTED]',
    ].join('\n')

    assert.deepEqual(detectSecrets(safeText), [])
    assert.equal(redactText(safeText), safeText)
  })

  it('catches trailing or prefixed secrets attached to [REDACTED] placeholders', () => {
    const leaked = [
      'PAT: [REDACTED]myrealkey123',
      'Bearer [REDACTED]trailingsecret99',
      'token=myrealkey123[REDACTED]',
    ].join('\n')

    const warnings = detectSecrets(leaked)
    assert.ok(warnings.some((w) => w.type === 'key_value_secret' && w.label.includes('PAT')))
    assert.ok(warnings.some((w) => w.type === 'bearer_token'))
    assert.ok(warnings.some((w) => w.type === 'key_value_secret' && w.label.includes('token')))

    const redacted = redactText(leaked)
    assert.equal(redacted.includes('myrealkey123'), false)
    assert.equal(redacted.includes('trailingsecret99'), false)
    assert.equal(redacted, 'PAT: [REDACTED]\nBearer [REDACTED]\ntoken=[REDACTED]')
  })
})
