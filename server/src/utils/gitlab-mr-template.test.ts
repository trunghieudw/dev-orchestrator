import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createDefaultWorkflowPolicy } from './workflow-policy'
import {
  buildDualMrsJiraComment,
  buildEnterpriseMrPayload,
  buildQcTagJiraComment,
  suggestNextQcTag,
} from './gitlab-mr-template'

describe('gitlab-mr-template (DO-073)', () => {
  it('buildEnterpriseMrPayload renders 6-section Mục 5.6 template and redacts secrets via secret-guard', () => {
    const built = buildEnterpriseMrPayload({
      issueKey: 'ACME-1042',
      parentKey: 'ACME-1040',
      summary: 'Idempotent receipt API glpat-test00000000000',
      jiraUrl: 'https://jira.example.com/browse/ACME-1042',
      sourceBranch: 'feat/ACME-1042-receipt-api',
      targetBranch: 'staging',
      isStagingTarget: true,
      repoName: 'acme-core-api',
      manifest: {
        dependencyOrder: ['be', 'admin'],
        migration: {
          hasMigration: true,
          scripts: ['db/20261222_idempotency.sql'],
          rollbackSteps: 'DROP INDEX ux_receipt_key;',
        },
        configChange: {
          hasConfigChange: true,
          keys: ['RECEIPT_STRICT_IDEMPOTENCY'],
          note: 'Runtime secret bearer-secret-value-9999',
        },
        releaseNotesInternal: 'Add header check',
        releaseNotesUser: 'Prevent duplicate receipts',
        rollbackPlan: 'Redeploy v2026.12.10',
        rollbackTag: 'v2026.12.10',
      },
      verification: {
        exists: true,
        status: 'PASS',
        checkedCount: 3,
        totalChecks: 3,
        previewMarkdown: '- [x] Build PASS\n- [x] Unit test PASS',
      },
      runtimeSecrets: ['bearer-secret-value-9999'],
    })

    assert.equal(built.title.startsWith('[ACME-1042][STG] '), true)
    assert.equal(built.title.includes('glpat-test00000000000'), false)
    assert.match(built.description, /## 1\. Link Jira & Nhánh/)
    assert.match(built.description, /## 3\. Bằng chứng tự kiểm/)
    assert.match(built.description, /## 4\. DB Migration/)
    assert.match(built.description, /db\/20261222_idempotency\.sql/)
    assert.match(built.description, /## 5\. Env \/ Config \/ Feature Flag/)
    assert.match(built.description, /## 6\. Ảnh hưởng module khác & Rollback Plan/)
    assert.equal(built.description.includes('bearer-secret-value-9999'), false)
    assert.equal(built.redactedCount >= 2, true)
  })

  it('suggestNextQcTag increments semver patch safely and falls back to qc-v1.0.0', () => {
    const policy = createDefaultWorkflowPolicy()
    assert.equal(suggestNextQcTag('qc-v1.4.2', policy), 'qc-v1.4.3')
    assert.equal(suggestNextQcTag(null, policy), 'qc-v1.0.0')
    assert.equal(suggestNextQcTag('not-matching-pattern', policy), 'qc-v1.0.0')
  })

  it('buildQcTagJiraComment formats staging tag message and redacts secrets', () => {
    const built = buildQcTagJiraComment({
      issueKey: 'acme-1042',
      tagName: 'qc-v1.4.3',
      stagingStatusName: 'On Staging',
      mrUrls: ['https://gitlab.example.com/acme/be/-/merge_requests/109'],
      notes: 'Token glpat-test00000000000 removed',
    })
    assert.match(built.comment, /qc-v1\.4\.3/)
    assert.match(built.comment, /ACME-1042/)
    assert.match(built.comment, /On Staging/)
    assert.equal(built.comment.includes('glpat-test00000000000'), false)
    assert.equal(built.redactedCount >= 1, true)
  })

  it('buildEnterpriseMrPayload supports Draft: prefix, dash format, and dependsOnIssueKey on line 1', () => {
    const built = buildEnterpriseMrPayload({
      issueKey: 'ACME-1060',
      summary: 'Implement invoice export',
      sourceBranch: 'feature/ACME-1060-invoice',
      targetBranch: 'staging',
      isStagingTarget: true,
      isDraft: true,
      mrTitleFormat: 'dash',
      dependsOnIssueKey: 'ACME-1055',
    })
    assert.equal(built.title, 'Draft: [ACME-1060] - Implement invoice export')
    assert.equal(built.description.startsWith('Phụ thuộc: ACME-1055'), true)
  })

  it('buildDualMrsJiraComment lists develop MR, Draft staging MR, and replaced old MR with secret redaction', () => {
    const built = buildDualMrsJiraComment({
      issueKey: 'ACME-1060',
      repoName: 'BE API',
      repoRole: 'backend',
      devMrUrl: 'https://gitlab.example.com/acme/be/-/merge_requests/201',
      stagingMrUrl: 'https://gitlab.example.com/acme/be/-/merge_requests/202',
      stagingIsDraft: true,
      replacedOldMrUrl: 'https://gitlab.example.com/acme/be/-/merge_requests/200',
      dependsOnIssueKey: 'ACME-1055',
    })
    assert.match(built.comment, /\[BE API \(BACKEND\)\]/)
    assert.match(built.comment, /Phụ thuộc:\*\* ACME-1055/)
    assert.match(built.comment, /Draft — giữ tới khi Ready Staging/)
    assert.match(built.comment, /Đã đóng MR cũ/)
  })
})
