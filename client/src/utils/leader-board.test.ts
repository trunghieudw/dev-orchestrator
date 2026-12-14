import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { LeaderBoardResponse, LeaderCapabilities, LeaderMemberCapacity, LeaderTaskCard, LeaderTriageItem } from '../types'
import {
  applyOptimisticDispatch,
  buildStructuredDispatchNote,
  canDispatchLeaderTask,
  canReassignLeaderTask,
  canTransitionLeaderTask,
  capacityLevelMeta,
  filterLeaderMembers,
  filterTriageItems,
  formatLeaderDuration,
  matchesLeaderCardFilter,
  summarizeLeaderActionResult,
} from './leader-board'

function makeCard(overrides: Partial<LeaderTaskCard> = {}): LeaderTaskCard {
  return {
    key: 'ACME-100',
    summary: 'Implement batch validation',
    issueType: 'Task',
    statusName: 'In Progress',
    statusCategory: 'indeterminate',
    statusBucket: 'in_progress',
    priority: 'High',
    assigneeUsername: 'minh.dev',
    assigneeDisplayName: 'Minh Dev',
    reporterUsername: 'hanh.ba',
    reporterDisplayName: 'Hạnh BA',
    dueDate: '2026-12-20',
    originalEstimateSeconds: 28800,
    remainingEstimateSeconds: 14400,
    timeSpentSeconds: 14400,
    created: '2026-12-10T03:00:00.000+0000',
    updated: '2026-12-13T03:00:00.000+0000',
    inActiveSprint: true,
    isScopeCreep: false,
    isStale: false,
    staleDays: 0,
    staleReason: null,
    isOverdue: false,
    overdueDays: 0,
    missingEstimate: false,
    missingDueDate: false,
    jiraUrl: 'https://jira.example.com/browse/ACME-100',
    ...overrides,
  }
}

describe('client leader-board helpers', () => {
  it('formats durations cleanly for Sprint Health and Capacity Radar', () => {
    assert.equal(formatLeaderDuration(0), '0h')
    assert.equal(formatLeaderDuration(1800), '30m')
    assert.equal(formatLeaderDuration(14400), '4h')
    assert.equal(formatLeaderDuration(5400), '1h30m')
  })

  it('filters alert, scope creep, member, BA reporter, and search query consistently', () => {
    const normal = makeCard({ key: 'ACME-101', isStale: false, isOverdue: false })
    const stale = makeCard({ key: 'ACME-102', isStale: true, staleDays: 4, isScopeCreep: true })

    assert.equal(matchesLeaderCardFilter(normal, 'alerts', '', '', ''), false)
    assert.equal(matchesLeaderCardFilter(stale, 'alerts', '', '', ''), true)
    assert.equal(matchesLeaderCardFilter(stale, 'scope_creep', '102', 'minh.dev', 'hanh.ba'), true)
    assert.equal(matchesLeaderCardFilter(stale, 'all', '', 'other.dev', ''), false)

    const members: LeaderMemberCapacity[] = [
      {
        username: 'minh.dev',
        displayName: 'Minh Dev',
        role: 'Backend',
        dailyTargetHours: 9,
        isConfigured: true,
        totalOpenCount: 2,
        inProgressCount: 2,
        todoCount: 0,
        waitingQaCount: 0,
        doneCount: 0,
        remainingSeconds: 28800,
        spentSeconds: 14400,
        overdueCount: 0,
        staleCount: 1,
        loadLevel: 'warning',
        loadRatio: 0.7,
        tasks: [normal, stale],
      },
      {
        username: 'linh.fe',
        displayName: 'Linh FE',
        role: 'Frontend',
        dailyTargetHours: 9,
        isConfigured: true,
        totalOpenCount: 0,
        inProgressCount: 0,
        todoCount: 0,
        waitingQaCount: 0,
        doneCount: 0,
        remainingSeconds: 0,
        spentSeconds: 0,
        overdueCount: 0,
        staleCount: 0,
        loadLevel: 'normal',
        loadRatio: 0,
        tasks: [],
      },
    ]

    const alertLanes = filterLeaderMembers(members, 'alerts', '', '', '')
    assert.equal(alertLanes.length, 1)
    assert.equal(alertLanes[0].tasks.map((t) => t.key).join(','), 'ACME-102')
  })

  it('builds structured handoff note and removes dispatched item from triage queue immediately', () => {
    const note = buildStructuredDispatchNote({
      focusPoint: 'Kiểm tra transaction deadlock',
      acceptanceNote: 'Test retry 3 lần',
      freeNote: 'Ưu tiên xong trong hôm nay',
    })
    assert.match(note, /- Trọng tâm xử lý: Kiểm tra transaction deadlock/)
    assert.match(note, /- Lưu ý bàn giao \/ QA: Test retry 3 lần/)

    const triageItem: LeaderTriageItem = {
      ...makeCard({ key: 'ACME-201' }),
      waitingHours: 12,
      dedupeKey: 'leader:triage:ACME-201:1',
    }
    const board = {
      triageQueue: [triageItem],
    } as LeaderBoardResponse

    assert.equal(applyOptimisticDispatch(board, 'acme-201').triageQueue.length, 0)
    assert.equal(filterTriageItems([triageItem], '201', 'hanh.ba').length, 1)
    assert.equal(capacityLevelMeta('overloaded').tone, 'danger')

    const partial = summarizeLeaderActionResult(
      {
        ok: true,
        partial: true,
        issueKey: 'ACME-201',
        steps: { assign: { ok: true }, comment: { ok: false, error: 'Comment timeout' } },
        warnings: ['Comment timeout'],
      },
      'Đã giao việc',
    )
    assert.equal(partial.tone, 'err')
    assert.match(partial.message, /Comment timeout/)
  })

  it('disables Dispatch and Reassign strictly when permissions.assignIssues is false', () => {
    const baseCaps: LeaderCapabilities = {
      mode: 'on',
      projectKey: 'ERP',
      autoDetected: true,
      effectiveEnabled: true,
      permissions: {
        manageSprints: true,
        startStopSprints: true,
        administerProjects: true,
        assignIssues: false,
        editAllWorklogs: false,
        transitionIssues: true,
      },
      actions: {
        canDispatch: true,
        canReassign: true,
        canTransition: true,
        canEditAllWorklogs: false,
      },
      source: 'jira',
      checkedAt: '2026-12-14T08:00:00.000Z',
      reason: 'Read-only assign test',
      error: null,
    }

    assert.equal(canDispatchLeaderTask(baseCaps), false)
    assert.equal(canReassignLeaderTask(baseCaps), false)
    assert.equal(canTransitionLeaderTask(baseCaps), true)

    const assignableCaps: LeaderCapabilities = {
      ...baseCaps,
      permissions: { ...baseCaps.permissions, assignIssues: true },
    }
    assert.equal(canDispatchLeaderTask(assignableCaps), true)
    assert.equal(canReassignLeaderTask(assignableCaps), true)
  })
})
