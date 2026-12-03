import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { ApiError, axiosFailure, redactSecrets } from './http'

describe('http utils — axiosFailure & redactSecrets', () => {
  const prevJiraPat = process.env.JIRA_PAT

  afterEach(() => {
    if (prevJiraPat === undefined) delete process.env.JIRA_PAT
    else process.env.JIRA_PAT = prevJiraPat
  })

  it('does not crash when axiosFailure receives undefined or null response data', () => {
    process.env.JIRA_PAT = 'super-secret-pat-1234'
    const errUndefined = axiosFailure(502, undefined, 'ECONNRESET')
    assert.ok(errUndefined instanceof ApiError)
    assert.equal(errUndefined.status, 502)
    assert.equal(errUndefined.detail, '')

    const errNull = axiosFailure(500, null)
    assert.equal(errNull.status, 500)
    assert.equal(errNull.detail, '')
  })

  it('trims env PAT values before redacting secrets', () => {
    process.env.JIRA_PAT = '  padded-secret-token-999  '
    const cleaned = redactSecrets('Failed request with Bearer padded-secret-token-999 on upstream')
    assert.equal(cleaned.includes('padded-secret-token-999'), false)
    assert.match(cleaned, /\[redacted\]/)
  })
})
