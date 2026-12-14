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
import {
  assertSchemaNotNewer,
  auditStorageSchemas,
  NOTES_SCHEMA_VERSION,
  SchemaVersionTooNewError,
  SUPPORTED_SCHEMA_VERSION,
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
})
