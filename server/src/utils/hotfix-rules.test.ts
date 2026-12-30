import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ReleaseManifestRecord } from '../services/release-manifest.service'
import { createDefaultWorkflowPolicy } from './workflow-policy'
import {
  buildPostMortemMarkdown,
  buildRollbackRunbookMarkdown,
  computeHotfixSlaStatus,
  resolveEffectiveStgFreeze,
  validateHotfixMandatoryFields,
} from './hotfix-rules'

function makeManifestForRollback(): ReleaseManifestRecord {
  return {
    schemaVersion: 1,
    issueKey: 'ACME-1042',
    parentKey: 'ACME-1040',
    folderKey: 'ACME-1042',
    workspaceRootHash: 'h',
    checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
    services: [
      {
        repoId: 'be',
        repoName: 'acme-core-api',
        deployOrder: 1,
        deployTarget: 'prod/orders-api',
        qcTag: 'qc-v1.4.2',
        previousProdTag: 'v2026.12.10',
      },
      {
        repoId: 'worker',
        repoName: 'acme-billing-worker',
        deployOrder: 2,
        deployTarget: 'prod/billing-worker',
        qcTag: 'qc-v1.4.2',
        previousProdTag: 'v2026.12.10',
      },
      {
        repoId: 'admin',
        repoName: 'acme-admin-web',
        deployOrder: 3,
        deployTarget: 'prod/admin-web',
        qcTag: 'qc-v1.4.2',
        previousProdTag: '',
      },
    ],
    dependencyOrder: ['be', 'worker', 'admin'],
    migration: {
      hasMigration: true,
      scripts: ['db/20261221_receipt.sql'],
      rollbackSteps: 'DROP INDEX ux_receipt_key;',
    },
    configChange: {
      hasConfigChange: true,
      keys: ['IDEMPOTENCY_STRICT'],
      note: 'Do not leak glpat-test00000000000',
    },
    releaseNotesInternal: 'Internal',
    releaseNotesUser: 'User',
    rollbackPlan: 'Redeploy v2026.12.10',
    rollbackTag: null,
    qcTag: 'qc-v1.4.2',
    aiDraftUsed: true,
    aiDraftWarnings: [],
    approvedByUser: true,
    approvedAt: '2026-12-22T09:00:00.000Z',
    updatedAt: '2026-12-22T09:00:00.000Z',
    exportedPath: null,
  }
}

describe('hotfix-rules (DO-075, DO-076)', () => {
  const policy = { ...createDefaultWorkflowPolicy(), enabled: true }

  it('validateHotfixMandatoryFields enforces all 4 required fields', () => {
    const empty = validateHotfixMandatoryFields({})
    assert.equal(empty.valid, false)
    assert.deepEqual(empty.missingFields, ['reason', 'impact', 'linkedBug', 'expeditedReason'])

    const partial = validateHotfixMandatoryFields({ reason: 'Timeout', impact: 'Checkout 500' })
    assert.equal(partial.valid, false)
    assert.deepEqual(partial.missingFields, ['linkedBug', 'expeditedReason'])

    const ok = validateHotfixMandatoryFields({
      reason: 'Null pointer on zero-tax receipt',
      impact: '5% warehouse receipts fail on PROD',
      linkedBug: 'ACME-1098',
      expeditedReason: 'Blocking daily billing settlement',
    })
    assert.equal(ok.valid, true)
    assert.deepEqual(ok.missingFields, [])
  })

  it('computeHotfixSlaStatus computes on_track, warning and breached for critical and high', () => {
    const now = new Date('2026-12-23T12:00:00.000Z')

    const onTrack = computeHotfixSlaStatus({
      severity: 'critical',
      startedAt: '2026-12-23T11:15:00.000Z',
      policy,
      now,
    })
    assert.equal(onTrack.targetMinutes, 120)
    assert.equal(onTrack.elapsedMinutes, 45)
    assert.equal(onTrack.remainingMinutes, 75)
    assert.equal(onTrack.status, 'on_track')

    const warning = computeHotfixSlaStatus({
      severity: 'critical',
      startedAt: '2026-12-23T10:20:00.000Z',
      policy,
      now,
    })
    assert.equal(warning.status, 'warning')

    const breached = computeHotfixSlaStatus({
      severity: 'high',
      startedAt: '2026-12-23T07:30:00.000Z',
      policy,
      now,
    })
    assert.equal(breached.targetMinutes, 240)
    assert.equal(breached.status, 'breached')
  })

  it('resolveEffectiveStgFreeze covers none, manual, jira_live_sync, both and manualUnfreezeOverride', () => {
    const hotfixes = [
      {
        issueKey: 'ACME-1099',
        summary: 'Emergency checkout fix',
        status: 'In Progress',
        severity: 'critical' as const,
        createdAt: '2026-12-23T11:00:00.000Z',
      },
    ]

    const none = resolveEffectiveStgFreeze(policy, [])
    assert.equal(none.active, false)
    assert.equal(none.source, 'none')

    const live = resolveEffectiveStgFreeze(policy, hotfixes)
    assert.equal(live.active, true)
    assert.equal(live.source, 'jira_live_sync')
    assert.deepEqual(live.activeHotfixKeys, ['ACME-1099'])

    const manual = resolveEffectiveStgFreeze(
      { stgFreeze: { ...policy.stgFreeze, manualOverride: true, reason: 'QA freeze' } },
      [],
    )
    assert.equal(manual.active, true)
    assert.equal(manual.source, 'manual')

    const both = resolveEffectiveStgFreeze(
      { stgFreeze: { ...policy.stgFreeze, manualOverride: true, reason: 'QA freeze' } },
      hotfixes,
    )
    assert.equal(both.active, true)
    assert.equal(both.source, 'both')

    const unfreeze = resolveEffectiveStgFreeze(
      { stgFreeze: { ...policy.stgFreeze, manualOverride: false, manualUnfreezeOverride: true, reason: 'Hotfix isolated' } },
      hotfixes,
    )
    assert.equal(unfreeze.active, false)
    assert.equal(unfreeze.overriddenOff, true)
  })

  it('buildRollbackRunbookMarkdown reverses deployOrder, flags missing tags and redacts secrets; buildPostMortemMarkdown redacts secrets', () => {
    const runbook = buildRollbackRunbookMarkdown({
      issueKey: 'ACME-1042',
      manifest: makeManifestForRollback(),
      reason: 'Bearer secret-bearer-999 spike',
    })
    assert.deepEqual(
      runbook.servicesOrderedForRollback.map((s) => s.serviceName),
      ['acme-admin-web', 'acme-billing-worker', 'acme-core-api'],
    )
    assert.deepEqual(runbook.missingPreviousProdTags, ['acme-admin-web'])
    assert.equal(runbook.markdown.includes('glpat-test00000000000'), false)
    assert.equal(runbook.markdown.includes('secret-bearer-999'), false)
    assert.equal(runbook.redactedCount >= 2, true)

    const pm = buildPostMortemMarkdown({
      hotfixIssueKey: 'ACME-1099',
      summary: 'Checkout timeout',
      hotfixMeta: {
        reason: 'Missing index with token glpat-test00000000000',
        impact: 'Orders delayed',
        linkedBug: 'ACME-1098',
        expeditedReason: 'Revenue impact',
      },
      followupIssueKey: 'ACME-1120',
      rollbackServices: runbook.servicesOrderedForRollback,
    })
    assert.match(pm.markdown, /## 1\. Tóm tắt sự cố & SLA/)
    assert.match(pm.markdown, /ACME-1120/)
    assert.equal(pm.markdown.includes('glpat-test00000000000'), false)
    assert.equal(pm.redactedCount >= 1, true)
  })
})
