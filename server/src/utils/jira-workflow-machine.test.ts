import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  classifyWorkflowEntity,
  detectReopenCycle,
  evaluateSubtaskCompletionGate,
  getTargetStatusForPhase,
  resolveTargetTransition,
} from './jira-workflow-machine'
import { createDefaultWorkflowPolicy, validateWorkflowPolicy } from './workflow-policy'

describe('jira-workflow-machine (Dual State Machine & Re-Open)', () => {
  it('phân tách Sub-task vs Story và đọc tên trạng thái động 100% từ workflow-policy.json', () => {
    assert.equal(classifyWorkflowEntity('Sub-task', true), 'subtask')
    assert.equal(classifyWorkflowEntity('Technical Subtask', false), 'subtask')
    assert.equal(classifyWorkflowEntity('Story', false), 'story')
    assert.equal(classifyWorkflowEntity('Bug', false), 'story')

    const customPolicy = validateWorkflowPolicy({
      jiraStatuses: {
        subtask: { todo: 'Open', inProgress: 'Doing', done: 'Completed' },
        story: {
          inProgress: 'Doing',
          inReview: 'QA Waiting',
          onStaging: 'STG Deployed',
          readyForProd: 'Approved Prod',
          done: 'Released',
        },
      },
    })

    // Sub-task kết thúc ở Done, không bao giờ nhảy sang inReview hay onStaging
    assert.equal(getTargetStatusForPhase('subtask', 'inProgress', customPolicy), 'Doing')
    assert.equal(getTargetStatusForPhase('subtask', 'done', customPolicy), 'Completed')
    assert.equal(getTargetStatusForPhase('subtask', 'inReview', customPolicy), 'Completed')
    assert.equal(getTargetStatusForPhase('subtask', 'onStaging', customPolicy), 'Completed')

    // User Story đi đủ chuỗi 5 trạng thái cấu hình
    assert.equal(getTargetStatusForPhase('story', 'inReview', customPolicy), 'QA Waiting')
    assert.equal(getTargetStatusForPhase('story', 'onStaging', customPolicy), 'STG Deployed')
    assert.equal(getTargetStatusForPhase('story', 'readyForProd', customPolicy), 'Approved Prod')
  })

  it('resolveTargetTransition khớp Unicode NFC không phân biệt hoa thường trước fallback category', () => {
    const transitions = [
      { id: '11', name: 'Start Dev', toName: 'In Progress', toCategory: 'inprogress' as const },
      { id: '21', name: 'Send to QA', toName: 'QA   Waiting ', toCategory: 'inprogress' as const },
      { id: '31', name: 'Close', toName: 'Done', toCategory: 'done' as const },
    ]
    assert.equal(resolveTargetTransition(transitions, 'qa waiting')?.id, '21')
    assert.equal(resolveTargetTransition(transitions, 'NonExistent')?.id ?? null, null)
    assert.equal(resolveTargetTransition(transitions, 'Completed', { fallbackCategory: 'done' })?.id, '31')
  })

  it('evaluateSubtaskCompletionGate tính chính xác Sub-task cuối cùng và bỏ qua Cancelled', () => {
    const policy = createDefaultWorkflowPolicy()
    const gate = evaluateSubtaskCompletionGate({
      parentKey: 'ACME-1042',
      currentIssueKey: 'ACME-1052',
      subtasks: [
        { key: 'ACME-1050', summary: 'API', status: 'Done', statusCategory: 'done' },
        { key: 'ACME-1051', summary: 'Old', status: 'Cancelled', statusCategory: 'done' },
        { key: 'ACME-1052', summary: 'UI', status: 'In Progress', statusCategory: 'indeterminate' },
      ],
      policy,
    })

    assert.equal(gate.totalSubtasks, 3)
    assert.equal(gate.doneCount, 2)
    assert.equal(gate.allSubtasksDone, false)
    assert.equal(gate.isLastOpenSubtask, true)
    assert.equal(gate.canHandoffParentAfterComplete, true)
    assert.deepEqual(gate.remainingSubtasks.map((s) => s.key), ['ACME-1052'])

    const blockedGate = evaluateSubtaskCompletionGate({
      parentKey: 'ACME-1042',
      currentIssueKey: 'ACME-1052',
      subtasks: [
        { key: 'ACME-1050', summary: 'API', status: 'In Progress', statusCategory: 'indeterminate' },
        { key: 'ACME-1052', summary: 'UI', status: 'In Progress', statusCategory: 'indeterminate' },
      ],
      policy,
    })
    assert.equal(blockedGate.isLastOpenSubtask, false)
    assert.equal(blockedGate.canHandoffParentAfterComplete, false)
  })

  it('detectReopenCycle nhận diện Re-Open qua status/label hoặc quay lại Dev sau Manifest approved', () => {
    const policy = createDefaultWorkflowPolicy()

    const byStatus = detectReopenCycle({
      currentStatus: 'Reopened',
      statusCategory: 'indeterminate',
      entityKind: 'story',
      policy,
      manifestApprovedAt: null,
      verificationExists: true,
      verificationStatus: 'PASS',
      verificationUpdatedAt: '2026-12-22T08:00:00.000Z',
      jiraUpdatedAt: '2026-12-22T10:00:00.000Z',
    })
    assert.equal(byStatus.reopenDetected, true)
    assert.equal(byStatus.verificationNeedsRefresh, true)

    const refreshed = detectReopenCycle({
      currentStatus: 'Reopened',
      statusCategory: 'indeterminate',
      entityKind: 'story',
      policy,
      manifestApprovedAt: null,
      verificationExists: true,
      verificationStatus: 'PASS',
      verificationUpdatedAt: '2026-12-22T11:00:00.000Z',
      jiraUpdatedAt: '2026-12-22T10:00:00.000Z',
    })
    assert.equal(refreshed.reopenDetected, true)
    assert.equal(refreshed.verificationNeedsRefresh, false)

    const normalInProgressAfterManifestApprove = detectReopenCycle({
      currentStatus: 'In Progress',
      statusCategory: 'indeterminate',
      entityKind: 'story',
      policy,
      manifestApprovedAt: '2026-12-22T09:00:00.000Z',
      verificationExists: true,
      verificationStatus: 'PASS',
      verificationUpdatedAt: '2026-12-22T09:30:00.000Z',
    })
    assert.equal(normalInProgressAfterManifestApprove.reopenDetected, false)

    const returnedAfterQcHandoff = detectReopenCycle({
      currentStatus: 'In Progress',
      statusCategory: 'indeterminate',
      entityKind: 'story',
      policy,
      handedOffAt: '2026-12-22T09:35:00.000Z',
      verificationExists: true,
      verificationStatus: 'PASS',
      verificationUpdatedAt: '2026-12-22T09:30:00.000Z',
    })
    assert.equal(returnedAfterQcHandoff.reopenDetected, true)
    assert.equal(returnedAfterQcHandoff.verificationNeedsRefresh, true)
  })
})
