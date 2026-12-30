import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PipelineTaskRow } from '../types'
import { filterPipelineRows, formatDraftAgeLabel, highestSeverityTone } from './pipeline-radar'

const SAMPLE_ROWS: PipelineTaskRow[] = [
  {
    issueKey: 'ACME-1042',
    parentKey: 'ACME-1040',
    folderKey: 'ACME-1040',
    summary: 'Orders API receipt sync',
    jiraStatus: 'In Progress',
    jiraStatusCategory: 'indeterminate',
    bucket: 'active',
    dependsOnIssueKey: null,
    repos: [],
    aiArtifacts: {
      hasVerificationReport: true,
      hasHandover: true,
      verdict: 'PASS',
      checks: { build: true, test: true, runtime: true, edgeCases: true },
      uiNotTested: false,
      visualProofCount: 2,
      locked: false,
    },
    mrs: { devMr: null, stagingMr: null, draftAgeDays: 7 },
    flags: ['dev_drift', 'draft_stale'],
    needsAction: true,
    nextAction: { kind: 'sync_dev_branch', label: 'Sync -dev', tone: 'warning' },
    updatedAt: '2026-12-18T09:00:00.000Z',
  },
  {
    issueKey: 'ACME-1055',
    parentKey: null,
    folderKey: 'ACME-1055',
    summary: 'Billing cleanup done',
    jiraStatus: 'Done',
    jiraStatusCategory: 'done',
    bucket: 'done_cleanup',
    dependsOnIssueKey: null,
    repos: [],
    aiArtifacts: {
      hasVerificationReport: true,
      hasHandover: true,
      verdict: 'PASS',
      checks: { build: true, test: true, runtime: true, edgeCases: true },
      uiNotTested: false,
      visualProofCount: 1,
      locked: false,
    },
    mrs: { devMr: null, stagingMr: null, draftAgeDays: null },
    flags: [],
    needsAction: false,
    nextAction: { kind: 'open_workspace', label: 'Xem lại', tone: 'neutral' },
    updatedAt: '2026-12-24T09:00:00.000Z',
  },
]

describe('pipeline-radar pure helpers', () => {
  it('filters by bucket, flag and search query', () => {
    assert.equal(filterPipelineRows(SAMPLE_ROWS, 'active', 'all').length, 1)
    assert.equal(filterPipelineRows(SAMPLE_ROWS, 'done_cleanup', 'all').length, 1)
    assert.equal(filterPipelineRows(SAMPLE_ROWS, 'active', 'dev_drift').length, 1)
    assert.equal(filterPipelineRows(SAMPLE_ROWS, 'active', 'staging_conflict').length, 0)
    assert.equal(filterPipelineRows(SAMPLE_ROWS, 'active', 'all', 'receipt').length, 1)
  })

  it('formats Draft MR age and calculates highest severity tone', () => {
    assert.equal(formatDraftAgeLabel(null), null)
    assert.equal(formatDraftAgeLabel(0), 'Hôm nay')
    assert.equal(formatDraftAgeLabel(1), '1 ngày')
    assert.equal(formatDraftAgeLabel(7), '7 ngày')
    assert.equal(highestSeverityTone(['dev_drift', 'staging_conflict']), 'danger')
    assert.equal(highestSeverityTone(['draft_stale']), 'warning')
    assert.equal(highestSeverityTone([]), 'neutral')
  })
})
