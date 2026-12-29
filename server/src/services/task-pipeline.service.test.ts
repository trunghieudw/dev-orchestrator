import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, it } from 'node:test'
import { resolveEffectiveStgFreeze } from '../utils/hotfix-rules'
import { createDefaultWorkflowPolicy } from '../utils/workflow-policy'
import type { ServerEventName } from './event-hub'
import type { ReleaseManifestRecord } from './release-manifest.service'
import { TaskPipelineService } from './task-pipeline.service'

const execFileAsync = promisify(execFile)

function makeManifest(overrides: Partial<ReleaseManifestRecord>): ReleaseManifestRecord {
  return {
    schemaVersion: 1,
    issueKey: 'ACME-1042',
    folderKey: 'ACME-1042',
    workspaceRootHash: 'hash123',
    checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
    services: [{ repoId: 'be', repoName: 'orders-api', branch: 'feature/ACME-1042-api', role: 'backend' }],
    dependencyOrder: ['be'],
    migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
    configChange: { hasConfigChange: false, keys: [], note: '' },
    releaseNotesInternal: 'Receipt idempotency',
    releaseNotesUser: '',
    rollbackPlan: '',
    aiDraftUsed: false,
    aiDraftWarnings: [],
    approvedByUser: true,
    updatedAt: new Date('2026-12-20T09:00:00.000Z').toISOString(),
    ...overrides,
  }
}

describe('TaskPipelineService (Live Task Radar)', () => {
  it('dedupes artifact polling and reacts cleanly to jira:sync-events without leaving open handles', async () => {
    const published: Array<{ event: ServerEventName; data: unknown }> = []
    let hubListener: ((event: ServerEventName, data: unknown) => void) | null = null
    let sigVersion = 'v1'

    const policy = {
      ...createDefaultWorkflowPolicy(),
      enabled: true,
      automationLevel: 'smart_auto' as const,
    }

    const svc = new TaskPipelineService({
      readWorkflowPolicy: () => policy,
      listManifests: () => [
        makeManifest({ issueKey: 'ACME-1042', folderKey: 'ACME-1042' }),
        makeManifest({ issueKey: 'ACME-1043', folderKey: 'ACME-1043' }),
      ],
      getJiraSnapshot: (key) => ({
        key,
        summary: `Task ${key}`,
        status: key === 'ACME-1043' ? 'Done' : 'In Progress',
        statusCategory: key === 'ACME-1043' ? 'done' : 'indeterminate',
        updated: '2026-12-25T08:00:00.000Z',
      }),
      readArtifacts: (folderKey) => ({
        folderKey,
        hasVerificationReport: sigVersion === 'v2',
        hasHandover: false,
        verification: {
          verdict: sigVersion === 'v2' ? 'PASS' : 'PARTIAL',
          checks: { build: true, test: true, runtime: sigVersion === 'v2', edgeCases: false },
          uiNotTested: false,
        },
        screenshotCount: sigVersion === 'v2' ? 1 : 0,
        assetCount: 0,
        totalVisualProofCount: sigVersion === 'v2' ? 1 : 0,
        signature: `${folderKey}|${sigVersion}`,
        mtimeMs: 1000,
        locked: false,
      }),
      getRepos: () => [],
      getEffectiveFreeze: (p) => resolveEffectiveStgFreeze(p, []),
      publishEvent: (event, data) => published.push({ event, data }),
      subscribeEventHub: (listener) => {
        hubListener = listener
        return () => {
          hubListener = null
        }
      },
      isDemoMode: () => false,
      now: () => Date.parse('2026-12-25T09:00:00.000Z'),
    })

    svc.start()
    assert.ok(hubListener)

    // Initial poll records baseline; repeated poll with same signature emits nothing
    svc.pollArtifactsOnce()
    assert.equal(published.length, 0)
    svc.pollArtifactsOnce()
    assert.equal(published.length, 0)

    // Signature change emits artifact-ready + snapshot-updated once
    sigVersion = 'v2'
    const changed = svc.pollArtifactsOnce()
    assert.equal(changed.length, 2)
    assert.ok(published.some((e) => e.event === 'pipeline:artifact-ready'))
    assert.ok(published.some((e) => e.event === 'pipeline:snapshot-updated'))

    // Simulate Jira Re-Open event -> adds reopen_pending flag
    const cb = hubListener as ((event: ServerEventName, data: unknown) => void) | null
    cb?.('jira:sync-events', {
      events: [{ issueKey: 'ACME-1042', type: 'status', toStatus: 'Re-Open' }],
    })
    const radar = await svc.getRadar({ refresh: true })
    const row1042 = radar.rows.find((r) => r.issueKey === 'ACME-1042')
    const row1043 = radar.rows.find((r) => r.issueKey === 'ACME-1043')
    assert.equal(row1042?.flags.includes('reopen_pending'), true)
    assert.equal(row1043?.bucket, 'done_cleanup')

    svc.stop()
    assert.equal(hubListener, null)
  })

  it('rolls up multi-repo BE/FE alerts and detects dev_drift via real temp Git repo', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-git-'))
    const git = (args: string[]) => execFileAsync('git', args, { cwd: tmpDir, shell: false })
    try {
      await git(['init', '-b', 'staging'])
      await git(['config', 'user.email', 'dev@acme.local'])
      await git(['config', 'user.name', 'ACME Dev'])
      fs.writeFileSync(path.join(tmpDir, 'base.txt'), 'base\n')
      await git(['add', '.'])
      await git(['commit', '-m', 'init'])
      await git(['checkout', '-b', 'develop'])
      await git(['checkout', 'staging'])
      await git(['checkout', '-b', 'feature/ACME-2001-api'])
      fs.writeFileSync(path.join(tmpDir, 'c1.txt'), 'c1\n')
      await git(['add', '.'])
      await git(['commit', '-m', '[ACME-2001] - commit 1'])
      await git(['checkout', '-b', 'feature/ACME-2001-api-dev', 'develop'])
      // Intentionally do NOT cherry-pick commit 1 -> dev_drift = 1!

      const policy = { ...createDefaultWorkflowPolicy(), enabled: true, workflowMode: 'diverged_dev_draft' as const }
      const svc = new TaskPipelineService({
        readWorkflowPolicy: () => policy,
        listManifests: () => [
          makeManifest({
            issueKey: 'ACME-2001',
            services: [
              { repoId: 'be', repoName: 'orders-api', branch: 'feature/ACME-2001-api', role: 'backend' },
              { repoId: 'fe', repoName: 'billing-web', branch: 'feature/ACME-2001-ui', role: 'frontend' },
            ],
            stagingMr: {
              iid: 88,
              webUrl: 'https://gitlab.example.com/acme/orders-api/-/merge_requests/88',
              sourceBranch: 'feature/ACME-2001-api',
              targetBranch: 'staging',
              isDraft: true,
              repoId: 'be',
            },
            updatedAt: '2026-12-18T09:00:00.000Z',
          }),
        ],
        getJiraSnapshot: () => ({
          key: 'ACME-2001',
          summary: 'Multi-repo billing',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          updated: '2026-12-24T09:00:00.000Z',
        }),
        readArtifacts: (folderKey) => ({
          folderKey,
          hasVerificationReport: true,
          hasHandover: true,
          verification: {
            verdict: 'PASS',
            checks: { build: true, test: true, runtime: true, edgeCases: true },
            uiNotTested: false,
          },
          screenshotCount: 1,
          assetCount: 0,
          totalVisualProofCount: 1,
          signature: 'ok',
          mtimeMs: 1,
          locked: false,
        }),
        getRepos: () => [{ id: 'be', name: 'orders-api', path: tmpDir, matchKeywords: ['be'] }],
        getEffectiveFreeze: (p) => resolveEffectiveStgFreeze(p, []),
        publishEvent: () => {},
        subscribeEventHub: () => () => {},
        isDemoMode: () => false,
        now: () => Date.parse('2026-12-25T09:00:00.000Z'),
      })

      const radar = await svc.getRadar({ refresh: true })
      const row = radar.rows[0]!
      assert.equal(row.flags.includes('dev_drift'), true)
      assert.equal(row.flags.includes('draft_stale'), true)
      assert.equal(row.repos[0]?.unappliedDevCommits, 1)
      assert.equal(row.needsAction, true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
