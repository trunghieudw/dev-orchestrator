import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ReleaseManifestRecord } from '../services/release-manifest.service'
import { createDefaultWorkflowPolicy } from './workflow-policy'
import {
  aggregateReleaseServices,
  buildProdDeployPackMarkdown,
  buildServiceSubtaskSpec,
  detectDependencyIssues,
  evaluateServiceDor,
  type AggregatedReleaseService,
} from './release-dor'

function makeManifest(overrides: Partial<ReleaseManifestRecord> = {}): ReleaseManifestRecord {
  return {
    schemaVersion: 1,
    issueKey: 'ACME-1042',
    parentKey: 'ACME-1040',
    folderKey: 'ACME-1042',
    workspaceRootHash: 'hash',
    checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
    services: [
      {
        repoId: 'be',
        repoName: 'acme-core-api',
        branch: 'feat/ACME-1042-api',
        baseBranch: 'staging',
        headCommitSha: 'a1b2c3d4e5f6',
        role: 'backend',
        buildProfile: 'production',
        deployTarget: 'prod/acme-core-api',
        deployOrder: 1,
        dependsOn: [],
        changedFilesCount: 4,
      },
    ],
    dependencyOrder: ['be'],
    migration: {
      hasMigration: true,
      scripts: ['db/migrations/20261220_receipt.sql'],
      rollbackSteps: 'DROP INDEX ux_receipt;',
    },
    configChange: { hasConfigChange: false, keys: [], note: '' },
    releaseNotesInternal: 'Add idempotency header check',
    releaseNotesUser: 'Prevent duplicate batch receipts',
    rollbackPlan: 'Redeploy previous tag',
    rollbackTag: 'v2026.12.10',
    qcTag: 'qc-v1.4.2',
    aiDraftUsed: true,
    aiDraftWarnings: [],
    approvedByUser: true,
    approvedAt: '2026-12-22T09:00:00.000Z',
    updatedAt: '2026-12-22T09:00:00.000Z',
    exportedPath: null,
    ...overrides,
  }
}

describe('release-dor (DO-074)', () => {
  const policy = { ...createDefaultWorkflowPolicy(), enabled: true }

  it('evaluateServiceDor scores ready(100) when complete, blocked when missing migrationRollback/previousProdTag/qcTag, warning when missing releaseNotes', () => {
    const manifest = makeManifest()
    const readyEval = evaluateServiceDor({
      service: manifest.services[0]!,
      manifest,
      verificationStatus: 'PASS',
      policy,
    })
    assert.equal(readyEval.status, 'ready')
    assert.equal(readyEval.score, 100)

    const noRollbackManifest = makeManifest({
      migration: { hasMigration: true, scripts: ['up.sql'], rollbackSteps: '' },
      rollbackTag: '',
      qcTag: 'bad-tag',
    })
    const blockedEval = evaluateServiceDor({
      service: noRollbackManifest.services[0]!,
      manifest: noRollbackManifest,
      verificationStatus: 'PASS',
      policy,
    })
    assert.equal(blockedEval.status, 'blocked')
    assert.equal(blockedEval.checks.find((c) => c.id === 'migrationPair')?.severity, 'fail')
    assert.equal(blockedEval.checks.find((c) => c.id === 'previousProdTag')?.severity, 'fail')
    assert.equal(blockedEval.checks.find((c) => c.id === 'qcTag')?.severity, 'fail')

    const missingNotesManifest = makeManifest({
      releaseNotesInternal: '',
      releaseNotesUser: '',
    })
    const warnEval = evaluateServiceDor({
      service: missingNotesManifest.services[0]!,
      manifest: missingNotesManifest,
      verificationStatus: 'PASS',
      policy,
    })
    assert.equal(warnEval.status, 'warning')
    assert.equal(warnEval.checks.find((c) => c.id === 'releaseNotes')?.severity, 'warn')
  })

  it('aggregateReleaseServices deduplicates same service across 2 USs and detectDependencyIssues flags cycles and inverted deployOrder', () => {
    const m1 = makeManifest({ issueKey: 'ACME-1042' })
    const m2 = makeManifest({
      issueKey: 'ACME-1055',
      folderKey: 'ACME-1055',
      services: [
        {
          repoId: 'be',
          repoName: 'acme-core-api',
          headCommitSha: 'ffeeddccbbaa',
          buildProfile: 'production',
          deployTarget: 'prod/acme-core-api',
          deployOrder: 1,
        },
        {
          repoId: 'admin',
          repoName: 'acme-admin-web',
          headCommitSha: '112233445566',
          buildProfile: 'production',
          deployTarget: 'prod/acme-admin-web',
          deployOrder: 2,
          dependsOn: ['acme-core-api'],
        },
      ],
      dependencyOrder: ['be', 'admin'],
    })

    const agg = aggregateReleaseServices(
      [
        { issueKey: 'ACME-1042', summary: 'US 1', status: 'Ready for Prod', manifest: m1, verificationStatus: 'PASS' },
        { issueKey: 'ACME-1055', summary: 'US 2', status: 'Ready for Prod', manifest: m2, verificationStatus: 'PASS' },
      ],
      policy,
    )
    assert.equal(agg.services.length, 2)
    assert.deepEqual(agg.services[0]!.issueKeys, ['ACME-1042', 'ACME-1055'])
    assert.equal(agg.dependencyIssues.length, 0)

    const cyclic: AggregatedReleaseService[] = [
      { ...agg.services[0]!, deployOrder: 2, dependsOn: ['acme-admin-web'] },
      { ...agg.services[1]!, deployOrder: 1, dependsOn: ['acme-core-api'] },
    ]
    const depIssues = detectDependencyIssues(cyclic)
    assert.ok(depIssues.some((i) => i.type === 'cycle' && i.severity === 'fail'))
    assert.ok(depIssues.some((i) => i.type === 'order_conflict' && i.severity === 'fail'))
  })

  it('buildServiceSubtaskSpec and buildProdDeployPackMarkdown auto-redact PAT/Bearer secrets via secret-guard', () => {
    const m = makeManifest({
      configChange: {
        hasConfigChange: true,
        keys: ['BILLING_WEBHOOK_TOKEN'],
        note: 'Do not leak glpat-test00000000000 or Bearer eySecretToken999',
      },
      releaseNotesInternal: 'Secret bearer-runtime-val-987 must be redacted',
    })
    const { services, dependencyIssues } = aggregateReleaseServices(
      [{ issueKey: 'ACME-1042', summary: 'Receipt API', status: 'Ready for Prod', manifest: m, verificationStatus: 'PASS' }],
      policy,
    )

    const subSpec = buildServiceSubtaskSpec(services[0]!, {
      releaseTitle: 'Sprint 42 Prod',
      runtimeSecrets: ['bearer-runtime-val-987'],
    })
    assert.equal(subSpec.summary, '[Build] acme-core-api')
    assert.equal(subSpec.description.includes('glpat-test00000000000'), false)
    assert.equal(subSpec.description.includes('eySecretToken999'), false)
    assert.equal(subSpec.redactedCount >= 2, true)

    const pack = buildProdDeployPackMarkdown({
      releaseTitle: '[PROD Deploy] Sprint 42',
      sprintName: 'Sprint 42',
      releaseWindowLabel: 'Thu 21:00-23:00',
      stories: [{ issueKey: 'ACME-1042', summary: 'Receipt API', status: 'Ready for Prod', manifest: m, verificationStatus: 'PASS' }],
      services,
      dependencyIssues,
      runtimeSecrets: ['bearer-runtime-val-987'],
    })
    assert.match(pack.markdown, /## 2\. Thứ tự Deploy từng Service/)
    assert.match(pack.markdown, /## 6\. Checklist Rollback nhanh/)
    assert.equal(pack.markdown.includes('bearer-runtime-val-987'), false)
    assert.equal(pack.markdown.includes('glpat-test00000000000'), false)
    assert.equal(pack.redactedCount >= 2, true)
  })
})
