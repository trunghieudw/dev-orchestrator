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
  complianceCellMeta,
  computeWorkWeekPreset,
  filterLeaderMembers,
  filterTriageItems,
  formatComplianceHours,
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
    isStaleInProgress: false,
    isStaleReview: false,
    staleDays: 0,
    staleReason: null,
    isOverdue: false,
    overdueDays: 0,
    isDueSoon: false,
    missingEstimate: false,
    missingDueDate: false,
    isMissingInput: false,
    needsLeaderAction: false,
    leaderActionReasons: [],
    jiraUrl: 'https://jira.example.com/browse/ACME-100',
    ...overrides,
  }
}

describe('client leader-board helpers', () => {
  it('formats durations and compliance hours cleanly', () => {
    assert.equal(formatLeaderDuration(0), '0h')
    assert.equal(formatLeaderDuration(1800), '30m')
    assert.equal(formatLeaderDuration(14400), '4h')
    assert.equal(formatLeaderDuration(5400), '1h30m')

    assert.equal(formatComplianceHours(0), '0h')
    assert.equal(formatComplianceHours(4.5 * 3600), '4.5h')
    assert.equal(formatComplianceHours(9 * 3600), '9.0h')
    assert.equal(complianceCellMeta('complete').label, 'Đạt chuẩn')
    assert.equal(complianceCellMeta('missing').label, 'Chưa log')
  })

  it('computes Mon-Fri workweek presets for this_week and last_week', () => {
    const wednesday = new Date(2026, 11, 16) // Wed 2026-12-16
    assert.deepEqual(computeWorkWeekPreset('this_week', wednesday), {
      from: '2026-12-14',
      to: '2026-12-18',
    })
    assert.deepEqual(computeWorkWeekPreset('last_week', wednesday), {
      from: '2026-12-07',
      to: '2026-12-11',
    })
  })

  it('filters Bottleneck Radar chips (stale_dev, stale_qa, overdue, due_soon, missing_input, action) accurately', () => {
    const normal = makeCard({ key: 'ACME-101' })
    const staleDev = makeCard({ key: 'ACME-102', isStale: true, isStaleInProgress: true, staleDays: 4 })
    const staleQa = makeCard({
      key: 'ACME-103',
      statusBucket: 'waiting_qa',
      isStale: true,
      isStaleReview: true,
      staleDays: 3,
      isDueSoon: true,
      needsLeaderAction: true,
      leaderActionReasons: ['Kẹt Chờ kiểm quá 3 ngày'],
    })
    const missingInput = makeCard({
      key: 'ACME-104',
      missingEstimate: true,
      isMissingInput: true,
      needsLeaderAction: true,
      leaderActionReasons: ['Thiếu Estimate'],
    })
    const overdue = makeCard({
      key: 'ACME-105',
      isOverdue: true,
      overdueDays: 2,
      needsLeaderAction: true,
      leaderActionReasons: ['Quá hạn 2 ngày'],
    })

    assert.equal(matchesLeaderCardFilter(normal, 'alerts', '', '', ''), false)
    assert.equal(matchesLeaderCardFilter(staleDev, 'stale_dev', '', '', ''), true)
    assert.equal(matchesLeaderCardFilter(staleDev, 'stale_qa', '', '', ''), false)
    assert.equal(matchesLeaderCardFilter(staleQa, 'stale_qa', '', '', ''), true)
    assert.equal(matchesLeaderCardFilter(staleQa, 'due_soon', '', '', ''), true)
    assert.equal(matchesLeaderCardFilter(staleQa, 'action', '', '', ''), true)
    assert.equal(matchesLeaderCardFilter(missingInput, 'missing_input', '', '', ''), true)
    assert.equal(matchesLeaderCardFilter(overdue, 'overdue', '', '', ''), true)
    assert.equal(matchesLeaderCardFilter(staleDev, 'action', '', '', ''), false)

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
        tasks: [normal, staleDev, staleQa],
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

    const qaLanes = filterLeaderMembers(members, 'stale_qa', '', '', '')
    assert.equal(qaLanes.length, 1)
    assert.equal(qaLanes[0]!.tasks.map((t) => t.key).join(','), 'ACME-103')
  })

  it('builds structured handoff note and updates triageQueue & needsLeaderActionCount optimistically', () => {
    const note = buildStructuredDispatchNote({
      focusPoint: 'Kiểm tra transaction deadlock',
      acceptanceNote: 'Test retry 3 lần',
      freeNote: 'Ưu tiên xong trong hôm nay',
    })
    assert.match(note, /- Trọng tâm xử lý: Kiểm tra transaction deadlock/)
    assert.match(note, /- Lưu ý bàn giao \/ QA: Test retry 3 lần/)

    const triageItem: LeaderTriageItem = {
      ...makeCard({ key: 'ACME-201', needsLeaderAction: true }),
      waitingHours: 12,
      dedupeKey: 'leader:triage:ACME-201:1',
    }
    const board = {
      triageQueue: [triageItem],
      tasks: [makeCard({ key: 'ACME-202', needsLeaderAction: true })],
      needsLeaderActionCount: 2,
    } as LeaderBoardResponse

    const updated = applyOptimisticDispatch(board, 'acme-201')
    assert.equal(updated.triageQueue.length, 0)
    assert.equal(updated.needsLeaderActionCount, 1)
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
