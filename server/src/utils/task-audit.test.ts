import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  canSafelyDeleteBranch,
  evaluateApiTestCheck,
  evaluateLogworkCheck,
  evaluateQaCheck,
  evaluateStagingCheck,
} from './task-audit.js'
import type { ApiTestCase } from './api-test.js'

function mockApiCase(id: string, ok?: boolean, status = 200): ApiTestCase {
  return {
    id,
    name: `API ${id}`,
    method: 'GET',
    url: '{{baseUrl}}/api/test',
    headers: [],
    queryParams: [],
    body: '',
    source: 'swagger',
    lastRun:
      ok === undefined
        ? null
        : {
            executedAt: '2026-12-03T10:00:00.000Z',
            environmentId: 'local',
            environmentName: 'Local',
            method: 'GET',
            resolvedUrl: 'https://localhost:44300/api/test',
            status,
            statusText: ok ? 'OK' : 'Bad Request',
            ok,
            durationMs: 90,
            responseHeaders: {},
            responseBody: '{}',
          },
  }
}

describe('evaluateStagingCheck', () => {
  it('returns pass when commits are in origin/staging and no unmerged local branches exist', () => {
    const res = evaluateStagingCheck({
      stagingCommitCount: 3,
      localBranches: [{ name: 'feature/ERP-100-test', isMergedToStaging: true, aheadOfStaging: 0 }],
    })
    assert.equal(res.state, 'pass')
    assert.ok(res.detail.includes('3 commit'))
  })

  it('returns warn when local branch is not merged into origin/staging', () => {
    const res = evaluateStagingCheck({
      stagingCommitCount: 0,
      localBranches: [{ name: 'bugfix/ERP-101-fix', isMergedToStaging: false, aheadOfStaging: 2 }],
    })
    assert.equal(res.state, 'warn')
  })

  it('returns warn when staging has older commits but local branch still has unmerged commits ahead', () => {
    const res = evaluateStagingCheck({
      stagingCommitCount: 1,
      localBranches: [{ name: 'feature/ERP-102-wip', isMergedToStaging: false, aheadOfStaging: 1 }],
    })
    assert.equal(res.state, 'warn')
  })

  it('returns na when task has no commits or branches in configured repos', () => {
    const res = evaluateStagingCheck({ stagingCommitCount: 0, localBranches: [] })
    assert.equal(res.state, 'na')
  })
})

describe('evaluateLogworkCheck', () => {
  it('returns fail when no time was logged', () => {
    assert.equal(evaluateLogworkCheck({ timeSpentSeconds: 0, originalEstimateSeconds: 3600 }).state, 'fail')
  })

  it('returns warn when logged time is under 15 minutes', () => {
    assert.equal(evaluateLogworkCheck({ timeSpentSeconds: 600, originalEstimateSeconds: 3600 }).state, 'warn')
  })

  it('returns warn when logged time exceeds original estimate (> 100%)', () => {
    const res = evaluateLogworkCheck({ timeSpentSeconds: 5 * 3600, originalEstimateSeconds: 4 * 3600 })
    assert.equal(res.state, 'warn')
    assert.ok(res.detail.includes('125%'))
  })

  it('returns pass when logged time is within estimate or when estimate is omitted', () => {
    const within = evaluateLogworkCheck({ timeSpentSeconds: 4 * 3600, originalEstimateSeconds: 4 * 3600 })
    assert.equal(within.state, 'pass')
    assert.ok(within.detail.includes('100%'))

    const noEst = evaluateLogworkCheck({ timeSpentSeconds: 2 * 3600, originalEstimateSeconds: null })
    assert.equal(noEst.state, 'pass')
  })
})

describe('evaluateQaCheck', () => {
  it('returns fail when status is neither Done nor QA/Review', () => {
    const res = evaluateQaCheck({
      statusName: 'In Progress',
      statusCategory: 'inprogress',
      comments: [],
    })
    assert.equal(res.state, 'fail')
  })

  it('returns warn when status is Chờ kiểm or Done without handoff comment', () => {
    const res = evaluateQaCheck({
      statusName: 'Chờ kiểm',
      statusCategory: 'inprogress',
      comments: [{ body: 'Ok noted', authorName: 'other.user' }],
      currentUser: { name: 'hieu.le' },
    })
    assert.equal(res.state, 'warn')
  })

  it('returns pass when status is Done/Chờ kiểm and has handoff keyword or currentUser comment', () => {
    const byKeyword = evaluateQaCheck({
      statusName: 'Chờ kiểm',
      statusCategory: 'inprogress',
      comments: [{ body: '[QA Handoff] ERP-200 - phạm vi test', authorName: 'bot' }],
    })
    assert.equal(byKeyword.state, 'pass')

    const byAuthor = evaluateQaCheck({
      statusName: 'Done',
      statusCategory: 'done',
      comments: [{ body: 'Đã xử lý xong', authorName: 'hieu.le' }],
      currentUser: { name: 'hieu.le' },
    })
    assert.equal(byAuthor.state, 'pass')
  })
})

describe('evaluateApiTestCheck', () => {
  it('handles na, warn (unrun / partial), fail (4xx/5xx), and pass (all 2xx)', () => {
    assert.equal(evaluateApiTestCheck(null).state, 'na')
    assert.equal(evaluateApiTestCheck({ cases: [] }).state, 'na')
    assert.equal(evaluateApiTestCheck({ cases: [mockApiCase('1')] }).state, 'warn')
    assert.equal(evaluateApiTestCheck({ cases: [mockApiCase('1', true), mockApiCase('2')] }).state, 'warn')
    assert.equal(evaluateApiTestCheck({ cases: [mockApiCase('1', true), mockApiCase('2', false, 500)] }).state, 'fail')
    const pass = evaluateApiTestCheck({ cases: [mockApiCase('1', true, 200), mockApiCase('2', true, 201)] })
    assert.equal(pass.state, 'pass')
    assert.equal(pass.label, 'Pass 2/2')
  })
})

describe('canSafelyDeleteBranch', () => {
  it('allows deletion ONLY when Done + merged to staging + not current + not protected', () => {
    assert.deepEqual(
      canSafelyDeleteBranch({
        isDoneOnJira: true,
        isMergedToStaging: true,
        isCurrentBranch: false,
        isDefaultBranch: false,
        branchName: 'feature/ERP-123-demo',
      }),
      { allowed: true },
    )

    assert.equal(
      canSafelyDeleteBranch({
        isDoneOnJira: false,
        isMergedToStaging: true,
        isCurrentBranch: false,
        isDefaultBranch: false,
        branchName: 'feature/ERP-123-demo',
      }).allowed,
      false,
    )

    assert.equal(
      canSafelyDeleteBranch({
        isDoneOnJira: true,
        isMergedToStaging: false,
        isCurrentBranch: false,
        isDefaultBranch: false,
        branchName: 'feature/ERP-123-demo',
      }).allowed,
      false,
    )

    assert.equal(
      canSafelyDeleteBranch({
        isDoneOnJira: true,
        isMergedToStaging: true,
        isCurrentBranch: true,
        isDefaultBranch: false,
        branchName: 'feature/ERP-123-demo',
      }).allowed,
      false,
    )

    for (const protectedName of ['staging', 'main', 'master', 'develop']) {
      assert.equal(
        canSafelyDeleteBranch({
          isDoneOnJira: true,
          isMergedToStaging: true,
          isCurrentBranch: false,
          isDefaultBranch: false,
          branchName: protectedName,
        }).allowed,
        false,
        `must block protected branch ${protectedName}`,
      )
    }

    assert.equal(
      canSafelyDeleteBranch({
        isDoneOnJira: true,
        isMergedToStaging: true,
        isCurrentBranch: false,
        isDefaultBranch: true,
        branchName: 'release/v1',
      }).allowed,
      false,
    )
  })
})
