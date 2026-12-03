import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fetchEffectiveVersionFloor, parseRemoteVersionFloor } from './version-floor'

function mockResponse(status: number, body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('desktop fetchEffectiveVersionFloor', () => {
  it('evaluates remote version floor contract when remote JSON is valid', async () => {
    const calls: string[] = []
    const result = await fetchEffectiveVersionFloor(3456, '1.0.0', {
      remoteUrl: 'https://raw.githubusercontent.com/trunghieudw/dev-orchestrator/main/desktop-version-floor.json',
      fetchImpl: (async (input: string | URL | Request) => {
        const url = String(input)
        calls.push(url)
        return mockResponse(200, {
          schemaVersion: 1,
          minSupportedVersion: '1.0.0',
          minAutoUpdateVersion: '1.5.0',
          enforcedAt: '2027-01-01',
          reason: 'Cần tải bộ cài mới thủ công.',
          downloadUrl: 'https://github.com/trunghieudw/dev-orchestrator/releases/latest',
        })
      }) as typeof fetch,
    })

    assert.equal(calls.length, 1)
    assert.ok(result)
    assert.equal(result.source, 'remote')
    assert.equal(result.status, 'manual_upgrade_required')
    assert.equal(result.minAutoUpdateVersion, '1.5.0')
    assert.equal(result.downloadUrl, 'https://github.com/trunghieudw/dev-orchestrator/releases/latest')
  })

  it('rejects insecure non-https remote downloadUrl and falls back cleanly to local /api/about', async () => {
    const calls: string[] = []
    const result = await fetchEffectiveVersionFloor(3456, '0.9.0', {
      remoteUrl: 'https://raw.githubusercontent.com/trunghieudw/dev-orchestrator/main/desktop-version-floor.json',
      fetchImpl: (async (input: string | URL | Request) => {
        const url = String(input)
        calls.push(url)
        if (url.startsWith('https://')) {
          return mockResponse(200, {
            schemaVersion: 1,
            minSupportedVersion: '1.0.0',
            minAutoUpdateVersion: '1.0.0',
            downloadUrl: 'http://insecure.example/installer.exe',
          })
        }
        return mockResponse(200, {
          versionFloor: {
            status: 'unsupported',
            minSupportedVersion: '1.0.0',
            minAutoUpdateVersion: '1.0.0',
            reason: 'Local floor fallback',
            downloadUrl: 'https://github.com/trunghieudw/dev-orchestrator/releases/latest',
          },
        })
      }) as typeof fetch,
    })

    assert.equal(calls.length, 2)
    assert.ok(result)
    assert.equal(result.source, 'local')
    assert.equal(result.status, 'unsupported')
    assert.equal(result.reason, 'Local floor fallback')
  })

  it('falls back to local /api/about when remote fetch throws network error', async () => {
    const result = await fetchEffectiveVersionFloor(3456, '1.0.0', {
      remoteUrl: 'https://raw.githubusercontent.com/trunghieudw/dev-orchestrator/main/desktop-version-floor.json',
      fetchImpl: (async (input: string | URL | Request) => {
        const url = String(input)
        if (url.startsWith('https://')) {
          throw new Error('ECONNREFUSED offline')
        }
        return mockResponse(200, {
          versionFloor: {
            status: 'ok',
            minSupportedVersion: '1.0.0',
            minAutoUpdateVersion: '1.0.0',
            reason: 'Local ok',
            downloadUrl: 'https://github.com/trunghieudw/dev-orchestrator/releases/latest',
          },
        })
      }) as typeof fetch,
    })

    assert.ok(result)
    assert.equal(result.source, 'local')
    assert.equal(result.status, 'ok')
    assert.equal(parseRemoteVersionFloor({ minSupportedVersion: 'invalid' }), null)
  })
})
