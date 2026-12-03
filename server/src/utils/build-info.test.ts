import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createApp } from '../app'
import { reloadConfig } from '../config'
import { loadBuildInfo, resetBuildInfoCache, type BuildInfo } from './build-info'

describe('build-info & /api/about', { concurrency: false }, () => {
  let tmpRoot = ''
  let prevHomeEnv: string | undefined

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-build-info-'))
    prevHomeEnv = process.env.DEV_ORCHESTRATOR_HOME
    resetBuildInfoCache()
  })

  afterEach(async () => {
    resetBuildInfoCache()
    if (prevHomeEnv === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHomeEnv
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('loads metadata cleanly from build-info.json when present', async () => {
    const buildInfoPath = path.join(tmpRoot, 'build-info.json')
    const sample: BuildInfo = {
      app: 'Dev Orchestrator',
      version: '1.0.0',
      author: 'Lê Trung Hiếu',
      handle: 'trunghieudw',
      repositoryUrl: 'https://github.com/trunghieudw/dev-orchestrator',
      commitSha: '42ae577',
      builtAt: '2026-12-03T06:00:00.000Z',
      channel: 'stable',
    }
    await fs.writeFile(buildInfoPath, JSON.stringify(sample, null, 2), 'utf8')

    const loaded = loadBuildInfo({ buildInfoPath })
    assert.equal(loaded.app, 'Dev Orchestrator')
    assert.equal(loaded.version, '1.0.0')
    assert.equal(loaded.author, 'Lê Trung Hiếu')
    assert.equal(loaded.handle, 'trunghieudw')
    assert.equal(loaded.repositoryUrl, 'https://github.com/trunghieudw/dev-orchestrator')
    assert.equal(loaded.commitSha, '42ae577')
    assert.equal(loaded.builtAt, '2026-12-03T06:00:00.000Z')
    assert.equal(loaded.channel, 'stable')
  })

  it('falls back cleanly to root package.json when build-info.json is missing or corrupt', async () => {
    const missingBuildInfo = path.join(tmpRoot, 'does-not-exist.json')
    const pkgPath = path.join(tmpRoot, 'package.json')
    await fs.writeFile(
      pkgPath,
      JSON.stringify({
        name: 'dev-orchestrator',
        version: '1.2.3',
        author: 'Lê Trung Hiếu <trunghieudw@users.noreply.github.com>',
        repository: { type: 'git', url: 'https://github.com/trunghieudw/dev-orchestrator.git' },
      }),
      'utf8',
    )

    const fallback = loadBuildInfo({ buildInfoPath: missingBuildInfo, rootPackageJsonPath: pkgPath })
    assert.equal(fallback.app, 'Dev Orchestrator')
    assert.equal(fallback.version, '1.2.3')
    assert.equal(fallback.author, 'Lê Trung Hiếu')
    assert.equal(fallback.handle, 'trunghieudw')
    assert.equal(fallback.repositoryUrl, 'https://github.com/trunghieudw/dev-orchestrator')
    assert.equal(fallback.commitSha, 'dev')
    assert.equal(fallback.channel, 'dev')

    // File build-info.json bị corrupt cũng phải fallback an toàn, không crash
    const corruptBuildInfo = path.join(tmpRoot, 'corrupt-build-info.json')
    await fs.writeFile(corruptBuildInfo, '{not-valid-json', 'utf8')
    const recovered = loadBuildInfo({ buildInfoPath: corruptBuildInfo, rootPackageJsonPath: pkgPath })
    assert.equal(recovered.version, '1.2.3')
    assert.equal(recovered.author, 'Lê Trung Hiếu')
  })

  it('exposes GET /api/about and sets X-Dev-Orchestrator-Version header on all /api/* responses', async () => {
    const fakeHome = path.join(tmpRoot, 'home')
    const fakeClient = path.join(tmpRoot, 'client-dist')
    await fs.mkdir(fakeHome, { recursive: true })
    await fs.mkdir(fakeClient, { recursive: true })
    await fs.writeFile(path.join(fakeClient, 'index.html'), '<html><body>ok</body></html>', 'utf8')

    process.env.DEV_ORCHESTRATOR_HOME = fakeHome
    reloadConfig({ rootDir: tmpRoot, homeDir: fakeHome, overrideEnv: true, migrateLegacy: false })

    const stubInfo: BuildInfo = {
      app: 'Dev Orchestrator',
      version: '1.0.0',
      author: 'Lê Trung Hiếu',
      handle: 'trunghieudw',
      repositoryUrl: 'https://github.com/trunghieudw/dev-orchestrator',
      commitSha: '42ae577',
      builtAt: '2026-12-03T06:00:00.000Z',
      channel: 'stable',
    }

    const { app } = createApp({ clientDistDir: fakeClient, buildInfo: stubInfo })
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })

    try {
      const address = server.address() as AddressInfo
      const baseUrl = `http://127.0.0.1:${address.port}`

      const aboutRes = await fetch(`${baseUrl}/api/about`)
      assert.equal(aboutRes.status, 200)
      assert.equal(aboutRes.headers.get('x-dev-orchestrator-version'), '1.0.0')
      const body = (await aboutRes.json()) as Record<string, unknown>
      assert.equal(body.app, 'Dev Orchestrator')
      assert.equal(body.version, '1.0.0')
      assert.equal(body.author, 'Lê Trung Hiếu')
      assert.equal(body.handle, 'trunghieudw')
      assert.equal(body.repositoryUrl, 'https://github.com/trunghieudw/dev-orchestrator')
      assert.equal(body.commitSha, '42ae577')
      assert.equal(body.builtAt, '2026-12-03T06:00:00.000Z')
      assert.equal(body.channel, 'stable')
      assert.equal(body.runtimeMode, 'single-server')
      assert.equal(body.nodeVersion, process.version)
      assert.equal(body.appHomeDir, path.resolve(fakeHome))

      // Header version cũng phải xuất hiện trên mọi /api/* khác (kể cả 404)
      const notFoundRes = await fetch(`${baseUrl}/api/does-not-exist`)
      assert.equal(notFoundRes.status, 404)
      assert.equal(notFoundRes.headers.get('x-dev-orchestrator-version'), '1.0.0')
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
    }
  })
})
