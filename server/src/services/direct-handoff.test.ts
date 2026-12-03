import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ApiError } from '../utils/http'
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
})
