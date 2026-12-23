import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { reloadConfig } from '../config'
import { getActiveSubmissionsCount } from '../utils/active-submissions'
import type { SubtaskCreateMeta } from '../utils/us-breakdown'
import { createDefaultWorkflowPolicy } from '../utils/workflow-policy'
import type { ReleaseManifestRecord } from './release-manifest.service'
import {
  createBuildSubtasks,
  generateProdDeployPack,
  getReleaseReadiness,
  invalidateReleaseReadinessCache,
  patchReleaseManifestProdFields,
  previewBuildSubtasks,
} from './release-pack.service'

function sampleManifest(issueKey: string, svcName: string, repoId: string, deployOrder: number): ReleaseManifestRecord {
  return {
    schemaVersion: 1,
    issueKey,
    parentKey: 'ACME-1040',
    folderKey: issueKey,
    workspaceRootHash: 'h',
    checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
    services: [
      {
        repoId,
        repoName: svcName,
        branch: `feat/${issueKey}-${repoId}`,
        baseBranch: 'staging',
        headCommitSha: 'a1b2c3d4e5f6',
        role: 'backend',
        buildProfile: 'production',
        deployTarget: `prod/${svcName}`,
        deployOrder,
        dependsOn: [],
        changedFilesCount: 3,
      },
    ],
    dependencyOrder: [repoId],
    migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
    configChange: { hasConfigChange: false, keys: [], note: '' },
    releaseNotesInternal: 'Internal release note',
    releaseNotesUser: 'User release note',
    rollbackPlan: 'Redeploy v2026.12.10',
    rollbackTag: 'v2026.12.10',
    qcTag: 'qc-v1.4.2',
    aiDraftUsed: true,
    aiDraftWarnings: [],
    approvedByUser: true,
    approvedAt: '2026-12-22T09:00:00.000Z',
    updatedAt: '2026-12-22T09:00:00.000Z',
    exportedPath: null,
  }
}

describe('release-pack.service (DO-074)', () => {
  const tempDirs: string[] = []
  const prevHome = process.env.DEV_ORCHESTRATOR_HOME

  afterEach(() => {
    invalidateReleaseReadinessCache()
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome
    reloadConfig({ homeDir: prevHome, overrideEnv: true, migrateLegacy: false })
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('getReleaseReadiness batches stories via a single combined JQL query and partitions Ready for Prod vs On Staging', async () => {
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }
    let jqlCalls = 0
    let seenJql = ''

    const res = await getReleaseReadiness(
      { projectKey: 'ACME' },
      {
        readPolicy: () => policy,
        hasJiraPat: () => true,
        getJiraBaseUrl: () => 'https://jira.example.com',
        listManifests: () => [
          sampleManifest('ACME-1042', 'acme-core-api', 'be', 1),
          sampleManifest('ACME-1048', 'acme-admin-web', 'admin', 2),
        ],
        readVerificationStatus: () => 'PASS',
        searchIssues: async (jql) => {
          jqlCalls += 1
          seenJql = jql
          return [
            {
              key: 'ACME-1042',
              fields: {
                summary: 'Batch Receipt API',
                status: { name: 'Ready for Prod' },
                issuetype: { name: 'Story' },
                customfield_10020: ['com.atlassian.greenhopper.service.sprint.Sprint[id=42,name=Sprint 42,state=ACTIVE]'],
              },
            },
            {
              key: 'ACME-1048',
              fields: {
                summary: 'Decimal Rounding Fix',
                status: { name: 'On Staging' },
                issuetype: { name: 'Bug' },
              },
            },
          ]
        },
      },
    )

    assert.equal(jqlCalls, 1)
    assert.match(seenJql, /openSprints\(\)/)
    assert.match(seenJql, /Ready for Prod/)
    assert.match(seenJql, /On Staging/)
    assert.equal(res.sprintName, 'Sprint 42')
    assert.equal(res.readyForProd.length, 1)
    assert.equal(res.onStagingWatch.length, 1)
    assert.equal(res.readyForProd[0]!.issueKey, 'ACME-1042')
    assert.equal(res.onStagingWatch[0]!.issueKey, 'ACME-1048')
    assert.equal(res.services.length, 1)
    assert.equal(res.services[0]!.dor.status, 'ready')
  })

  it('previewBuildSubtasks detects existing [Build] subtask; createBuildSubtasks skips duplicate, wraps activeSubmissions, records mutations and handles Partial Success', async () => {
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }
    const manifests = [
      sampleManifest('ACME-1042', 'acme-core-api', 'be', 1),
      sampleManifest('ACME-1055', 'acme-billing-worker', 'worker', 2),
      sampleManifest('ACME-1056', 'acme-admin-web', 'admin', 3),
    ]
    const meta: SubtaskCreateMeta = {
      projectKey: 'ACME',
      parentKey: 'ACME-1100',
      parentSummary: '[PROD Deploy] Sprint 42',
      parentIssueType: 'Story',
      dailyTargetHours: 9,
      subtaskIssueTypes: [{ id: '10003', name: 'Sub-task' }],
      defaultIssueTypeId: '10003',
      inheritedComponents: [],
      inheritedPriority: 'High',
      availableComponents: [],
      availablePriorities: ['High'],
      supportsTimetracking: true,
      requiredCustomFields: [],
      canCreate: true,
      warning: null,
      existingSubtasks: [
        {
          key: 'ACME-1101',
          summary: '[Build] acme-admin-web',
          status: 'To Do',
          statusCategory: 'new',
          issueType: 'Sub-task',
          url: 'https://jira.example.com/browse/ACME-1101',
        },
      ],
    }

    const ioBase = {
      readPolicy: () => policy,
      hasJiraPat: () => false,
      listManifests: () => manifests,
      readVerificationStatus: () => 'PASS',
      getSubtaskMeta: async () => meta,
      runtimeSecrets: () => [],
    }

    const preview = await previewBuildSubtasks({ parentIssueKey: 'ACME-1100' }, ioBase)
    assert.equal(preview.items.length, 3)
    const adminPreview = preview.items.find((i) => i.serviceName === 'acme-admin-web')
    assert.equal(adminPreview?.alreadyExists, true)
    assert.equal(adminPreview?.existingKey, 'ACME-1101')

    const mutations: string[] = []
    let invalidated = 0
    let activeCountInsideBulk = 0

    const execRes = await createBuildSubtasks(
      { parentIssueKey: 'ACME-1100' },
      {
        ...ioBase,
        createBulkSubtasksFn: async (parentKey, payload) => {
          activeCountInsideBulk = getActiveSubmissionsCount()
          assert.equal(parentKey, 'ACME-1100')
          assert.equal(payload.items.length, 2) // Skipped acme-admin-web automatically
          return {
            parentKey,
            projectKey: 'ACME',
            issueTypeId: '10003',
            total: 2,
            createdCount: 1,
            failedCount: 1,
            results: [
              { index: 0, ok: true, key: 'ACME-1102', url: 'https://jira.example.com/browse/ACME-1102', summary: payload.items[0]!.summary },
              { index: 1, ok: false, summary: payload.items[1]!.summary, error: 'HTTP 400 Custom field missing' },
            ],
          }
        },
        recordMutation: (key) => mutations.push(key),
        invalidateCache: () => {
          invalidated += 1
        },
      },
    )

    assert.equal(getActiveSubmissionsCount(), 0)
    assert.equal(activeCountInsideBulk >= 1, true)
    assert.equal(execRes.ok, false)
    assert.equal(execRes.partialSuccess, true)
    assert.equal(execRes.createdCount, 1)
    assert.equal(execRes.skippedCount, 1)
    assert.equal(execRes.failedCount, 1)
    assert.equal(execRes.items.find((i) => i.serviceName === 'acme-core-api')?.status, 'created')
    assert.equal(execRes.items.find((i) => i.serviceName === 'acme-billing-worker')?.retryable, true)
    assert.equal(execRes.items.find((i) => i.serviceName === 'acme-admin-web')?.status, 'skipped')
    assert.equal(mutations.includes('ACME-1100'), true)
    assert.equal(mutations.includes('ACME-1102'), true)
    assert.equal(invalidated, 1)
  })

  it('patchReleaseManifestProdFields updates manifest atomically and generateProdDeployPack publishes redacted comment inside withActiveSubmission', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'release-pack-'))
    tempDirs.push(tmpHome)
    fs.mkdirSync(path.join(tmpHome, 'data'), { recursive: true })
    fs.writeFileSync(path.join(tmpHome, '.env'), 'PORT=3456\nALLOW_SELF_SIGNED_SSL=true\n', 'utf8')
    fs.writeFileSync(
      path.join(tmpHome, 'workspace.config.json'),
      JSON.stringify({
        schemaVersion: 2,
        jiraBaseUrl: 'https://jira.example.com',
        confluenceBaseUrl: 'https://confluence.example.com',
        aiTasksRoot: path.join(tmpHome, '.ai', 'tasks'),
        defaultBaseBranch: 'origin/staging',
        repos: [{ id: 'worker', name: 'acme-billing-worker', path: path.join(tmpHome, 'worker'), matchKeywords: ['[BE]'] }],
      }),
      'utf8',
    )
    process.env.DEV_ORCHESTRATOR_HOME = tmpHome
    reloadConfig({ homeDir: tmpHome, overrideEnv: true, migrateLegacy: false })

    const updated = await patchReleaseManifestProdFields(
      'ACME-1055',
      {
        previousProdTag: 'v2026.12.10',
        qcTag: 'qc-v1.4.2',
        migration: { hasMigration: true, scripts: ['db/001.sql'], rollbackSteps: 'DROP TABLE t;' },
        releaseNotesInternal: 'Mask glpat-test00000000000 in manifest',
        approvedByUser: true,
        servicePatch: {
          serviceName: 'acme-billing-worker',
          repoId: 'worker',
          deployOrder: 2,
          headCommitSha: 'abcdef123456',
          buildProfile: 'release',
          deployTarget: 'prod/worker',
        },
      },
      { manifestsFileOverride: path.join(tmpHome, 'data', 'release-manifests.json'), tasksRootOverride: path.join(tmpHome, '.ai', 'tasks') },
    )
    assert.equal(updated.rollbackTag, 'v2026.12.10')
    assert.equal(updated.releaseNotesInternal.includes('glpat-test00000000000'), false)
    assert.equal(updated.services[0]?.deployOrder, 2)

    const posted: Array<{ key: string; body: string }> = []
    const mutations: string[] = []
    let activeDuringComment = 0
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }

    const packRes = await generateProdDeployPack(
      { releaseTitle: '[PROD Deploy] Sprint 42', publishToIssueKey: 'ACME-1100' },
      {
        readPolicy: () => policy,
        hasJiraPat: () => false,
        listManifests: () => [updated],
        readVerificationStatus: () => 'PASS',
        addCommentFn: async (key, body) => {
          activeDuringComment = getActiveSubmissionsCount()
          posted.push({ key, body })
        },
        recordMutation: (key) => mutations.push(key),
        invalidateCache: () => {},
        runtimeSecrets: () => [],
      },
    )

    assert.equal(getActiveSubmissionsCount(), 0)
    assert.equal(activeDuringComment >= 1, true)
    assert.equal(packRes.publishedIssueKey, 'ACME-1100')
    assert.equal(posted.length, 1)
    assert.equal(posted[0]!.body.includes('glpat-test00000000000'), false)
    assert.equal(mutations.includes('ACME-1100'), true)
  })
})
