import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defaultLeaderModeConfig } from '../config'
import { getLeaderStandupDigest } from '../services/leader-board.service'
import { ApiError } from './http'
import {
  buildBottleneckSummary,
  buildMemberCapacities,
  buildRhythmHighlights,
  buildSprintHealth,
  type LeaderHandedOffQaIssue,
  type LeaderTaskCard,
  type LeaderTriageItem,
} from './leader-board'
import type { LeaderLogworkComplianceResponse } from './leader-logwork-compliance'
import { buildLeaderStandupDigest, type DigestBoardInput } from './leader-standup-digest'

function makeCard(overrides: Partial<LeaderTaskCard> = {}): LeaderTaskCard {
  return {
    key: 'ACME-101',
    summary: 'Implement batch receipt validation',
    issueType: 'Task',
    statusName: 'In Progress',
    statusCategory: 'indeterminate',
    statusBucket: 'in_progress',
    priority: 'High',
    assigneeUsername: 'minh.dev',
    assigneeDisplayName: 'Minh Dev',
    reporterUsername: 'vy.ba',
    reporterDisplayName: 'Vy BA',
    dueDate: '2026-12-18',
    originalEstimateSeconds: 8 * 3600,
    remainingEstimateSeconds: 4 * 3600,
    timeSpentSeconds: 4 * 3600,
    created: '2026-12-08T08:00:00.000+0700',
    updated: '2026-12-14T08:30:00.000+0700',
    inActiveSprint: true,
    inOpenSprint: true,
    sprintName: 'Sprint 24',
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
    jiraUrl: 'https://jira.internal.invalid/browse/ACME-101',
    ...overrides,
  }
}

function makeFixtureBoardAndCompliance(): {
  board: DigestBoardInput
  compliance: LeaderLogworkComplianceResponse
} {
  const cfg = {
    ...defaultLeaderModeConfig(),
    projectKey: 'ACME',
    members: [
      { username: 'minh.dev', displayName: 'Minh Dev', role: 'BE', dailyTargetHours: 9 },
      { username: 'thao.dev', displayName: 'Thao Dev', role: 'FE', dailyTargetHours: 9 },
    ],
  }

  const tasks: LeaderTaskCard[] = [
    makeCard({
      key: 'ACME-101',
      summary: 'Finish receipt API (done Friday)',
      statusName: 'Done',
      statusCategory: 'done',
      statusBucket: 'done',
      assigneeUsername: 'minh.dev',
      assigneeDisplayName: 'Minh Dev',
      remainingEstimateSeconds: 0,
      timeSpentSeconds: 8 * 3600,
      updated: '2026-12-11T16:40:00.000+0700', // Friday before Monday 2026-12-14
    }),
    makeCard({
      key: 'ACME-102',
      summary: 'Finish warehouse filter UI (done today)',
      statusName: 'Done',
      statusCategory: 'done',
      statusBucket: 'done',
      assigneeUsername: 'thao.dev',
      assigneeDisplayName: 'Thao Dev',
      remainingEstimateSeconds: 0,
      timeSpentSeconds: 6 * 3600,
      updated: '2026-12-14T15:15:00.000+0700', // Monday today
    }),
    makeCard({
      key: 'ACME-103',
      summary: 'Optimize stock lock contention',
      statusName: 'In Progress',
      statusBucket: 'in_progress',
      assigneeUsername: 'minh.dev',
      assigneeDisplayName: 'Minh Dev',
      remainingEstimateSeconds: 5 * 3600,
      isStale: true,
      isStaleInProgress: true,
      staleDays: 4,
      isOverdue: true,
      overdueDays: 2,
      needsLeaderAction: true,
      leaderActionReasons: ['Quá hạn 2 ngày'],
    }),
    makeCard({
      key: 'ACME-104',
      summary: 'Scope creep hotfix barcode print',
      statusName: 'In Progress',
      statusBucket: 'in_progress',
      assigneeUsername: 'thao.dev',
      assigneeDisplayName: 'Thao Dev',
      remainingEstimateSeconds: 3 * 3600,
      isScopeCreep: true,
    }),
  ]

  const handedOffToQaIssues: LeaderHandedOffQaIssue[] = [
    {
      ...makeCard({
        key: 'ACME-105',
        summary: 'Export inventory variance sheet',
        statusName: 'Chờ kiểm',
        statusBucket: 'waiting_qa',
        assigneeUsername: 'hoa.qa',
        assigneeDisplayName: 'Hoa QA',
        isStale: true,
        isStaleReview: true,
        staleDays: 3,
        updated: '2026-12-11T10:00:00.000+0700',
        needsLeaderAction: true,
        leaderActionReasons: ['Kẹt Chờ kiểm quá 3 ngày'],
      }),
      currentHolderUsername: 'hoa.qa',
      currentHolderDisplayName: 'Hoa QA',
      waitingDays: 3,
    },
  ]

  const triageQueue: LeaderTriageItem[] = [
    {
      ...makeCard({
        key: 'ACME-109',
        summary: 'BA new requirement',
        statusName: 'To Do',
        statusBucket: 'todo',
        assigneeUsername: null,
        assigneeDisplayName: null,
        inActiveSprint: false,
        inOpenSprint: false,
      }),
      waitingHours: 5,
      dedupeKey: 'leader:triage:ACME-109:1',
    },
  ]

  const members = buildMemberCapacities({
    configuredMembers: cfg.members,
    tasks,
    thresholds: cfg.thresholds,
    includeUnconfigured: false,
  })
  const allTracked = [...tasks, ...handedOffToQaIssues]
  const sprintHealth = buildSprintHealth(
    {
      id: 24,
      name: 'Sprint 24',
      state: 'ACTIVE',
      startDate: '2026-12-08',
      endDate: '2026-12-19',
      goal: null,
    },
    tasks,
    handedOffToQaIssues,
  )
  const bottlenecks = buildBottleneckSummary(allTracked)
  const rhythmHighlights = buildRhythmHighlights({
    tasks: allTracked,
    sprintHealth,
    bottlenecks,
  })

  const compliance: LeaderLogworkComplianceResponse = {
    projectKey: 'ACME',
    from: '2026-12-11',
    to: '2026-12-14',
    today: '2026-12-14',
    days: [
      { date: '2026-12-11', weekday: 5, label: 'T6 11/12', isWeekend: false, isToday: false, isFuture: false },
      { date: '2026-12-12', weekday: 6, label: 'T7 12/12', isWeekend: true, isFuture: false, isToday: false },
      { date: '2026-12-13', weekday: 0, label: 'CN 13/12', isWeekend: true, isFuture: false, isToday: false },
      { date: '2026-12-14', weekday: 1, label: 'T2 14/12', isWeekend: false, isToday: true, isFuture: false },
    ],
    members: [
      {
        username: 'minh.dev',
        displayName: 'Minh Dev',
        role: 'BE',
        dailyTargetHours: 9,
        dailyTargetSeconds: 9 * 3600,
        cells: [
          { date: '2026-12-11', loggedSeconds: 9 * 3600, targetSeconds: 9 * 3600, status: 'complete' },
          { date: '2026-12-12', loggedSeconds: 0, targetSeconds: 0, status: 'weekend' },
          { date: '2026-12-13', loggedSeconds: 0, targetSeconds: 0, status: 'weekend' },
          { date: '2026-12-14', loggedSeconds: 9 * 3600, targetSeconds: 9 * 3600, status: 'complete' },
        ],
        totalLoggedSeconds: 18 * 3600,
        totalTargetSeconds: 18 * 3600,
        complianceRate: 100,
        completeDaysCount: 2,
        partialDaysCount: 0,
        missingDaysCount: 0,
        streakDays: 2,
      },
      {
        username: 'thao.dev',
        displayName: 'Thao Dev',
        role: 'FE',
        dailyTargetHours: 9,
        dailyTargetSeconds: 9 * 3600,
        cells: [
          { date: '2026-12-11', loggedSeconds: 6 * 3600, targetSeconds: 9 * 3600, status: 'partial' },
          { date: '2026-12-12', loggedSeconds: 0, targetSeconds: 0, status: 'weekend' },
          { date: '2026-12-13', loggedSeconds: 0, targetSeconds: 0, status: 'weekend' },
          { date: '2026-12-14', loggedSeconds: 4.5 * 3600, targetSeconds: 9 * 3600, status: 'partial' },
        ],
        totalLoggedSeconds: 10.5 * 3600,
        totalTargetSeconds: 18 * 3600,
        complianceRate: 58,
        completeDaysCount: 0,
        partialDaysCount: 2,
        missingDaysCount: 0,
        streakDays: 0,
      },
    ],
    overEstimateIssues: [],
    summary: {
      totalLoggedSeconds: 28.5 * 3600,
      totalTargetSeconds: 36 * 3600,
      complianceRate: 79,
      elapsedWorkdaysCount: 2,
      completeCells: 2,
      partialCells: 2,
      missingCells: 0,
      fullyCompliantMembersCount: 1,
      bestStreakDays: 2,
      todayLoggedMembersCount: 2,
      todayCompleteMembersCount: 1,
      totalMembersCount: 2,
    },
    cache: { cached: false, fetchedAt: '2026-12-14T08:00:00.000Z', ttlSeconds: 90 },
    warnings: [],
  }

  return {
    board: {
      projectKey: 'ACME',
      sprintHealth,
      bottlenecks,
      rhythmHighlights,
      members,
      tasks,
      handedOffToQaIssues,
      triageQueue,
      warnings: [],
    },
    compliance,
  }
}

describe('DO-017 leader-standup-digest', () => {
  it('generates structured 4-section standup Markdown, skips Sat/Sun, and groups by member', () => {
    const { board, compliance } = makeFixtureBoardAndCompliance()
    const res = buildLeaderStandupDigest({
      board,
      compliance,
      date: '2026-12-14', // Monday -> Friday 2026-12-11
      mode: 'standup',
      nowMs: Date.parse('2026-12-14T09:00:00.000+0700'),
    })

    assert.equal(res.previousWorkDate, '2026-12-11')
    assert.equal(res.mode, 'standup')
    assert.equal(res.stats.doneCount, 2)
    assert.equal(res.stats.handedOffCount, 1)
    assert.equal(res.stats.inProgressCount, 2)
    assert.equal(res.stats.blockerCount, 2) // ACME-103 + ACME-105
    assert.equal(res.stats.scopeCreepCount, 1)
    assert.equal(res.stats.loggedMembersCount, 2)
    assert.equal(res.stats.totalMembersCount, 2)

    assert.match(res.markdown, /### Daily Standup · ACME \(2026-12-14\)/)
    assert.match(res.markdown, /\*\*1\. Đã xong & Bàn giao QA/)
    assert.match(res.markdown, /`ACME-101`/)
    assert.match(res.markdown, /`ACME-105`.*QA: Hoa QA \(3d\)/)
    assert.match(res.markdown, /\*\*2\. Đang làm hôm nay \(2 task\)\*\*/)
    assert.match(res.markdown, /\*\*Minh Dev:\*\*/)
    assert.match(res.markdown, /`ACME-103`/)
    assert.match(res.markdown, /\*\*Thao Dev:\*\*/)
    assert.match(res.markdown, /`ACME-104`.*Phát sinh/)
    assert.match(res.markdown, /\*\*3\. Đang kẹt \/ Cần Leader hỗ trợ/)
    assert.match(res.markdown, /Quá hạn 2d, Treo Dev 4d/)
    assert.match(res.markdown, /Kẹt QA 3d.*QA: Hoa QA/)
    assert.match(res.markdown, /\*\*Scope Creep \(Phát sinh giữa Sprint\):\*\* \+1 task \(20%\): `ACME-104`/)
    assert.match(res.markdown, /\*\*BA chờ giao \(1\):\*\* `ACME-109`/)
    assert.match(res.markdown, /\*\*4\. Tiến độ Sprint & Logwork 9h\*\*/)
    assert.match(res.markdown, /\*\*Sprint Sprint 24:\*\* 2\/5 task hoàn thành \(40%\)/)
    assert.match(res.markdown, /\*\*Logwork 9h \(2026-12-14\):\*\* 1\/2 đạt 9h · 2\/2 đã ghi giờ/)
    assert.match(res.markdown, /\*\*Hôm trước \(2026-12-11\):\*\* 1\/2 đạt 9h/)
  })

  it('respects skipDates when resolving previousWorkDate', () => {
    const { board, compliance } = makeFixtureBoardAndCompliance()
    const res = buildLeaderStandupDigest({
      board,
      compliance,
      date: '2026-12-14',
      mode: 'standup',
      workDays: [1, 2, 3, 4, 5],
      skipDates: ['2026-12-11'], // Skip Friday -> falls back to Thursday 2026-12-10
      nowMs: Date.parse('2026-12-14T09:00:00.000+0700'),
    })

    assert.equal(res.previousWorkDate, '2026-12-10')
    assert.equal(res.stats.doneCount, 1) // Only Monday ACME-102, not Friday ACME-101
  })

  it('generates EOD digest scoped to target date and omits morning previous-day recap', () => {
    const { board, compliance } = makeFixtureBoardAndCompliance()
    const res = buildLeaderStandupDigest({
      board,
      compliance,
      date: '2026-12-14',
      mode: 'eod',
      nowMs: Date.parse('2026-12-14T17:45:00.000+0700'),
    })

    assert.equal(res.mode, 'eod')
    assert.equal(res.stats.doneCount, 1) // Only ACME-102 done on 2026-12-14
    assert.match(res.markdown, /### Báo cáo cuối ngày \(EOD\) · ACME \(2026-12-14\)/)
    assert.match(res.markdown, /`ACME-102`/)
    assert.equal(res.markdown.includes('`ACME-101`'), false)
    assert.equal(res.markdown.includes('Hôm trước (2026-12-11)'), false)
    assert.match(res.markdown, /Thao Dev \(4\.5h\/9\.0h\)/)
  })

  it('Zero-Leak guard: markdown never emits internal URLs, PATs, or filesystem paths', () => {
    const { board, compliance } = makeFixtureBoardAndCompliance()
    const res = buildLeaderStandupDigest({
      board,
      compliance,
      date: '2026-12-14',
      mode: 'standup',
      nowMs: Date.parse('2026-12-14T09:00:00.000+0700'),
    })

    assert.equal(/https?:\/\//i.test(res.markdown), false)
    assert.equal(/[A-Za-z]:\\/.test(res.markdown), false)
    assert.equal(res.markdown.includes('Bearer '), false)
  })

  it('handles empty board and empty members gracefully without throwing', () => {
    const res = buildLeaderStandupDigest({
      board: {
        projectKey: 'ACME',
        sprintHealth: buildSprintHealth(null, []),
        bottlenecks: buildBottleneckSummary([]),
        rhythmHighlights: buildRhythmHighlights({
          tasks: [],
          sprintHealth: buildSprintHealth(null, []),
          bottlenecks: buildBottleneckSummary([]),
        }),
        members: [],
        tasks: [],
        handedOffToQaIssues: [],
        triageQueue: [],
        warnings: [],
      },
      compliance: {
        days: [],
        members: [],
        summary: {
          totalLoggedSeconds: 0,
          totalTargetSeconds: 0,
          complianceRate: 0,
          elapsedWorkdaysCount: 0,
          completeCells: 0,
          partialCells: 0,
          missingCells: 0,
          fullyCompliantMembersCount: 0,
          bestStreakDays: 0,
          todayLoggedMembersCount: 0,
          todayCompleteMembersCount: 0,
          totalMembersCount: 0,
        },
        warnings: [],
      },
      date: '2026-12-14',
      mode: 'standup',
      nowMs: Date.parse('2026-12-14T09:00:00.000+0700'),
    })

    assert.match(res.markdown, /Chưa có task hoàn thành hoặc bàn giao QA mới/)
    assert.match(res.markdown, /Chưa cấu hình thành viên/)
    assert.match(res.markdown, /Không có tắc nghẽn đáng chú ý/)
  })

  it('service getLeaderStandupDigest validates date and passes previousWorkDate..date to compliance', async () => {
    const { board, compliance } = makeFixtureBoardAndCompliance()
    await assert.rejects(
      () => getLeaderStandupDigest({ date: '14-12-2026' }),
      (err: unknown) => err instanceof ApiError && err.status === 400,
    )

    let receivedRange: { from: string; to: string } | null = null
    const res = await getLeaderStandupDigest(
      { projectKey: 'ACME', date: '2026-12-14', mode: 'standup', refresh: false },
      {
        now: () => Date.parse('2026-12-14T09:00:00.000+0700'),
        getWorkCalendar: () => ({ workDays: [1, 2, 3, 4, 5], skipDates: [] }),
        getBoard: async () => ({
          ...board,
          capabilities: {
            mode: 'auto',
            projectKey: 'ACME',
            autoDetected: true,
            effectiveEnabled: true,
            permissions: {
              manageSprints: true,
              startStopSprints: true,
              administerProjects: false,
              assignIssues: true,
              editAllWorklogs: false,
              transitionIssues: true,
            },
            actions: { canDispatch: true, canReassign: true, canTransition: true, canEditAllWorklogs: false },
            source: 'jira',
            checkedAt: '2026-12-14T02:00:00.000Z',
            reason: 'OK',
            error: null,
          },
          needsLeaderActionCount: 2,
          outsideSprintCount: 0,
          activeFilter: 'all',
          cache: { cached: true, fetchedAt: '2026-12-14T02:00:00.000Z', ttlSeconds: 90 },
        }),
        getCompliance: async (opts) => {
          receivedRange = { from: opts.from, to: opts.to }
          return compliance
        },
      },
    )

    assert.deepEqual(receivedRange, { from: '2026-12-11', to: '2026-12-14' })
    assert.equal(res.projectKey, 'ACME')
    assert.equal(res.stats.doneCount, 2)
  })

  it('reports zero logged hours gracefully in EOD digest when no member logged today', () => {
    const { board, compliance } = makeFixtureBoardAndCompliance()
    const zeroTodayCompliance: LeaderLogworkComplianceResponse = {
      ...compliance,
      members: compliance.members.map((m) => ({
        ...m,
        cells: m.cells.map((cell) =>
          cell.date === '2026-12-14'
            ? { ...cell, loggedSeconds: 0, status: 'missing' as const }
            : cell,
        ),
      })),
      summary: {
        ...compliance.summary,
        todayLoggedMembersCount: 0,
        todayCompleteMembersCount: 0,
      },
    }

    const res = buildLeaderStandupDigest({
      board,
      compliance: zeroTodayCompliance,
      date: '2026-12-14',
      mode: 'eod',
      nowMs: Date.parse('2026-12-14T18:00:00.000+0700'),
    })

    assert.match(res.markdown, /\*\*Logwork 9h \(2026-12-14\):\*\* 0\/2 đạt 9h · 0\/2 đã ghi giờ · Thiếu\/chưa đủ:/)
    assert.equal(res.stats.loggedMembersCount, 0)
    assert.equal(res.stats.totalMembersCount, 2)
  })

  it('truncates long Scope Creep key lists (>6) and emits zero-leak Markdown', () => {
    const { board, compliance } = makeFixtureBoardAndCompliance()
    const manyCreepTasks: LeaderTaskCard[] = Array.from({ length: 8 }, (_, idx) =>
      makeCard({
        key: `ACME-20${idx + 1}`,
        statusBucket: 'in_progress',
        isScopeCreep: true,
        inOpenSprint: true,
        inActiveSprint: true,
      }),
    )
    const bigBoard: DigestBoardInput = {
      ...board,
      tasks: manyCreepTasks,
      sprintHealth: buildSprintHealth(
        {
          id: 24,
          name: 'Sprint 24',
          state: 'ACTIVE',
          startDate: '2026-12-08',
          endDate: '2026-12-19',
          goal: null,
        },
        manyCreepTasks,
        board.handedOffToQaIssues,
      ),
    }

    const res = buildLeaderStandupDigest({
      board: bigBoard,
      compliance,
      date: '2026-12-14',
      mode: 'standup',
      nowMs: Date.parse('2026-12-14T09:00:00.000+0700'),
    })

    assert.match(res.markdown, /\+8 task/)
    assert.match(res.markdown, /\(\+2\)/)
    assert.equal(/https?:\/\//i.test(res.markdown), false)
    assert.equal(/C:\\|\/Users\//i.test(res.markdown), false)
    assert.equal(/Bearer\s+/i.test(res.markdown), false)
  })

  it('skips configured holiday skipDates when resolving previousWorkDate in getLeaderStandupDigest', async () => {
    const { board, compliance } = makeFixtureBoardAndCompliance()
    let receivedFrom = ''
    const res = await getLeaderStandupDigest(
      { projectKey: 'ACME', date: '2026-12-14', mode: 'standup' },
      {
        now: () => Date.parse('2026-12-14T09:00:00.000+0700'),
        getWorkCalendar: () => ({ workDays: [1, 2, 3, 4, 5], skipDates: ['2026-12-11'] }),
        getBoard: async () => ({
          ...board,
          capabilities: {
            mode: 'on',
            projectKey: 'ACME',
            autoDetected: true,
            effectiveEnabled: true,
            permissions: {
              manageSprints: true,
              startStopSprints: true,
              administerProjects: true,
              assignIssues: true,
              editAllWorklogs: true,
              transitionIssues: true,
            },
            actions: { canDispatch: true, canReassign: true, canTransition: true, canEditAllWorklogs: true },
            source: 'jira',
            checkedAt: '2026-12-14T02:00:00.000Z',
            reason: 'OK',
            error: null,
          },
          needsLeaderActionCount: 0,
          outsideSprintCount: 0,
          activeFilter: 'all',
          cache: { cached: true, fetchedAt: '2026-12-14T02:00:00.000Z', ttlSeconds: 90 },
        }),
        getCompliance: async (opts) => {
          receivedFrom = opts.from
          return compliance
        },
      },
    )
    assert.equal(res.previousWorkDate, '2026-12-10')
    assert.equal(receivedFrom, '2026-12-10')
  })
})
