import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildMergePreviewDraftText, computeSourceKeysForMerge, isSubtaskAlreadyClosed } from './merge-subtasks'

describe('client merge-subtasks utilities', () => {
  it('computes source keys cleanly for both existing-target and new-target modes', () => {
    const sources = [{ key: 'ERP-5931' }, { key: 'ERP-5932' }, { key: 'ERP-5933' }]
    assert.deepEqual(computeSourceKeysForMerge(sources, 'existing', 'ERP-5932'), ['ERP-5931', 'ERP-5933'])
    assert.deepEqual(computeSourceKeysForMerge(sources, 'new', 'ERP-5932'), ['ERP-5931', 'ERP-5932', 'ERP-5933'])
  })

  it('reorders summary/description when switching which Sub-task is the Target', () => {
    const draft = buildMergePreviewDraftText(
      [
        {
          key: 'ERP-5931',
          summary: '[BE] Validate batch',
          status: 'To Do',
          statusCategory: 'new',
          issueType: 'Sub-task',
          url: 'https://jira.example.com/browse/ERP-5931',
          descriptionMarkdown: 'Spec A',
          originalEstimate: '2h',
          originalEstimateSeconds: 7200,
          timeSpentSeconds: 0,
          worklogCount: 0,
          attachmentCount: 0,
          components: [],
          priority: null,
          labels: [],
          canEdit: true,
          canTransition: true,
          transitions: [],
          suggestedCloseTransitionId: null,
        },
        {
          key: 'ERP-5932',
          summary: '[BE] Save receipt history',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          issueType: 'Sub-task',
          url: 'https://jira.example.com/browse/ERP-5932',
          descriptionMarkdown: 'Spec B',
          originalEstimate: '1h 30m',
          originalEstimateSeconds: 5400,
          timeSpentSeconds: 3600,
          worklogCount: 1,
          attachmentCount: 0,
          components: [],
          priority: null,
          labels: [],
          canEdit: true,
          canTransition: true,
          transitions: [],
          suggestedCloseTransitionId: null,
        },
      ],
      'ERP-5932',
    )

    assert.equal(draft.summary, '[BE] Save receipt history & Validate batch')
    assert.ok(draft.description.indexOf('[ERP-5932]') < draft.description.indexOf('[ERP-5931]'))
  })

  it('detects already-closed subtasks cleanly', () => {
    assert.equal(isSubtaskAlreadyClosed({ status: 'Cancelled', statusCategory: 'done' }), true)
    assert.equal(isSubtaskAlreadyClosed({ status: 'Đã hủy', statusCategory: null }), true)
    assert.equal(isSubtaskAlreadyClosed({ status: 'In Progress', statusCategory: 'indeterminate' }), false)
  })
})
