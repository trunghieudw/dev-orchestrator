import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ApiError } from '../utils/http'
import { getActiveLogworkSubmissions } from './daily-logwork.service'
import { executeDirectHandoff, type DirectHandoffIo, type WorklogAuthor } from './jira.service'

const REPORTER: WorklogAuthor = {
  name: 'qa.lead',
  key: 'qa.lead',
  displayName: 'QA Lead',
  emailAddress: 'qa.lead@example.com',
  accountId: 'acc-qa-1',
}

describe('executeDirectHandoff', () => {
  it('assigns issue to reporter when assignToReporter is true', async () => {
    const calls: string[] = []
    let assignedTarget: Pick<WorklogAuthor, 'name' | 'accountId'> | null = null

    const io: DirectHandoffIo = {
      addComment: async (key, body) => {
        calls.push(`comment:${key}:${body}`)
      },
      transitionIssue: async (key, transitionId) => {
        calls.push(`transition:${key}:${transitionId}`)
      },
      getIssueHandoffMeta: async (key) => {
        calls.push(`meta:${key}`)
        return {
          issueType: 'Bug',
          subtask: false,
          statusName: 'In Progress',
          originalEstimateSeconds: 3600,
          reporter: REPORTER,
        }
      },
      assignIssueToUser: async (key, user) => {
        calls.push(`assign:${key}`)
        assignedTarget = user
      },
    }

    const result = await executeDirectHandoff(
      'acme-1042',
      {
        commentBody: 'Ready for QA verification',
        transitionId: '31',
        assignToReporter: true,
      },
      io,
    )

    assert.equal(result.ok, true)
    assert.deepEqual(result.comment, { ok: true })
    assert.deepEqual(result.transition, { ok: true })
    assert.deepEqual(result.assigned, { ok: true, assignee: 'QA Lead' })
    assert.deepEqual(result.warnings, [])
    assert.deepEqual(assignedTarget, REPORTER)
    assert.deepEqual(calls, [
      'comment:ACME-1042:Ready for QA verification',
      'transition:ACME-1042:31',
      'meta:ACME-1042',
      'assign:ACME-1042',
    ])
  })

  it('skips reporter lookup and assignment when assignToReporter is false or omitted', async () => {
    let metaCalled = false
    let assignCalled = false

    const io: DirectHandoffIo = {
      addComment: async () => undefined,
      transitionIssue: async () => undefined,
      getIssueHandoffMeta: async () => {
        metaCalled = true
        throw new Error('should not be called')
      },
      assignIssueToUser: async () => {
        assignCalled = true
        throw new Error('should not be called')
      },
    }

    const omittedResult = await executeDirectHandoff('ACME-1042', { commentBody: 'QA note' }, io)
    assert.equal(omittedResult.ok, true)
    assert.equal(omittedResult.assigned, null)
    assert.equal(metaCalled, false)
    assert.equal(assignCalled, false)

    const falseResult = await executeDirectHandoff(
      'ACME-1042',
      { transitionId: '21', assignToReporter: false },
      io,
    )
    assert.equal(falseResult.ok, true)
    assert.equal(falseResult.assigned, null)
    assert.equal(metaCalled, false)
    assert.equal(assignCalled, false)
  })

  it('allows assignToReporter alone without comment or transition', async () => {
    let assignedKey = ''
    const io: DirectHandoffIo = {
      getIssueHandoffMeta: async () => ({
        issueType: 'Task',
        subtask: false,
        statusName: 'Waiting QA',
        originalEstimateSeconds: null,
        reporter: REPORTER,
      }),
      assignIssueToUser: async (key) => {
        assignedKey = key
      },
    }

    const result = await executeDirectHandoff('ACME-1042', { assignToReporter: true }, io)
    assert.equal(result.ok, true)
    assert.equal(result.comment, null)
    assert.equal(result.transition, null)
    assert.deepEqual(result.assigned, { ok: true, assignee: 'QA Lead' })
    assert.equal(assignedKey, 'ACME-1042')
  })

  it('rejects empty handoff payload with ApiError 400', async () => {
    await assert.rejects(
      () => executeDirectHandoff('ACME-1042', { commentBody: '   ', transitionId: '', assignToReporter: false }),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    )
  })

  it('reassigns to a custom reviewer even without transition or comment', async () => {
    let assignedTarget: Pick<WorklogAuthor, 'name' | 'accountId'> | null = null
    const io: DirectHandoffIo = {
      getIssueHandoffMeta: async () => {
        throw new Error('meta lookup not needed for explicit assignee')
      },
      assignIssueToUser: async (_key, user) => {
        assignedTarget = user
      },
    }

    const result = await executeDirectHandoff(
      'ACME-1042',
      { assignee: { name: 'qa.linh', displayName: 'Linh Tester' } },
      io,
    )
    assert.equal(result.ok, true)
    assert.deepEqual(result.assigned, { ok: true, assignee: 'Linh Tester' })
    assert.deepEqual(assignedTarget, { name: 'qa.linh', accountId: null, displayName: 'Linh Tester' })
  })

  it('supports autoTransition and skips transition cleanly when issue is already in Chờ kiểm while still assigning reviewer', async () => {
    let transitionCalled = false
    let assignedKey = ''
    const io: DirectHandoffIo = {
      getIssueHandoffMeta: async () => ({
        issueType: 'Bug',
        subtask: false,
        statusName: 'Chờ kiểm',
        statusCategory: 'inprogress',
        originalEstimateSeconds: 3600,
        reporter: REPORTER,
        assignee: { name: 'dev.me', key: 'dev.me', displayName: 'Dev Me', emailAddress: null, accountId: null },
      }),
      getTransitions: async () => [{ id: '11', name: 'In Progress', toName: 'In Progress', toCategory: 'inprogress' }],
      transitionIssue: async () => {
        transitionCalled = true
      },
      assignIssueToUser: async (key) => {
        assignedKey = key
      },
    }

    const result = await executeDirectHandoff(
      'ACME-1042',
      { autoTransition: true, assignToReporter: true },
      io,
    )
    assert.equal(result.ok, true)
    assert.equal(transitionCalled, false)
    assert.deepEqual(result.transition, { ok: true, targetName: 'Chờ kiểm' })
    assert.deepEqual(result.assigned, { ok: true, assignee: 'QA Lead' })
    assert.equal(assignedKey, 'ACME-1042')
    assert.deepEqual(result.warnings, [])
  })

  it('tracks activeSubmissions while executeDirectHandoff is in-flight and clears on finish', async () => {
    let observedInFlight = 0
    assert.equal(getActiveLogworkSubmissions(), 0)
    await executeDirectHandoff(
      'ACME-1042',
      { assignee: { name: 'qa.linh', displayName: 'Linh Tester' } },
      {
        assignIssueToUser: async () => {
          observedInFlight = getActiveLogworkSubmissions()
        },
      },
    )
    assert.equal(observedInFlight, 1)
    assert.equal(getActiveLogworkSubmissions(), 0)
  })
})
