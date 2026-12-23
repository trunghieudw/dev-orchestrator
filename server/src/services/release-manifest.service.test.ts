import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { reloadConfig, resetConfigCacheForTests } from '../config'
import { ApiError } from '../utils/http'
import {
  approveManifest,
  buildHydratedManifestDraft,
  listApprovedManifests,
  setReleaseManifestsFileForTests,
} from './release-manifest.service'
import { saveWorkflowPolicy, setWorkflowPolicyFileForTests } from './workflow-policy.service'

const tempDirs: string[] = []
const prevHome = process.env.DEV_ORCHESTRATOR_HOME
const prevSkip = process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION

function makeTempEnv(): { home: string; tasksRoot: string; manifestsPath: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-manifest-'))
  tempDirs.push(home)
  const dataDir = path.join(home, 'data')
  const tasksRoot = path.join(home, '.ai', 'tasks')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(tasksRoot, { recursive: true })
  process.env.DEV_ORCHESTRATOR_HOME = home
  process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION = 'true'
  reloadConfig({ homeDir: home, migrateLegacy: false })

  const manifestsPath = path.join(dataDir, 'release-manifests.json')
  setReleaseManifestsFileForTests(manifestsPath)
  setWorkflowPolicyFileForTests(path.join(dataDir, 'workflow-policy.json'))
  return { home, tasksRoot, manifestsPath }
}

afterEach(() => {
  setReleaseManifestsFileForTests(null)
  setWorkflowPolicyFileForTests(null)
  if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
  else process.env.DEV_ORCHESTRATOR_HOME = prevHome
  if (prevSkip === undefined) delete process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION
  else process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION = prevSkip
  resetConfigCacheForTests()
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('release-manifest.service', () => {
  it('hydrate từ deployment-manifest.draft.json, chịu lỗi JSON hỏng, và phát hiện secret trong draft', async () => {
    const { tasksRoot } = makeTempEnv()
    const taskDir = path.join(tasksRoot, 'ACME-1042')
    fs.mkdirSync(taskDir, { recursive: true })

    // Invalid JSON draft falls back safely without crashing
    fs.writeFileSync(path.join(taskDir, 'deployment-manifest.draft.json'), '{ broken json', 'utf8')
    const brokenHydrated = await buildHydratedManifestDraft({
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      tasksRootOverride: tasksRoot,
      verificationExists: true,
    })
    assert.equal(brokenHydrated.aiDraftUsed, false)
    assert.ok(brokenHydrated.aiDraftWarnings.some((w) => w.includes('chưa hợp lệ')))

    // Valid draft with a token triggers Secret Guard warning and merges fields
    fs.writeFileSync(
      path.join(taskDir, 'deployment-manifest.draft.json'),
      JSON.stringify({
        checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
        dependencyOrder: ['orders-api', 'admin-web'],
        migration: {
          hasMigration: true,
          scripts: ['db/migrations/042_idempotency.sql'],
          rollbackSteps: 'DROP INDEX ux_orders_key;',
        },
        releaseNotesInternal: 'Add Bearer secret_tok_abc1234567890 header check',
        rollbackPlan: 'Redeploy v2026.12.10',
      }),
      'utf8',
    )
    const hydrated = await buildHydratedManifestDraft({
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      tasksRootOverride: tasksRoot,
    })
    assert.equal(hydrated.aiDraftUsed, true)
    assert.deepEqual(hydrated.dependencyOrder, ['orders-api', 'admin-web'])
    assert.equal(hydrated.migration.hasMigration, true)
    assert.ok(hydrated.aiDraftWarnings.some((w) => w.includes('Secret Guard')))
  })

  it('approveManifest bắt buộc rollback khi có migration, che secret qua secret-guard và phân tách theo workspaceRootHash', async () => {
    const { home, tasksRoot, manifestsPath } = makeTempEnv()
    await saveWorkflowPolicy({
      enabled: true,
      approvals: { minMrApprovals: 1, requireRollbackForMigration: true, maxCommitAgeWarningDays: 14 },
    })

    // Missing rollbackPlan + rollbackSteps when hasMigration: true must fail with 400
    await assert.rejects(
      () =>
        approveManifest(
          {
            issueKey: 'ACME-1042',
            migration: { hasMigration: true, scripts: ['db/001.sql'], rollbackSteps: '' },
            rollbackPlan: '',
          },
          { tasksRootOverride: tasksRoot, manifestsFileOverride: manifestsPath },
        ),
      (err: unknown) => err instanceof ApiError && err.status === 400,
    )

    // Approve with rollback + sensitive token in notes -> token redacted before ledger & 1-way export
    const approved = await approveManifest(
      {
        issueKey: 'ACME-1042',
        folderKey: 'ACME-1042',
        migration: {
          hasMigration: true,
          scripts: ['db/001.sql'],
          rollbackSteps: 'DROP TABLE temp_audit;',
        },
        releaseNotesInternal: 'Verified using Bearer ghp_1234567890abcdefghij1234567890123456',
        rollbackPlan: 'Rollback to tag v2026.12.10',
      },
      { tasksRootOverride: tasksRoot, manifestsFileOverride: manifestsPath },
    )
    assert.equal(approved.approvedByUser, true)
    assert.equal(approved.releaseNotesInternal.includes('ghp_'), false)

    const exportedPath = path.join(tasksRoot, 'ACME-1042', 'deployment-manifest.json')
    assert.equal(fs.existsSync(exportedPath), true)
    const exportedContent = fs.readFileSync(exportedPath, 'utf8')
    assert.equal(exportedContent.includes('ghp_'), false)

    // Partition isolation across two different workspaces sharing one release-manifests.json
    const otherTasksRoot = path.join(home, 'workspace-b', '.ai', 'tasks')
    fs.mkdirSync(otherTasksRoot, { recursive: true })
    assert.equal(listApprovedManifests({ tasksRootOverride: tasksRoot, manifestsFileOverride: manifestsPath }).length, 1)
    assert.equal(
      listApprovedManifests({ tasksRootOverride: otherTasksRoot, manifestsFileOverride: manifestsPath }).length,
      0,
    )
  })
})
