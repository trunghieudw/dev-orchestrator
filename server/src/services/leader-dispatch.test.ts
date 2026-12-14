import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { getActiveSubmissionsCount } from '../utils/active-submissions'
import { dispatchTriageTask, executeLeaderQuickAction } from './leader-board.service'

describe('leader-dispatch & quick-action', () => {
  it('dispatches triage task with Jira DC username, updates fields/transition/comment, and dismisses notification', async () => {
    const calls: string[] = []
    let inflightObserved = 0
    let invalidated = 0
    let dismissedKey = ''
    const mutations: Array<{ key: string; change?: Record<string, unknown> }> = []

    assert.equal(getActiveSubmissionsCount(), 0)

    const result = await dispatchTriageTask(
      'acme-1061',
      {
        assigneeUsername: 'minh.nguyen',
        priorityName: 'High',
        dueDate: '2026-12-20',
        transitionId: '21',
        note: '[Tech Lead Handoff] Ưu tiên check idempotency key.',
      },
      {
        assignIssue: async (key, username) => {
          inflightObserved = getActiveSubmissionsCount()
          calls.push(`assign:${key}:${username}`)
        },
        updateIssueFields: async (key, fields) => {
          calls.push(`fields:${key}:${fields.priorityName}:${fields.dueDate}`)
        },
        transitionIssue: async (key, tid) => {
          calls.push(`transition:${key}:${tid}`)
        },
        addComment: async (key, body) => {
          calls.push(`comment:${key}:${body.length}`)
        },
        recordMutation: (key, change) => {
          mutations.push({ key, change })
        },
        dismissTriageNotifications: async (key) => {
          dismissedKey = key
          return { items: [], unreadCount: 0 }
        },
        invalidateCaches: () => {
          invalidated += 1
        },
      },
    )

    assert.equal(getActiveSubmissionsCount(), 0)
    assert.equal(inflightObserved, 1)
    assert.equal(result.ok, true)
    assert.equal(result.partial, false)
    assert.equal(result.issueKey, 'ACME-1061')
    assert.deepEqual(result.warnings, [])
    assert.equal(result.steps.assign?.ok, true)
    assert.equal(result.steps.fields?.ok, true)
    assert.equal(result.steps.transition?.ok, true)
    assert.equal(result.steps.comment?.ok, true)
    assert.equal(invalidated, 1)
    assert.equal(dismissedKey, 'ACME-1061')
    assert.ok(calls.includes('assign:ACME-1061:minh.nguyen'))
    assert.ok(calls.includes('fields:ACME-1061:High:2026-12-20'))
    assert.ok(calls.includes('transition:ACME-1061:21'))
    assert.ok(mutations.some((m) => m.key === 'ACME-1061' && m.change?.assignee === true))
  })

  it('returns Partial Success when assign succeeds but secondary field/comment steps fail', async () => {
    let dismissed = false
    const result = await dispatchTriageTask(
      'ACME-1062',
      {
        assigneeUsername: 'thao.tran',
        dueDate: '2026-12-19',
        note: 'Bàn giao QA check thêm đơn vị tính',
      },
      {
        assignIssue: async () => undefined,
        updateIssueFields: async () => {
          throw new Error('Field duedate không có trên Edit screen')
        },
        addComment: async () => {
          throw new Error('Comment timeout')
        },
        recordMutation: () => undefined,
        dismissTriageNotifications: async () => {
          dismissed = true
          return { items: [], unreadCount: 0 }
        },
        invalidateCaches: () => undefined,
      },
    )

    assert.equal(result.ok, true)
    assert.equal(result.partial, true)
    assert.equal(result.steps.assign?.ok, true)
    assert.equal(result.steps.fields?.ok, false)
    assert.equal(result.steps.comment?.ok, false)
    assert.equal(result.warnings.length, 2)
    assert.equal(dismissed, true)
  })

  it('aborts secondary steps cleanly and keeps triage intact when primary assign fails', async () => {
    let calledSecondary = false
    let invalidated = false
    let dismissed = false

    const result = await dispatchTriageTask(
      'ACME-1063',
      {
        assigneeUsername: 'ghost.user',
        priorityName: 'High',
        note: 'Should not run',
      },
      {
        assignIssue: async () => {
          throw new Error('User không có quyền assignable')
        },
        updateIssueFields: async () => {
          calledSecondary = true
        },
        addComment: async () => {
          calledSecondary = true
        },
        recordMutation: () => undefined,
        dismissTriageNotifications: async () => {
          dismissed = true
          return { items: [], unreadCount: 0 }
        },
        invalidateCaches: () => {
          invalidated = true
        },
      },
    )

    assert.equal(result.ok, false)
    assert.equal(result.partial, false)
    assert.equal(result.steps.assign?.ok, false)
    assert.equal(calledSecondary, false)
    assert.equal(invalidated, false)
    assert.equal(dismissed, false)
    assert.equal(result.warnings.length, 1)
  })

  it('rejects invalid issue key or empty assigneeUsername in dispatchTriageTask', async () => {
    await assert.rejects(() => dispatchTriageTask('INVALID', { assigneeUsername: 'minh.dev' }), /Mã issue/i)
    await assert.rejects(() => dispatchTriageTask('ACME-1', { assigneeUsername: '   ' }), /assigneeUsername/i)
  })

  it('executes quick-action reassign with Partial Success when note fails and tracks activeSubmissions', async () => {
    let inflight = 0
    const reassignRes = await executeLeaderQuickAction(
      'ACME-1043',
      { action: 'reassign', assigneeUsername: 'linh.vo', note: 'Chia tải từ Minh sang Linh' },
      {
        assignIssue: async () => {
          inflight = getActiveSubmissionsCount()
        },
        addComment: async () => {
          throw new Error('Jira comment permission denied')
        },
        recordMutation: () => undefined,
        invalidateCaches: () => undefined,
      },
    )

    assert.equal(inflight, 1)
    assert.equal(getActiveSubmissionsCount(), 0)
    assert.equal(reassignRes.ok, true)
    assert.equal(reassignRes.partial, true)
    assert.equal(reassignRes.steps.assign?.ok, true)
    assert.equal(reassignRes.steps.comment?.ok, false)
    assert.equal(reassignRes.warnings.length, 1)
  })

  it('executes quick-action transition cleanly and records mutation', async () => {
    const recorded: string[] = []
    let invalidated = 0

    const transitionRes = await executeLeaderQuickAction(
      'ACME-1047',
      { action: 'transition', transitionId: '31', note: 'Chuyển sang Chờ kiểm' },
      {
        transitionIssue: async () => undefined,
        addComment: async () => undefined,
        recordMutation: (key) => recorded.push(key),
        invalidateCaches: () => {
          invalidated += 1
        },
      },
    )
    assert.equal(transitionRes.ok, true)
    assert.equal(transitionRes.partial, false)
    assert.equal(transitionRes.steps.transition?.ok, true)
    assert.equal(transitionRes.steps.comment?.ok, true)
    assert.equal(invalidated, 1)
    assert.ok(recorded.includes('ACME-1047'))
  })

  it('returns ok=false when primary transition fails and validates transitionId format', async () => {
    const failedRes = await executeLeaderQuickAction(
      'ACME-1047',
      { action: 'transition', transitionId: '31', note: 'Should skip note' },
      {
        transitionIssue: async () => {
          throw new Error('Transition không hợp lệ ở trạng thái hiện tại')
        },
        addComment: async () => {
          throw new Error('Must not run')
        },
        recordMutation: () => undefined,
        invalidateCaches: () => undefined,
      },
    )
    assert.equal(failedRes.ok, false)
    assert.equal(failedRes.steps.transition?.ok, false)
    assert.equal(failedRes.steps.comment, undefined)

    await assert.rejects(
      () => executeLeaderQuickAction('ACME-1047', { action: 'transition', transitionId: 'abc' }),
      /transitionId/i,
    )
  })
})
