import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildMergedSubtaskDescription,
  buildMergedSubtaskSummary,
  buildSourceMergeComment,
  buildTargetMergeFields,
  pickCloseMergeTransition,
  pickRelateLinkTypeName,
  sumSubtaskOriginalEstimates,
} from './merge-subtasks'

describe('merge-subtasks utilities', () => {
  it('picks Cancel/Rejected/Closed transitions ahead of Done when closing merged sources', () => {
    assert.equal(
      pickCloseMergeTransition([
        { id: '11', name: 'In Progress', toName: 'In Progress', toCategory: 'inprogress' },
        { id: '31', name: 'Done', toName: 'Done', toCategory: 'done' },
        { id: '41', name: 'Cancel Task', toName: 'Cancelled', toCategory: 'done' },
      ])?.id,
      '41',
    )

    assert.equal(
      pickCloseMergeTransition([
        { id: '21', name: 'Done', toName: 'Done', toCategory: 'done' },
        { id: '22', name: 'Đóng task', toName: 'Closed', toCategory: 'done' },
      ])?.id,
      '22',
    )

    assert.equal(
      pickCloseMergeTransition([{ id: '31', name: 'Hoàn thành', toName: 'Done', toCategory: 'done' }])?.id,
      '31',
    )
  })

  it('builds merged summary, summed estimate, and Secret-Guarded descriptions', () => {
    const items = [
      {
        key: 'ERP-5931',
        summary: '[BE] Validate lot number',
        descriptionMarkdown: 'Check lot duplicates.\nHeader: Bearer secret-demo-1234',
        originalEstimate: '2h',
        originalEstimateSeconds: 7200,
      },
      {
        key: 'ERP-5932',
        summary: '[BE] Save receipt history',
        descriptionMarkdown: 'Persist audit trail.',
        originalEstimate: '1h 30m',
        originalEstimateSeconds: 5400,
      },
    ]

    assert.equal(buildMergedSubtaskSummary(items, 'ERP-5931'), '[BE] Validate lot number & Save receipt history')
    assert.equal(sumSubtaskOriginalEstimates(items), '3h 30m')

    const desc = buildMergedSubtaskDescription(items, 'ERP-5931', ['myRuntimePatSecret'])
    assert.match(desc, /### \[ERP-5931\] \[BE\] Validate lot number \(2h\)/)
    assert.match(desc, /### \[ERP-5932\] \[BE\] Save receipt history \(1h 30m\)/)
    assert.equal(desc.includes('secret-demo-1234'), false)

    const comment = buildSourceMergeComment('ERP-5931', 'ERP-5928')
    assert.match(comment, /ERP-5931/)
    assert.match(comment, /ERP-5928/)
  })

  it('builds PUT update fields with Secret Guard and picks Relates/Duplicate link types', () => {
    const built = buildTargetMergeFields({
      summary: '[BE] Combined task Bearer token-abc-9999',
      description: 'Use password=secretPassword123',
      originalEstimate: '3.5h',
      components: ['Inventory', 'API'],
      priority: 'High',
      labels: ['merged', 'erp 5928'],
      includeTimetracking: true,
      runtimeSecrets: ['secretPassword123'],
    })

    assert.equal(built.normalizedEstimate, '3h 30m')
    assert.equal(built.redactedSummary.includes('token-abc-9999'), false)
    assert.equal(String(built.fields.description).includes('secretPassword123'), false)
    assert.deepEqual(built.fields.components, [{ name: 'Inventory' }, { name: 'API' }])
    assert.deepEqual(built.fields.priority, { name: 'High' })
    assert.deepEqual(built.fields.labels, ['merged', 'erp-5928'])
    assert.deepEqual(built.fields.timetracking, { originalEstimate: '3h 30m' })

    assert.equal(pickRelateLinkTypeName([{ name: 'Blocks' }, { name: 'Relates' }]), 'Relates')
    assert.equal(pickRelateLinkTypeName([{ name: 'Relates' }, { name: 'Duplicate' }]), 'Duplicate')
  })
})
