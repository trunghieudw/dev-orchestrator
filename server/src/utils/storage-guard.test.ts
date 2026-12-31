import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createApp } from '../app'
import { reloadConfig, resetConfigCacheForTests } from '../config'
import { resetBuildInfoCache } from './build-info'
import { readJsonFile } from './json-file'
import { readRepoRuntimeMap } from '../services/repo-runtime-store'
import { readTaskGraphLedger } from './task-graph'
import {
  assertSchemaNotNewer,
  auditStorageSchemas,
  NOTES_SCHEMA_VERSION,
  SchemaVersionTooNewError,
  SUPPORTED_SCHEMA_VERSION,
  SUPPORTED_SCHEMA_VERSIONS,
} from './storage-guard'

const tempDirs: string[] = []
const prevHome = process.env.DEV_ORCHESTRATOR_HOME
const prevSkip = process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-guard-'))
  tempDirs.push(dir)
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true })
  return dir
}

afterEach(() => {
  if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
  else process.env.DEV_ORCHESTRATOR_HOME = prevHome

  if (prevSkip === undefined) delete process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION
  else process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION = prevSkip

  resetBuildInfoCache()
  resetConfigCacheForTests()

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('storage-guard', () => {
  it('cho phép schemaVersion <= supported và dữ liệu legacy không có schemaVersion', () => {
    assert.doesNotThrow(() => assertSchemaNotNewer({ schemaVersion: SUPPORTED_SCHEMA_VERSION, items: [] }, 'timers.json'))
    assert.doesNotThrow(() => assertSchemaNotNewer({ schemaVersion: NOTES_SCHEMA_VERSION, notes: [] }, 'dev-notes.json'))
    assert.doesNotThrow(() => assertSchemaNotNewer([{ id: '1' }], 'dev-notes.json'))
    assert.doesNotThrow(() => assertSchemaNotNewer(null, 'dev-notes.json'))
  })

  it('ném SchemaVersionTooNewError khi gặp schemaVersion lớn hơn bản app hiểu', () => {
    assert.throws(
      () => assertSchemaNotNewer({ schemaVersion: 99, notes: [] }, 'dev-notes.json'),
      (error: unknown) =>
        error instanceof SchemaVersionTooNewError &&
        error.code === 'SCHEMA_VERSION_TOO_NEW' &&
        error.fileName === 'dev-notes.json' &&
        error.foundVersion === 99 &&
        error.supportedVersion === NOTES_SCHEMA_VERSION,
    )
  })

  it('auditStorageSchemas phát hiện file v99 nhưng bỏ qua file .bak, .tmp và data/notes/*.md', () => {
    const home = makeTempHome()
    fs.mkdirSync(path.join(home, 'data', 'notes', 'daybook'), { recursive: true })
    fs.writeFileSync(path.join(home, 'data', 'notes', 'daybook', 'sample.md'), '# markdown file\n', 'utf8')
    fs.writeFileSync(path.join(home, 'data', 'dev-notes.json'), JSON.stringify({ schemaVersion: 99, notes: [] }))
    fs.writeFileSync(path.join(home, 'data', 'dev-notes.json.corrupt.bak'), JSON.stringify({ schemaVersion: 99 }))
    fs.writeFileSync(path.join(home, 'data', 'timers.json.tmp'), JSON.stringify({ schemaVersion: 99 }))

    const result = auditStorageSchemas(home)
    assert.equal(result.ok, false)
    assert.equal(result.conflicts.length, 1)
    assert.deepEqual(result.conflicts[0], {
      relativePath: 'data/dev-notes.json',
      foundVersion: 99,
      supportedVersion: NOTES_SCHEMA_VERSION,
    })
  })

  it('readJsonFile giữ nguyên file schema mới hơn trên đĩa và không tạo .corrupt.bak', async () => {
    const home = makeTempHome()
    const notesPath = path.join(home, 'data', 'dev-notes.json')
    const rawContent = `${JSON.stringify({ schemaVersion: 99, notes: [{ id: 'keep-me' }] }, null, 2)}\n`
    fs.writeFileSync(notesPath, rawContent, 'utf8')

    await assert.rejects(
      () => readJsonFile(notesPath),
      (error: unknown) => error instanceof SchemaVersionTooNewError,
    )

    assert.equal(fs.readFileSync(notesPath, 'utf8'), rawContent)
    const files = fs.readdirSync(path.join(home, 'data'))
    assert.equal(files.some((f) => f.includes('.bak')), false)
  })

  it('khóa các HTTP write route với 409 khi phát hiện schemaVersion mới hơn', async () => {
    const home = makeTempHome()
    const notesPath = path.join(home, 'data', 'dev-notes.json')
    const originalRaw = `${JSON.stringify({ schemaVersion: 99, notes: [] })}\n`
    fs.writeFileSync(notesPath, originalRaw, 'utf8')

    process.env.DEV_ORCHESTRATOR_HOME = home
    process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION = 'true'
    reloadConfig({ homeDir: home, migrateLegacy: false })

    const { app } = createApp({
      buildInfo: {
        app: 'Dev Orchestrator',
        version: '1.0.0',
        author: 'Tester',
        handle: 'tester',
        repositoryUrl: 'https://github.com/trunghieudw/dev-orchestrator',
        commitSha: 'abc1234',
        commitFullSha: 'abc1234',
        branch: 'main',
        builtAt: '2026-12-03T00:00:00.000Z',
        channel: 'stable',
      },
    })

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })

    try {
      const addr = server.address() as { port: number }
      const aboutRes = await fetch(`http://127.0.0.1:${addr.port}/api/about`)
      assert.equal(aboutRes.status, 200)
      const aboutBody = (await aboutRes.json()) as { storageGuard: { ok: boolean; conflicts: Array<{ relativePath: string }> } }
      assert.equal(aboutBody.storageGuard.ok, false)
      assert.equal(aboutBody.storageGuard.conflicts[0]?.relativePath, 'data/dev-notes.json')

      const writeRes = await fetch(`http://127.0.0.1:${addr.port}/api/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawInput: 'Should be blocked' }),
      })
      assert.equal(writeRes.status, 409)
      const writeBody = (await writeRes.json()) as { code: string }
      assert.equal(writeBody.code, 'SCHEMA_VERSION_TOO_NEW')
      assert.equal(fs.readFileSync(notesPath, 'utf8'), originalRaw)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('nâng cấp êm từ data/ v1.2.12 (chưa có task-graph.json) và chặn schemaVersion=99 với HTTP 409', async () => {
    const home = makeTempHome()
    // Simulate v1.2.14 data directory (workspace.config.json v2 + repo-runtime.json v1 + timers.json, no task-graph.json / workflow-policy.json / release-manifests.json)
    fs.writeFileSync(path.join(home, 'data', 'timers.json'), JSON.stringify({ schemaVersion: 1, items: [] }))
    fs.writeFileSync(path.join(home, 'data', 'repo-runtime.json'), JSON.stringify({ schemaVersion: 1, repos: {} }))

    assert.equal(auditStorageSchemas(home).ok, true)
    assert.deepEqual(readRepoRuntimeMap(path.join(home, 'data', 'repo-runtime.json')), {})
    assert.deepEqual(readTaskGraphLedger(path.join(home, 'data', 'task-graph.json')).workspaces, {})

    // Verify workflow-policy.json & release-manifests.json schemaVersion=1 pass and schemaVersion=2/99 trigger SchemaVersionTooNewError
    assert.doesNotThrow(() => assertSchemaNotNewer({ schemaVersion: SUPPORTED_SCHEMA_VERSION }, 'workflow-policy.json'))
    assert.doesNotThrow(() => assertSchemaNotNewer({ schemaVersion: SUPPORTED_SCHEMA_VERSION }, 'release-manifests.json'))
    assert.throws(() => assertSchemaNotNewer({ schemaVersion: 2 }, 'workflow-policy.json'), SchemaVersionTooNewError)
    assert.throws(() => assertSchemaNotNewer({ schemaVersion: 2 }, 'release-manifests.json'), SchemaVersionTooNewError)

    // Now simulate downgrade against future v99 files
    const rtPath = path.join(home, 'data', 'repo-runtime.json')
    const tgPath = path.join(home, 'data', 'task-graph.json')
    const wpPath = path.join(home, 'data', 'workflow-policy.json')
    const rmPath = path.join(home, 'data', 'release-manifests.json')
    fs.writeFileSync(rtPath, JSON.stringify({ schemaVersion: 99, repos: {} }))
    fs.writeFileSync(tgPath, JSON.stringify({ schemaVersion: 99, workspaces: {} }))
    fs.writeFileSync(wpPath, JSON.stringify({ schemaVersion: 2 }))
    fs.writeFileSync(rmPath, JSON.stringify({ schemaVersion: 2 }))

    const audit = auditStorageSchemas(home)
    assert.equal(audit.ok, false)
    assert.equal(audit.conflicts.some((c) => c.relativePath === 'data/repo-runtime.json' && c.foundVersion === 99), true)
    assert.equal(audit.conflicts.some((c) => c.relativePath === 'data/task-graph.json' && c.foundVersion === 99), true)
    assert.equal(audit.conflicts.some((c) => c.relativePath === 'data/workflow-policy.json' && c.foundVersion === 2), true)
    assert.equal(audit.conflicts.some((c) => c.relativePath === 'data/release-manifests.json' && c.foundVersion === 2), true)

    assert.throws(() => readRepoRuntimeMap(rtPath), SchemaVersionTooNewError)
    assert.throws(() => readTaskGraphLedger(tgPath), SchemaVersionTooNewError)

    process.env.DEV_ORCHESTRATOR_HOME = home
    process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION = 'true'
    reloadConfig({ homeDir: home, migrateLegacy: false })

    // Verify workspace.config.json stays schemaVersion=2 without runtime fields
    const wsRaw = JSON.parse(fs.readFileSync(path.join(home, 'workspace.config.json'), 'utf8')) as {
      schemaVersion: number
      repos?: Array<Record<string, unknown>>
    }
    assert.equal(wsRaw.schemaVersion, 2)
    assert.equal((wsRaw.repos ?? []).every((repo) => !('runtime' in repo)), true)
    const { app } = createApp()
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })
    try {
      const addr = server.address() as { port: number }
      const blocked = await fetch(`http://127.0.0.1:${addr.port}/api/setup/repos-runtime`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repos: [{ id: 'be', runtime: { role: 'backend' } }] }),
      })
      assert.equal(blocked.status, 409)
      const body = (await blocked.json()) as { code: string }
      assert.equal(body.code, 'SCHEMA_VERSION_TOO_NEW')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('registers google-bridge.json and workspace-providers.json at schemaVersion=1 and blocks schemaVersion=2', () => {
    assert.equal(SUPPORTED_SCHEMA_VERSIONS['google-bridge.json'], 1)
    assert.equal(SUPPORTED_SCHEMA_VERSIONS['workspace-providers.json'], 1)

    const home = makeTempHome()
    fs.writeFileSync(
      path.join(home, 'data', 'google-bridge.json'),
      JSON.stringify({ schemaVersion: 1, enabled: false }),
      'utf8',
    )
    fs.writeFileSync(
      path.join(home, 'data', 'workspace-providers.json'),
      JSON.stringify({ schemaVersion: 1, bindings: {} }),
      'utf8',
    )
    assert.equal(auditStorageSchemas(home).ok, true)

    fs.writeFileSync(
      path.join(home, 'data', 'google-bridge.json'),
      JSON.stringify({ schemaVersion: 2, enabled: true }),
      'utf8',
    )
    fs.writeFileSync(
      path.join(home, 'data', 'workspace-providers.json'),
      JSON.stringify({ schemaVersion: 2, bindings: {} }),
      'utf8',
    )
    const audit = auditStorageSchemas(home)
    assert.equal(audit.ok, false)
    assert.equal(audit.conflicts.length, 2)
    assert.throws(
      () => assertSchemaNotNewer({ schemaVersion: 2 }, 'google-bridge.json'),
      (err: unknown) => err instanceof SchemaVersionTooNewError && err.code === 'SCHEMA_VERSION_TOO_NEW',
    )
    assert.throws(
      () => assertSchemaNotNewer({ schemaVersion: 2 }, 'workspace-providers.json'),
      (err: unknown) => err instanceof SchemaVersionTooNewError && err.code === 'SCHEMA_VERSION_TOO_NEW',
    )
  })

  it('registers mcp-orchestrator.json at schemaVersion=1 and blocks schemaVersion=2', () => {
    assert.equal(SUPPORTED_SCHEMA_VERSIONS['mcp-orchestrator.json'], 1)
    const home = makeTempHome()
    fs.writeFileSync(
      path.join(home, 'data', 'mcp-orchestrator.json'),
      JSON.stringify({ schemaVersion: 1, enabled: false }),
      'utf8',
    )
    assert.equal(auditStorageSchemas(home).ok, true)

    fs.writeFileSync(
      path.join(home, 'data', 'mcp-orchestrator.json'),
      JSON.stringify({ schemaVersion: 2, enabled: true }),
      'utf8',
    )
    assert.equal(auditStorageSchemas(home).ok, false)
    assert.throws(
      () => assertSchemaNotNewer({ schemaVersion: 2 }, 'mcp-orchestrator.json'),
      (err: unknown) => err instanceof SchemaVersionTooNewError && err.code === 'SCHEMA_VERSION_TOO_NEW',
    )
  })
})
