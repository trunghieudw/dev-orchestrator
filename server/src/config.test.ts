import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  WORKSPACE_SCHEMA_VERSION,
  ensureUserHomeInitialized,
  loadConfig,
  resolveAppHomeDir,
  workspaceSchema,
} from './config.js'
import { SchemaVersionTooNewError } from './utils/storage-guard.js'

describe('workspace repo baseBranch', () => {
  const base = {
    jiraBaseUrl: 'https://jira.example.com',
    confluenceBaseUrl: 'https://confluence.example.com',
    aiTasksRoot: '/tmp/tasks',
    defaultBaseBranch: 'origin/staging',
  }
  const repo = { id: 'be', name: 'sample-be', path: '/tmp/sample-be', matchKeywords: ['[BE]'] }

  it('keeps legacy configs without baseBranch valid and treats blank as unset', () => {
    const legacy = workspaceSchema.parse({ ...base, repos: [repo] })
    assert.equal(legacy.repos[0]!.baseBranch, undefined)
    const blank = workspaceSchema.parse({ ...base, repos: [{ ...repo, baseBranch: '   ' }] })
    assert.equal(blank.repos[0]!.baseBranch, undefined)
  })

  it('accepts a per-repo base branch and rejects unsafe values', () => {
    const parsed = workspaceSchema.parse({ ...base, repos: [{ ...repo, baseBranch: ' origin/develop ' }] })
    assert.equal(parsed.repos[0]!.baseBranch, 'origin/develop')
    assert.equal(workspaceSchema.safeParse({ ...base, repos: [{ ...repo, baseBranch: '--orphan' }] }).success, false)
    assert.equal(workspaceSchema.safeParse({ ...base, repos: [{ ...repo, baseBranch: 'origin/a..b' }] }).success, false)
  })
})

describe('config user-home relocation & schemaVersion', () => {
  let tmpRoot: string
  let prevHomeEnv: string | undefined

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-config-'))
    prevHomeEnv = process.env.DEV_ORCHESTRATOR_HOME
  })

  afterEach(async () => {
    if (prevHomeEnv === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHomeEnv
    await fs.rm(tmpRoot, { recursive: true, force: true })
  })

  it('resolves DEV_ORCHESTRATOR_HOME override and defaults to ~/.dev-orchestrator', () => {
    const custom = path.join(tmpRoot, 'custom-home')
    process.env.DEV_ORCHESTRATOR_HOME = custom
    assert.equal(resolveAppHomeDir(), path.resolve(custom))

    delete process.env.DEV_ORCHESTRATOR_HOME
    assert.equal(resolveAppHomeDir(), path.join(os.homedir(), '.dev-orchestrator'))
  })

  it('bootstraps fresh user home with schemaVersion=2 and leaderMode defaults without requiring repo workspace.config.json', async () => {
    const fakeProject = path.join(tmpRoot, 'repo')
    const fakeHome = path.join(tmpRoot, 'home')
    await fs.mkdir(fakeProject, { recursive: true })

    const cfg = loadConfig({ rootDir: fakeProject, homeDir: fakeHome, overrideEnv: true, migrateLegacy: false })
    assert.equal(cfg.schemaVersion, WORKSPACE_SCHEMA_VERSION)
    assert.equal(cfg.homeDir, path.resolve(fakeHome))
    assert.equal(cfg.dataDir, path.join(path.resolve(fakeHome), 'data'))
    assert.equal(cfg.jiraBaseUrl, 'https://jira.example.com')
    assert.equal(cfg.leaderMode.mode, 'auto')
    assert.equal(cfg.leaderMode.thresholds.overloadTaskCount, 4)

    const persisted = JSON.parse(await fs.readFile(path.join(fakeHome, 'workspace.config.json'), 'utf8'))
    assert.equal(persisted.schemaVersion, WORKSPACE_SCHEMA_VERSION)
  })

  it('auto-migrates v1 workspace.config.json safely to v2 with default leaderMode and blocks schema > supported', async () => {
    const fakeHome = path.join(tmpRoot, 'v1-home')
    await fs.mkdir(fakeHome, { recursive: true })
    await fs.writeFile(
      path.join(fakeHome, 'workspace.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        jiraBaseUrl: 'https://jira.custom.test/',
        confluenceBaseUrl: 'https://conf.custom.test/',
        aiTasksRoot: '/tmp/tasks',
        defaultBaseBranch: 'origin/staging',
        repos: [{ id: 'be', name: 'api-be', path: '/tmp/be', matchKeywords: ['[BE]'] }],
      }),
      'utf8',
    )

    const migrated = loadConfig({ homeDir: fakeHome, overrideEnv: true, migrateLegacy: false })
    assert.equal(migrated.schemaVersion, WORKSPACE_SCHEMA_VERSION)
    assert.equal(migrated.jiraBaseUrl, 'https://jira.custom.test')
    assert.equal(migrated.leaderMode.mode, 'auto')
    assert.equal(migrated.leaderMode.thresholds.dailyLogworkTargetHours, 9)

    const persisted = JSON.parse(await fs.readFile(path.join(fakeHome, 'workspace.config.json'), 'utf8'))
    assert.equal(persisted.schemaVersion, WORKSPACE_SCHEMA_VERSION)
    assert.equal(persisted.leaderMode.mode, 'auto')

    await fs.writeFile(
      path.join(fakeHome, 'workspace.config.json'),
      JSON.stringify({ schemaVersion: 99, jiraBaseUrl: 'https://jira.custom.test', confluenceBaseUrl: 'https://conf.custom.test', aiTasksRoot: '/tmp', defaultBaseBranch: 'origin/staging', repos: [{ id: 'be', name: 'api-be', path: '/tmp/be', matchKeywords: ['[BE]'] }] }),
      'utf8',
    )
    assert.throws(() => loadConfig({ homeDir: fakeHome, overrideEnv: true, migrateLegacy: false }), SchemaVersionTooNewError)
  })

  it('migrates legacy repo files into empty homeDir without overwriting existing home files', async () => {
    const legacyRepo = path.join(tmpRoot, 'legacy-repo')
    const homeDir = path.join(tmpRoot, 'user-home')
    await fs.mkdir(path.join(legacyRepo, 'data'), { recursive: true })
    await fs.writeFile(path.join(legacyRepo, '.env'), 'PORT=4567\nJIRA_PAT=legacy-pat\n', 'utf8')
    await fs.writeFile(
      path.join(legacyRepo, 'workspace.config.json'),
      JSON.stringify({
        jiraBaseUrl: 'https://jira.migrated.test',
        confluenceBaseUrl: 'https://confluence.migrated.test',
        aiTasksRoot: '/tmp/tasks',
        defaultBaseBranch: 'origin/staging',
        repos: [{ id: 'be', name: 'api-be', path: '/tmp/be', matchKeywords: ['[BE]'] }],
      }),
      'utf8',
    )
    await fs.writeFile(path.join(legacyRepo, 'data', 'dev-notes.json'), '[]', 'utf8')

    ensureUserHomeInitialized(homeDir, legacyRepo, { migrateLegacy: true })

    const migratedEnv = await fs.readFile(path.join(homeDir, '.env'), 'utf8')
    assert.ok(migratedEnv.includes('PORT=4567'))
    const migratedNotes = await fs.readFile(path.join(homeDir, 'data', 'dev-notes.json'), 'utf8')
    assert.equal(migratedNotes, '[]')

    // Existing files in homeDir must NOT be overwritten on subsequent boot
    await fs.writeFile(path.join(homeDir, '.env'), 'PORT=9999\n', 'utf8')
    ensureUserHomeInitialized(homeDir, legacyRepo, { migrateLegacy: true })
    const keptEnv = await fs.readFile(path.join(homeDir, '.env'), 'utf8')
    assert.equal(keptEnv, 'PORT=9999\n')
  })
})
