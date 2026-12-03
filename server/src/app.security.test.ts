import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createApp, isAllowedLoopbackOrigin } from './app'
import { reloadConfig, resetConfigCacheForTests } from './config'

describe('Loopback CORS, Origin CSRF guard & fast health probe', { concurrency: false }, () => {
  let tmpHome = ''
  let prevHome: string | undefined
  let prevNodeEnv: string | undefined

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-sec-'))
    prevHome = process.env.DEV_ORCHESTRATOR_HOME
    prevNodeEnv = process.env.NODE_ENV
    process.env.DEV_ORCHESTRATOR_HOME = tmpHome
    process.env.NODE_ENV = 'production'

    await fs.writeFile(
      path.join(tmpHome, '.env'),
      'PORT=3456\nJIRA_PAT=secret-jira-pat\nCONFLUENCE_PAT=secret-conf-pat\nALLOW_SELF_SIGNED_SSL=true\n',
      'utf8',
    )
    await fs.writeFile(
      path.join(tmpHome, 'workspace.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        jiraBaseUrl: 'http://192.0.2.1:9999',
        confluenceBaseUrl: 'http://192.0.2.2:9999',
        aiTasksRoot: path.join(tmpHome, 'tasks'),
        defaultBaseBranch: 'origin/staging',
        repos: [{ id: 'be', name: 'sample-be', path: path.join(tmpHome, 'sample-be'), matchKeywords: ['[BE]'] }],
      }),
      'utf8',
    )
    reloadConfig({ rootDir: tmpHome, homeDir: tmpHome, overrideEnv: true, migrateLegacy: false })
  })

  afterEach(async () => {
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome

    if (prevNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = prevNodeEnv

    resetConfigCacheForTests()
    if (tmpHome) {
      await fs.rm(tmpHome, { recursive: true, force: true })
    }
  })

  it('validates strict loopback origins and rejects spoofed hosts', () => {
    assert.equal(isAllowedLoopbackOrigin('http://127.0.0.1:3456', [3456]), true)
    assert.equal(isAllowedLoopbackOrigin('http://localhost:3456', [3456]), true)
    assert.equal(isAllowedLoopbackOrigin('https://evil.example', [3456]), false)
    assert.equal(isAllowedLoopbackOrigin('http://127.0.0.1:3456.evil.example', [3456]), false)
    assert.equal(isAllowedLoopbackOrigin('http://127.0.0.1:9999', [3456]), false)
    assert.equal(isAllowedLoopbackOrigin('https://127.0.0.1:3456', [3456]), false)
  })

  it('blocks non-loopback Origin mutations with 403 and allows loopback Origin requests', async () => {
    const { app } = createApp({ clientDistDir: path.join(tmpHome, 'no-client') })
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })

    try {
      const { port } = server.address() as AddressInfo
      const baseUrl = `http://127.0.0.1:${port}`

      const blockedPost = await fetch(`${baseUrl}/api/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://attacker.example',
        },
        body: JSON.stringify({ title: 'injected' }),
      })
      assert.equal(blockedPost.status, 403)
      assert.equal(blockedPost.headers.get('access-control-allow-origin'), null)
      const blockedJson = (await blockedPost.json()) as { error: string }
      assert.equal(blockedJson.error, 'Origin không được phép.')

      const foreignGet = await fetch(`${baseUrl}/api/about`, {
        headers: { Origin: 'https://attacker.example' },
      })
      assert.equal(foreignGet.status, 200)
      assert.equal(foreignGet.headers.get('access-control-allow-origin'), null)

      const loopbackGet = await fetch(`${baseUrl}/api/about`, {
        headers: { Origin: baseUrl },
      })
      assert.equal(loopbackGet.status, 200)
      assert.equal(loopbackGet.headers.get('access-control-allow-origin'), baseUrl)

      const loopbackPost = await fetch(`${baseUrl}/api/notes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
        },
        body: JSON.stringify({ title: 'Allowed local note' }),
      })
      assert.equal(loopbackPost.status, 200)
      assert.equal(loopbackPost.headers.get('access-control-allow-origin'), baseUrl)
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
    }
  })

  it('returns 200 immediately on GET /api/health?fast=1 without probing unreachable Jira/Confluence', async () => {
    const { app } = createApp({ clientDistDir: path.join(tmpHome, 'no-client') })
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })

    try {
      const { port } = server.address() as AddressInfo
      const startedAt = Date.now()
      const res = await fetch(`http://127.0.0.1:${port}/api/health?fast=1`)
      const elapsedMs = Date.now() - startedAt
      assert.equal(res.status, 200)
      assert.ok(elapsedMs < 1500, `Expected fast health probe < 1500ms, took ${elapsedMs}ms`)
      const json = (await res.json()) as {
        ok: boolean
        fast: boolean
        status: string
        activeSubmissions: number
        storageGuard: { ok: boolean }
        versionFloor: { status: string }
        uptimeSeconds: number
      }
      assert.equal(json.ok, true)
      assert.equal(json.fast, true)
      assert.equal(json.status, 'ok')
      assert.equal(json.activeSubmissions, 0)
      assert.equal(json.storageGuard.ok, true)
      assert.equal(typeof json.uptimeSeconds, 'number')
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
    }
  })
})
