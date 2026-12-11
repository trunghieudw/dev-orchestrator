import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatMinutesForJira,
  isAlreadyAtHandoffStatus,
  resolvePostWorklogRule,
  sameJiraUser,
  shouldAutoSetEstimate,
  type TransitionCandidate,
} from './handoff-rules.js'

const SAMPLE_TRANSITIONS: TransitionCandidate[] = [
  { id: '11', name: 'Đang làm', toName: 'In Progress', toCategory: 'inprogress' },
  { id: '21', name: 'Chuyển QA', toName: 'Chờ kiểm', toCategory: 'inprogress' },
  { id: '31', name: 'Hoàn tất', toName: 'Done', toCategory: 'done' },
]

describe('resolvePostWorklogRule', () => {
  it('routes Sub-task to Done without re-assigning reporter', () => {
    const rule = resolvePostWorklogRule({
      issueType: 'Sub-task',
      subtask: true,
      transitions: SAMPLE_TRANSITIONS,
    })

    assert.equal(rule.kind, 'done')
    assert.equal(rule.transitionId, '31')
    assert.equal(rule.targetLabel, 'Done')
    assert.equal(rule.assignToReporter, false)
  })

  it('detects Subtask by issueType name even if subtask boolean is omitted', () => {
    const rule = resolvePostWorklogRule({
      issueType: 'Technical Subtask',
      transitions: SAMPLE_TRANSITIONS,
    })

    assert.equal(rule.kind, 'done')
    assert.equal(rule.transitionId, '31')
    assert.equal(rule.assignToReporter, false)
  })

  it('routes Bug, Story/US, and Task to Chờ kiểm and assigns back to reporter', () => {
    for (const issueType of ['Bug', 'User Story', 'US', 'Task']) {
      const rule = resolvePostWorklogRule({
        issueType,
        subtask: false,
        transitions: SAMPLE_TRANSITIONS,
      })
      assert.equal(rule.kind, 'review', `expected review for ${issueType}`)
      assert.equal(rule.transitionId, '21', `expected Chờ kiểm transition for ${issueType}`)
      assert.equal(rule.targetLabel, 'Chờ kiểm')
      assert.equal(rule.assignToReporter, true)
    }
  })

  it('returns null transitionId when workflow has no matching target status', () => {
    const rule = resolvePostWorklogRule({
      issueType: 'Bug',
      transitions: [{ id: '11', name: 'Doing', toName: 'In Progress', toCategory: 'inprogress' }],
    })

    assert.equal(rule.kind, 'review')
    assert.equal(rule.transitionId, null)
    assert.equal(rule.targetLabel, 'Chờ kiểm')
    assert.equal(rule.assignToReporter, true)
  })
})

describe('formatMinutesForJira & shouldAutoSetEstimate', () => {
  it('formats seconds in minutes and avoids day units', () => {
    assert.equal(formatMinutesForJira(3600), '60m')
    assert.equal(formatMinutesForJira(8 * 3600), '480m')
    assert.equal(formatMinutesForJira(20), '1m')
  })

  it('detects missing or zero original estimate', () => {
    assert.equal(shouldAutoSetEstimate(undefined), true)
    assert.equal(shouldAutoSetEstimate(null), true)
    assert.equal(shouldAutoSetEstimate(0), true)
    assert.equal(shouldAutoSetEstimate(1800), false)
  })
})

describe('isAlreadyAtHandoffStatus & sameJiraUser', () => {
  it('detects when an issue has already reached review or done target', () => {
    assert.equal(isAlreadyAtHandoffStatus({ statusName: 'Chờ kiểm', statusCategory: 'inprogress', kind: 'review' }), true)
    assert.equal(isAlreadyAtHandoffStatus({ statusName: 'Done', statusCategory: 'done', kind: 'review' }), true)
    assert.equal(isAlreadyAtHandoffStatus({ statusName: 'In Progress', statusCategory: 'inprogress', kind: 'review' }), false)
    assert.equal(isAlreadyAtHandoffStatus({ statusName: 'Chờ kiểm', statusCategory: 'inprogress', kind: 'done' }), false)
    assert.equal(isAlreadyAtHandoffStatus({ statusName: 'Hoàn thành', statusCategory: 'done', kind: 'done' }), true)
  })

  it('matches Jira user identities case-insensitively by accountId, name, key, or email', () => {
    assert.equal(sameJiraUser({ name: 'qa.lead' }, { name: 'QA.LEAD' }), true)
    assert.equal(sameJiraUser({ accountId: 'acc-1' }, { accountId: 'acc-1' }), true)
    assert.equal(sameJiraUser({ name: 'dev.a' }, { name: 'qa.b' }), false)
    assert.equal(sameJiraUser(null, { name: 'qa.b' }), false)
  })
})
