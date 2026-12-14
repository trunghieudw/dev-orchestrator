import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { defaultLeaderModeConfig, reloadConfig, resetConfigCacheForTests, type LeaderModeConfig } from '../config'
import { ApiError } from '../utils/http'
import {
  buildBaTriageJql,
  buildMemberCapacities,
  buildSprintHealth,
  buildTeamWorkloadJql,
  buildTriageNotificationEvents,
  buildTriageQueue,
  classifyLeaderStatus,
  computeCapacityLoad,
  mapRawLeaderIssue,
  partitionLeaderBoardIssues,
  type RawLeaderIssue,
} from '../utils/leader-board'
import {
  appendJiraNotifications,
  dismissTriageNotificationsForIssue,
  listJiraNotifications,
} from './jira-notifications.service'
import { getLeaderBoard } from './leader-board.service'

function rawIssue(
  key: string,
  overrides: {
    summary?: string
    statusName?: string
    statusCategory?: string
    issueType?: string
    priority?: string
    assignee?: string | null
    assigneeDisplayName?: string | null
    reporter?: string | null
    reporterDisplayName?: string | null
    dueDate?: string | null
    originalSec?: number
    remainingSec?: number
    spentSec?: number
    created?: string
    updated?: string
    sprintRaw?: string
  } = {},
): RawLeaderIssue {
  return {
    key,
    fields: {
      summary: overrides.summary ?? `Task ${key}`,
      status: {
        name: overrides.statusName ?? 'In Progress',
        statusCategory: { key: overrides.statusCategory ?? 'indeterminate' },
      },
      issuetype: { name: overrides.issueType ?? 'Task' },
      priority: overrides.priority ? { name: overrides.priority } : null,
      assignee:
        overrides.assignee === null
          ? null
          : { name: overrides.assignee ?? 'minh.dev', displayName: overrides.assigneeDisplayName ?? 'Minh Dev' },
      reporter:
        overrides.reporter === null
          ? null
          : { name: overrides.reporter ?? 'vy.ba', displayName: overrides.reporterDisplayName ?? 'Vy BA' },
      duedate: overrides.dueDate ?? null,
      timeoriginalestimate: overrides.originalSec ?? 8 * 3600,
      timeestimate: overrides.remainingSec ?? 4 * 3600,
      timespent: overrides.spentSec ?? 4 * 3600,
      created: overrides.created ?? '2026-12-08T08:00:00.000+0700',
      updated: overrides.updated ?? '2026-12-13T08:00:00.000+0700',
      ...(overrides.sprintRaw ? { customfield_10101: [overrides.sprintRaw] } : {}),
    },
  }
}

describe('leader-board helpers & anti-N+1 service', { concurrency: false }, () => {
  let tmpHome = ''
  const prevHome = process.env.DEV_ORCHESTRATOR_HOME

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-leader-board-'))
    process.env.DEV_ORCHESTRATOR_HOME = tmpHome
    resetConfigCacheForTests()
    reloadConfig({ homeDir: tmpHome, migrateLegacy: false })
  })

  afterEach(async () => {
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome
    resetConfigCacheForTests()
    await fs.rm(tmpHome, { recursive: true, force: true })
  })

  it('builds JQL 1 with deduplicated member usernames and safe empty-member fallback', () => {
    const jql1 = buildTeamWorkloadJql('erp', ['alex.dev', 'minh.dev', 'ALEX.DEV'])
    assert.ok(jql1.startsWith('project = "ERP"'))
    assert.ok(jql1.includes('sprint in openSprints()'))
    assert.ok(jql1.includes('assignee in ("alex.dev", "minh.dev")'))

    const emptyMembersJql1 = buildTeamWorkloadJql('ERP', [])
    assert.equal(emptyMembersJql1.includes('assignee in ()'), false)
    assert.ok(emptyMembersJql1.includes('sprint in openSprints()'))
  })

  it('builds JQL 2 for BA triage queue, supports override, and returns null if baUsers empty', () => {
    const jql2 = buildBaTriageJql('ERP', ['vy.ba', 'tuan.ba'])
    assert.ok(jql2)
    assert.ok(jql2.includes('reporter in ("vy.ba", "tuan.ba")'))
    assert.ok(jql2.includes('(assignee is EMPTY OR assignee = currentUser())'))

    assert.equal(buildBaTriageJql('ERP', []), null)
    assert.equal(buildBaTriageJql('ERP', [], 'project = ERP AND labels = triage'), 'project = ERP AND labels = triage')
  })

  it('classifies Jira DC statuses into To Do / In Progress / Chờ kiểm / Done', () => {
    assert.equal(classifyLeaderStatus('To Do', 'new'), 'todo')
    assert.equal(classifyLeaderStatus('In Progress', 'indeterminate'), 'in_progress')
    assert.equal(classifyLeaderStatus('Re-open', 'indeterminate'), 'in_progress')
    assert.equal(classifyLeaderStatus('Chờ kiểm', 'indeterminate'), 'waiting_qa')
    assert.equal(classifyLeaderStatus('Đang kiểm thử', 'indeterminate'), 'waiting_qa')
    assert.equal(classifyLeaderStatus('Ready for QA', 'indeterminate'), 'waiting_qa')
    assert.equal(classifyLeaderStatus('Done', 'done'), 'done')
    assert.equal(classifyLeaderStatus('Hoàn thành', 'indeterminate'), 'done')
  })

  it('flags stale in-progress, overdue, and scope-creep tasks against thresholds and sprint start', () => {
    const cfg = defaultLeaderModeConfig()
    const nowMs = Date.parse('2026-12-14T10:00:00.000+0700')
    const sprintStartMs = Date.parse('2026-12-07T08:00:00.000+0700')
    const sprintStr = 'com.atlassian.greenhopper.service.sprint.Sprint@1[id=10,state=ACTIVE,name=Sprint 10,startDate=2026-12-07T08:00:00.000+07:00,endDate=2026-12-18T18:00:00.000+07:00]'

    const staleInProg = mapRawLeaderIssue({
      raw: rawIssue('ERP-1', {
        statusName: 'In Progress',
        statusCategory: 'indeterminate',
        updated: '2026-12-10T09:00:00.000+0700',
        created: '2026-12-09T09:00:00.000+0700',
        dueDate: '2026-12-12',
        sprintRaw: sprintStr,
      }),
      jiraBaseUrl: 'https://jira.example.com',
      sprintFieldId: 'customfield_10101',
      activeSprintStartMs: sprintStartMs,
      thresholds: cfg.thresholds,
      nowMs,
      todayIso: '2026-12-14',
    })!

    assert.equal(staleInProg.isStale, true)
    assert.equal(staleInProg.staleDays, 4)
    assert.equal(staleInProg.isOverdue, true)
    assert.equal(staleInProg.overdueDays, 2)
    assert.equal(staleInProg.isScopeCreep, true)
  })

  it('flags stale Chờ kiểm using staleReviewDays and flags missing estimate/dueDate on triage cards', () => {
    const cfg = defaultLeaderModeConfig()
    const nowMs = Date.parse('2026-12-14T10:00:00.000+0700')

    const staleQa = mapRawLeaderIssue({
      raw: rawIssue('ERP-2', {
        statusName: 'Chờ kiểm',
        statusCategory: 'indeterminate',
        updated: '2026-12-11T09:00:00.000+0700',
      }),
      jiraBaseUrl: 'https://jira.example.com',
      sprintFieldId: null,
      activeSprintStartMs: null,
      thresholds: cfg.thresholds,
      nowMs,
      todayIso: '2026-12-14',
    })!
    assert.equal(staleQa.isStale, true)
    assert.match(staleQa.staleReason ?? '', /Chờ kiểm quá 3 ngày/)

    const triageMissing = mapRawLeaderIssue({
      raw: rawIssue('ERP-3', { originalSec: 0, remainingSec: 0, dueDate: null, assignee: null }),
      jiraBaseUrl: 'https://jira.example.com',
      sprintFieldId: null,
      activeSprintStartMs: null,
      thresholds: cfg.thresholds,
      nowMs,
      todayIso: '2026-12-14',
    })!
    assert.equal(triageMissing.missingEstimate, true)
    assert.equal(triageMissing.missingDueDate, true)
  })

  it('evaluates Capacity Radar load levels across task count, remaining hours, and overdue count', () => {
    const cfg = defaultLeaderModeConfig()
    assert.equal(
      computeCapacityLoad({ inProgressCount: 1, remainingSeconds: 8 * 3600, overdueCount: 0, staleCount: 0, thresholds: cfg.thresholds }).level,
      'normal',
    )
    assert.equal(
      computeCapacityLoad({ inProgressCount: 3, remainingSeconds: 10 * 3600, overdueCount: 0, staleCount: 0, thresholds: cfg.thresholds }).level,
      'warning',
    )
    assert.equal(
      computeCapacityLoad({ inProgressCount: 4, remainingSeconds: 12 * 3600, overdueCount: 0, staleCount: 0, thresholds: cfg.thresholds }).level,
      'overloaded',
    )
    assert.equal(
      computeCapacityLoad({ inProgressCount: 1, remainingSeconds: 26 * 3600, overdueCount: 0, staleCount: 0, thresholds: cfg.thresholds }).level,
      'overloaded',
    )
    assert.equal(
      computeCapacityLoad({ inProgressCount: 1, remainingSeconds: 4 * 3600, overdueCount: 2, staleCount: 0, thresholds: cfg.thresholds }).level,
      'overloaded',
    )
  })

  it('groups sprint tasks by configured members and unconfigured assignees without dropping tasks', () => {
    const cfg = defaultLeaderModeConfig()
    const nowMs = Date.parse('2026-12-14T10:00:00.000+0700')
    const mapped = [
      mapRawLeaderIssue({
        raw: rawIssue('ERP-10', { assignee: 'minh.dev', remainingSec: 12 * 3600, statusName: 'In Progress' }),
        jiraBaseUrl: 'https://jira.example.com',
        sprintFieldId: null,
        activeSprintStartMs: null,
        thresholds: cfg.thresholds,
        nowMs,
        todayIso: '2026-12-14',
      })!,
      mapRawLeaderIssue({
        raw: rawIssue('ERP-11', { assignee: 'minh.dev', remainingSec: 14 * 3600, statusName: 'In Progress' }),
        jiraBaseUrl: 'https://jira.example.com',
        sprintFieldId: null,
        activeSprintStartMs: null,
        thresholds: cfg.thresholds,
        nowMs,
        todayIso: '2026-12-14',
      })!,
      mapRawLeaderIssue({
        raw: rawIssue('ERP-12', { assignee: 'thao.dev', statusName: 'Done', statusCategory: 'done', remainingSec: 0 }),
        jiraBaseUrl: 'https://jira.example.com',
        sprintFieldId: null,
        activeSprintStartMs: null,
        thresholds: cfg.thresholds,
        nowMs,
        todayIso: '2026-12-14',
      })!,
      mapRawLeaderIssue({
        raw: rawIssue('ERP-13', { assignee: 'guest.dev', assigneeDisplayName: 'Guest Dev', statusName: 'To Do', statusCategory: 'new' }),
        jiraBaseUrl: 'https://jira.example.com',
        sprintFieldId: null,
        activeSprintStartMs: null,
        thresholds: cfg.thresholds,
        nowMs,
        todayIso: '2026-12-14',
      })!,
    ]

    const lanes = buildMemberCapacities({
      configuredMembers: [
        { username: 'minh.dev', displayName: 'Minh Dev', role: 'BE', dailyTargetHours: 9 },
        { username: 'thao.dev', displayName: 'Thao Dev', role: 'FE', dailyTargetHours: 9 },
      ],
      tasks: mapped,
      thresholds: cfg.thresholds,
    })

    assert.equal(lanes.length, 3)
    assert.equal(lanes[0]!.inProgressCount, 2)
    assert.equal(lanes[0]!.remainingSeconds, 26 * 3600)
    assert.equal(lanes[0]!.loadLevel, 'overloaded')
    assert.equal(lanes[1]!.doneCount, 1)
    assert.equal(lanes[1]!.loadLevel, 'normal')
    assert.equal(lanes[2]!.isConfigured, false)
    assert.equal(lanes[2]!.todoCount, 1)

    const health = buildSprintHealth(null, mapped)
    assert.deepEqual(health.counts, { done: 1, waitingQa: 0, inProgress: 2, todo: 1 })
    assert.equal(health.totalRemainingSeconds, 30 * 3600)
  })

  it('R-03 guard: fetches Leader Board with at most 2 batched JQL queries for 12 members (zero N+1)', async () => {
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      mode: 'auto',
      projectKey: 'ERP',
      members: Array.from({ length: 12 }, (_, idx) => ({
        username: `dev${idx + 1}`,
        displayName: `Developer ${idx + 1}`,
        role: 'DEV',
        dailyTargetHours: 9,
      })),
      baUsers: [
        { username: 'vy.ba', displayName: 'Vy BA' },
        { username: 'tuan.ba', displayName: 'Tuan BA' },
      ],
    }

    const searchQueries: string[] = []
    const board = await getLeaderBoard(
      { refresh: true },
      {
        now: () => Date.parse('2026-12-14T10:00:00.000+0700'),
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        hasJiraPat: () => true,
        getJiraBaseUrl: () => 'https://jira.example.com',
        getSprintFieldId: async () => 'customfield_10101',
        fetchPermissions: async () => ({
          MANAGE_SPRINTS_PERMISSION: { havePermission: true },
          ASSIGN_ISSUES: { havePermission: true },
        }),
        searchIssues: async (jql) => {
          searchQueries.push(jql)
          if (jql.includes('reporter in')) {
            return [rawIssue('ERP-900', { assignee: null, reporter: 'vy.ba', created: '2026-12-14T06:00:00.000+0700', originalSec: 0, remainingSec: 0 })]
          }
          return [
            rawIssue('ERP-101', { assignee: 'dev1', statusName: 'In Progress' }),
            rawIssue('ERP-102', { assignee: 'dev5', statusName: 'Chờ kiểm' }),
            rawIssue('ERP-103', { assignee: 'dev12', statusName: 'Done', statusCategory: 'done', remainingSec: 0 }),
          ]
        },
        appendNotifications: async () => [],
      },
    )

    assert.equal(searchQueries.length, 2)
    assert.equal(board.members.length, 12)
    assert.equal(board.triageQueue.length, 1)
    assert.equal(board.triageQueue[0]!.dedupeKey, 'leader:triage:ERP-900:2026-12-14T06:00:00.000+0700')
  })

  it('handles empty members & baUsers without generating invalid in () JQL clauses and returns empty triageQueue', async () => {
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      mode: 'auto',
      projectKey: 'ERP',
      members: [],
      baUsers: [],
      triageJqlOverride: '',
    }

    assert.equal(buildBaTriageJql('ERP', ['  ', ''], ''), null)
    const jqlEmpty = buildTeamWorkloadJql('ERP', ['  ', ''])
    assert.equal(jqlEmpty.includes('assignee in'), false)
    assert.equal(jqlEmpty.includes('in ()'), false)

    const executedJql: string[] = []
    const board = await getLeaderBoard(
      { refresh: true },
      {
        now: () => Date.parse('2026-12-14T10:00:00.000+0700'),
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        hasJiraPat: () => true,
        getJiraBaseUrl: () => 'https://jira.example.com',
        getSprintFieldId: async () => 'customfield_10101',
        fetchPermissions: async () => ({
          MANAGE_SPRINTS_PERMISSION: { havePermission: true },
          ASSIGN_ISSUES: { havePermission: false },
        }),
        searchIssues: async (jql) => {
          executedJql.push(jql)
          return [rawIssue('ERP-701', { assignee: 'dev1', statusName: 'In Progress' })]
        },
        appendNotifications: async () => [],
      },
    )

    assert.equal(executedJql.length, 1)
    assert.equal(executedJql[0]!.includes('assignee in'), false)
    assert.equal(executedJql[0]!.includes('reporter in'), false)
    assert.equal(executedJql[0]!.includes('in ()'), false)
    assert.deepEqual(board.triageQueue, [])
    assert.equal(board.capabilities.permissions.assignIssues, false)
    assert.equal(board.capabilities.actions.canDispatch, false)
    assert.equal(board.capabilities.actions.canReassign, false)
    assert.ok(board.warnings.some((w) => w.includes('baUsers')))
  })

  it('deduplicates triage notifications with leader:triage:<key>:<created> and prevents re-creation after read', async () => {
    const cfg = defaultLeaderModeConfig()
    const triageItems = buildTriageQueue({
      rawIssues: [
        rawIssue('ERP-500', { assignee: null, reporter: 'vy.ba', created: '2026-12-14T05:00:00.000+0700' }),
        rawIssue('ERP-501', { assignee: null, reporter: 'tuan.ba', created: '2026-12-14T06:30:00.000+0700' }),
      ],
      jiraBaseUrl: 'https://jira.example.com',
      sprintFieldId: null,
      thresholds: cfg.thresholds,
      baUsers: [{ username: 'vy.ba', displayName: 'Vy Pham' }],
      nowMs: Date.parse('2026-12-14T08:00:00.000+0700'),
    })
    assert.equal(triageItems[0]!.reporterDisplayName, 'Vy Pham')
    assert.equal(triageItems[0]!.waitingHours, 3)

    const events = buildTriageNotificationEvents(triageItems)
    const first = await appendJiraNotifications(events, '2026-12-14T08:00:00.000Z')
    assert.equal(first.length, 2)

    const second = await appendJiraNotifications(events, '2026-12-14T08:01:00.000Z')
    assert.equal(second.length, 0)

    const afterPoll = await listJiraNotifications()
    assert.equal(afterPoll.items.length, 2)
  })

  it('dismisses triage notification when task is dispatched and keeps seenKey against immediate re-notify', async () => {
    const cfg = defaultLeaderModeConfig()
    const triageItems = buildTriageQueue({
      rawIssues: [
        rawIssue('ERP-600', { assignee: null, reporter: 'vy.ba', created: '2026-12-14T05:00:00.000+0700' }),
        rawIssue('ERP-601', { assignee: null, reporter: 'tuan.ba', created: '2026-12-14T06:30:00.000+0700' }),
      ],
      jiraBaseUrl: 'https://jira.example.com',
      sprintFieldId: null,
      thresholds: cfg.thresholds,
      baUsers: [{ username: 'vy.ba', displayName: 'Vy Pham' }],
      nowMs: Date.parse('2026-12-14T08:00:00.000+0700'),
    })
    const events = buildTriageNotificationEvents(triageItems)
    await appendJiraNotifications(events, '2026-12-14T08:00:00.000Z')

    const afterDismiss = await dismissTriageNotificationsForIssue('ERP-600')
    assert.equal(afterDismiss.items.length, 1)
    assert.equal(afterDismiss.items[0]!.issueKey, 'ERP-601')

    // Even if Jira search index lags for a second, same dedupeKey is NOT re-added.
    const retryAdd = await appendJiraNotifications(events, '2026-12-14T08:00:05.000Z')
    assert.equal(retryAdd.length, 0)
  })

  it('DO-015 & DO-016: classifies staleInProgress, staleReview, dueSoon, missingInput, bottlenecks, rhythmHighlights, and ?filter=action', async () => {
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      mode: 'auto',
      projectKey: 'ERP',
      members: [
        { username: 'minh.dev', displayName: 'Minh Dev', role: 'BE', dailyTargetHours: 9 },
        { username: 'thao.dev', displayName: 'Thao Dev', role: 'FE', dailyTargetHours: 9 },
      ],
      baUsers: [{ username: 'vy.ba', displayName: 'Vy BA' }],
    }

    const activeSprintStr =
      'com.atlassian.greenhopper.service.sprint.Sprint@1[id=88,name=Sprint 88,state=ACTIVE,startDate=2026-12-08T08:00:00.000+07:00,endDate=2026-12-19T18:00:00.000+07:00]'
    const nowMs = Date.parse('2026-12-14T09:00:00.000+0700')
    const queries: string[] = []

    const searchIssues = async (jql: string): Promise<RawLeaderIssue[]> => {
      queries.push(jql)
      if (jql.includes('reporter in')) {
        return [
          // Unassigned BA triage item
          rawIssue('ERP-910', { assignee: null, reporter: 'vy.ba', originalSec: 0, remainingSec: 0 }),
          // Duplicate key also on board -> must be deduplicated in needsLeaderActionCount!
          rawIssue('ERP-802', {
            assignee: 'thao.dev',
            statusName: 'Đang kiểm thử',
            updated: '2026-12-10T08:00:00.000+0700',
            sprintRaw: activeSprintStr,
          }),
        ]
      }
      return [
        // Stale In Progress (4 days) - NOT needsLeaderAction unless overdue/missingInput
        rawIssue('ERP-801', {
          assignee: 'minh.dev',
          statusName: 'In Progress',
          updated: '2026-12-10T08:00:00.000+0700',
          dueDate: '2026-12-18',
          sprintRaw: activeSprintStr,
        }),
        // Stale Review (Chờ kiểm / Đang kiểm thử > 2 days) -> needsLeaderAction!
        rawIssue('ERP-802', {
          assignee: 'thao.dev',
          statusName: 'Đang kiểm thử',
          updated: '2026-12-10T08:00:00.000+0700',
          dueDate: '2026-12-15', // tomorrow -> dueSoon!
          sprintRaw: activeSprintStr,
        }),
        // Overdue (2 days) -> needsLeaderAction!
        rawIssue('ERP-803', {
          assignee: 'minh.dev',
          statusName: 'In Progress',
          updated: '2026-12-14T08:00:00.000+0700',
          dueDate: '2026-12-12',
          sprintRaw: activeSprintStr,
        }),
        // Missing estimate in Active Sprint -> needsLeaderAction!
        rawIssue('ERP-804', {
          assignee: 'thao.dev',
          statusName: 'To Do',
          statusCategory: 'new',
          updated: '2026-12-14T08:00:00.000+0700',
          dueDate: '2026-12-17',
          originalSec: 0,
          remainingSec: 0,
          sprintRaw: activeSprintStr,
        }),
        // Healthy Done task -> never stale/overdue/missingInput
        rawIssue('ERP-805', {
          assignee: 'thao.dev',
          statusName: 'Done',
          statusCategory: 'done',
          dueDate: '2026-12-10',
          originalSec: 0,
          remainingSec: 0,
          sprintRaw: activeSprintStr,
        }),
      ]
    }

    const full = await getLeaderBoard(
      { refresh: true, filter: 'all' },
      {
        now: () => nowMs,
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        hasJiraPat: () => true,
        getJiraBaseUrl: () => 'https://jira.example.com',
        getSprintFieldId: async () => 'customfield_10101',
        fetchPermissions: async () => ({
          MANAGE_SPRINTS_PERMISSION: { havePermission: true },
          ASSIGN_ISSUES: { havePermission: true },
        }),
        searchIssues,
        appendNotifications: async () => [],
      },
    )

    assert.equal(queries.length, 2)
    assert.deepEqual(full.bottlenecks, {
      staleInProgressCount: 1,
      staleReviewCount: 1,
      overdueCount: 1,
      dueSoonCount: 1,
      missingInputCount: 1,
    })
    // ERP-910 (triage) + ERP-802 (deduped) + ERP-803 + ERP-804 = 4 unique keys
    assert.equal(full.needsLeaderActionCount, 4)
    assert.equal(full.rhythmHighlights.qaBlockedCount, 1)
    assert.equal(full.rhythmHighlights.flowHealthPercent, 25) // 1 of 4 open tasks is not stale/overdue (ERP-804)
    assert.equal(full.rhythmHighlights.activeSprintCompletionPercent, 20) // 1 of 5 done

    const byKey = new Map(full.tasks.map((t) => [t.key, t]))
    assert.equal(byKey.get('ERP-801')!.isStaleInProgress, true)
    assert.equal(byKey.get('ERP-801')!.isStaleReview, false)
    assert.equal(byKey.get('ERP-801')!.needsLeaderAction, false)

    assert.equal(byKey.get('ERP-802')!.isStaleReview, true)
    assert.equal(byKey.get('ERP-802')!.isDueSoon, true)
    assert.equal(byKey.get('ERP-802')!.needsLeaderAction, true)
    assert.ok(byKey.get('ERP-802')!.leaderActionReasons.some((r) => r.includes('Chờ kiểm')))

    assert.equal(byKey.get('ERP-804')!.isMissingInput, true)
    assert.equal(byKey.get('ERP-804')!.needsLeaderAction, true)
    assert.equal(byKey.get('ERP-805')!.isMissingInput, false)
    assert.equal(byKey.get('ERP-805')!.isOverdue, false)

    // Filter = action returns only board tasks with needsLeaderAction=true while preserving top summary
    const actionOnly = await getLeaderBoard(
      { refresh: true, filter: 'action' },
      {
        now: () => nowMs,
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        hasJiraPat: () => true,
        getJiraBaseUrl: () => 'https://jira.example.com',
        getSprintFieldId: async () => 'customfield_10101',
        fetchPermissions: async () => ({
          MANAGE_SPRINTS_PERMISSION: { havePermission: true },
          ASSIGN_ISSUES: { havePermission: true },
        }),
        searchIssues,
        appendNotifications: async () => [],
      },
    )
    assert.equal(actionOnly.activeFilter, 'action')
    assert.deepEqual(
      actionOnly.tasks.map((t) => t.key),
      ['ERP-802', 'ERP-803', 'ERP-804'],
    )
    assert.equal(actionOnly.needsLeaderActionCount, 4)
    assert.equal(actionOnly.bottlenecks.staleInProgressCount, 1)
  })

  it('scopes Team Hub strictly to configured members so unrelated project assignees never clutter the board', async () => {
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      mode: 'on',
      projectKey: 'ERP',
      members: [
        { username: 'minh.dev', displayName: 'Minh Dev', role: 'BE', dailyTargetHours: 9 },
        { username: 'thao.dev', displayName: 'Thao Dev', role: 'FE', dailyTargetHours: 9 },
      ],
      baUsers: [],
    }

    const executedJql: string[] = []
    const board = await getLeaderBoard(
      { refresh: true },
      {
        now: () => Date.parse('2026-12-14T10:00:00.000+0700'),
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        hasJiraPat: () => true,
        getJiraBaseUrl: () => 'https://jira.example.com',
        getSprintFieldId: async () => 'customfield_10101',
        fetchPermissions: async () => ({
          ASSIGN_ISSUES: { havePermission: true },
        }),
        searchIssues: async (jql) => {
          executedJql.push(jql)
          return [
            rawIssue('ERP-901', { assignee: 'minh.dev', statusName: 'In Progress' }),
            rawIssue('ERP-902', { assignee: 'outsider.dev', assigneeDisplayName: 'Other Team', statusName: 'In Progress' }),
            rawIssue('ERP-903', { assignee: null, statusName: 'To Do', statusCategory: 'new' }),
          ]
        },
        appendNotifications: async () => [],
      },
    )

    assert.equal(executedJql.length, 1)
    assert.ok(executedJql[0]!.includes('assignee in ("minh.dev", "thao.dev") AND (sprint in openSprints() OR statusCategory != Done)'))
    assert.ok(executedJql[0]!.includes('assignee WAS IN ("minh.dev", "thao.dev")'))
    assert.deepEqual(board.tasks.map((t) => t.key), ['ERP-901'])
    assert.deepEqual(board.members.map((m) => m.username), ['minh.dev', 'thao.dev'])
    assert.equal(board.warnings.length, 0)
  })

  it('Phase 3 Refinement 1: falls back smoothly when Jira DC rejects WAS IN with HTTP 400 and preserves board data', async () => {
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      mode: 'on',
      projectKey: 'ERP',
      members: [{ username: 'minh.dev', displayName: 'Minh Dev', role: 'BE', dailyTargetHours: 9 }],
      baUsers: [],
    }

    const queries: string[] = []
    const activeSprintStr =
      'com.atlassian.greenhopper.service.sprint.Sprint@1[id=88,name=Sprint 88,state=ACTIVE,startDate=2026-12-08T08:00:00.000+07:00,endDate=2026-12-19T18:00:00.000+07:00]'

    const board = await getLeaderBoard(
      { refresh: true },
      {
        now: () => Date.parse('2026-12-14T10:00:00.000+0700'),
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        hasJiraPat: () => true,
        getJiraBaseUrl: () => 'https://jira.example.com',
        getSprintFieldId: async () => 'customfield_10101',
        fetchPermissions: async () => ({ ASSIGN_ISSUES: { havePermission: true } }),
        searchIssues: async (jql) => {
          queries.push(jql)
          if (jql.includes('WAS IN')) {
            throw new ApiError(400, 'Operator WAS IN not supported')
          }
          return [rawIssue('ERP-911', { assignee: 'minh.dev', statusName: 'In Progress', sprintRaw: activeSprintStr })]
        },
        appendNotifications: async () => [],
      },
    )

    assert.equal(queries.length, 2)
    assert.equal(queries[0]!.includes('WAS IN'), true)
    assert.equal(queries[1]!.includes('WAS IN'), false)
    assert.equal(board.tasks.length, 1)
    assert.equal(board.tasks[0]!.key, 'ERP-911')
    assert.ok(board.warnings.some((w) => w.includes('WAS IN') && w.includes('fallback')))
  })

  it('Phase 3 Refinement 1: does NOT swallow non-400 errors on team JQL search', async () => {
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      mode: 'on',
      projectKey: 'ERP',
      members: [{ username: 'minh.dev', displayName: 'Minh Dev', role: 'BE', dailyTargetHours: 9 }],
      baUsers: [],
    }

    await assert.rejects(
      () =>
        getLeaderBoard(
          { refresh: true },
          {
            now: () => Date.parse('2026-12-14T10:00:00.000+0700'),
            getLeaderConfig: () => cfg,
            resolveProjectKey: async () => 'ERP',
            hasJiraPat: () => true,
            getJiraBaseUrl: () => 'https://jira.example.com',
            getSprintFieldId: async () => 'customfield_10101',
            fetchPermissions: async () => ({ ASSIGN_ISSUES: { havePermission: true } }),
            searchIssues: async () => {
              throw new ApiError(401, 'PAT expired')
            },
            appendNotifications: async () => [],
          },
        ),
      (err: unknown) => err instanceof ApiError && err.status === 401,
    )
  })

  it('Phase 3: tracks handedOffToQaIssues separately from Dev Capacity Radar while counting SprintHealth, bottlenecks, outsideSprintCount & Scope Creep (DO-018)', async () => {
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      mode: 'on',
      projectKey: 'ERP',
      members: [
        { username: 'minh.dev', displayName: 'Minh Dev', role: 'BE', dailyTargetHours: 9 },
        { username: 'thao.dev', displayName: 'Thao Dev', role: 'FE', dailyTargetHours: 9 },
      ],
      baUsers: [],
    }

    const activeSprintStr =
      'com.atlassian.greenhopper.service.sprint.Sprint@1[id=88,name=Sprint 88,state=ACTIVE,startDate=2026-12-08T08:00:00.000+07:00,endDate=2026-12-19T18:00:00.000+07:00]'
    const nowMs = Date.parse('2026-12-14T10:00:00.000+0700')

    const board = await getLeaderBoard(
      { refresh: true },
      {
        now: () => nowMs,
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        hasJiraPat: () => true,
        getJiraBaseUrl: () => 'https://jira.example.com',
        getSprintFieldId: async () => 'customfield_10101',
        fetchPermissions: async () => ({ ASSIGN_ISSUES: { havePermission: true } }),
        searchIssues: async () => [
          // 1. In Sprint, pre-sprint created (not scope creep)
          rawIssue('ERP-950', {
            assignee: 'minh.dev',
            statusName: 'In Progress',
            created: '2026-12-08T07:30:00.000+0700', // 30m before sprint start!
            dueDate: '2026-12-18',
            sprintRaw: activeSprintStr,
          }),
          // 2. In Sprint, created after sprint start in UTC Z -> Scope Creep!
          rawIssue('ERP-951', {
            assignee: 'thao.dev',
            statusName: 'In Progress',
            created: '2026-12-08T01:30:00.000Z', // 08:30 +0700 -> 30m after 08:00 +0700 sprint start!
            dueDate: '2026-12-18',
            sprintRaw: activeSprintStr,
          }),
          // 3. Outside Sprint open To Do backlog item -> outsideSprintCount!
          rawIssue('ERP-952', {
            assignee: 'thao.dev',
            statusName: 'To Do',
            statusCategory: 'new',
            created: '2026-12-01T08:00:00.000+0700',
            dueDate: '2026-12-25',
          }),
          // 4. Handed off to external QA in open Sprint & stale review (3d) -> handedOffToQaIssues ONLY!
          rawIssue('ERP-953', {
            assignee: 'hoa.qa',
            assigneeDisplayName: 'Hoa QA',
            statusName: 'Chờ kiểm',
            statusCategory: 'indeterminate',
            updated: '2026-12-11T09:00:00.000+0700',
            created: '2026-12-10T09:00:00.000+0700', // Also scope creep!
            dueDate: '2026-12-18',
            remainingSec: 0,
            sprintRaw: activeSprintStr,
          }),
          // 5. Handed off to external QA & Done!
          rawIssue('ERP-954', {
            assignee: 'nam.qa',
            assigneeDisplayName: 'Nam QA',
            statusName: 'Done',
            statusCategory: 'done',
            updated: '2026-12-13T09:00:00.000+0700',
            created: '2026-12-05T09:00:00.000+0700',
            remainingSec: 0,
            sprintRaw: activeSprintStr,
          }),
        ],
        appendNotifications: async () => [],
      },
    )

    // External QA tasks must NOT enter Dev tasks or Dev Capacity Radar
    assert.deepEqual(
      board.tasks.map((t) => t.key),
      ['ERP-950', 'ERP-951', 'ERP-952'],
    )
    assert.deepEqual(
      board.handedOffToQaIssues.map((q) => q.key),
      ['ERP-953', 'ERP-954'],
    )
    assert.equal(board.handedOffToQaIssues[0]!.currentHolderUsername, 'hoa.qa')
    assert.equal(board.handedOffToQaIssues[0]!.currentHolderDisplayName, 'Hoa QA')
    assert.equal(board.handedOffToQaIssues[0]!.waitingDays, 3)

    // Dev members don't count QA-held waitingQa tasks
    const minh = board.members.find((m) => m.username === 'minh.dev')!
    const thao = board.members.find((m) => m.username === 'thao.dev')!
    assert.equal(minh.waitingQaCount, 0)
    assert.equal(thao.waitingQaCount, 0)
    assert.equal(thao.tasks.find((t) => t.key === 'ERP-952')!.inOpenSprint, false)
    assert.equal(minh.tasks.find((t) => t.key === 'ERP-950')!.sprintName, 'Sprint 88')

    // Outside sprint backlog count (only ERP-952)
    assert.equal(board.outsideSprintCount, 1)

    // SprintHealth counts only open Sprint tasks (ERP-950, 951, 953, 954 = 4 tasks), including QA-held tasks!
    assert.equal(board.sprintHealth.sprintName, 'Sprint 88')
    assert.equal(board.sprintHealth.totalTasks, 4)
    assert.deepEqual(board.sprintHealth.counts, { done: 1, waitingQa: 1, inProgress: 2, todo: 0 })
    // ERP-951 (08:30 +0700) + ERP-953 (Dec 10) = 2 / 4 = 50% Scope Creep (ERP-950 at 07:30 +0700 is NOT creep!)
    assert.equal(board.sprintHealth.scopeCreepCount, 2)
    assert.equal(board.sprintHealth.scopeCreepPercent, 50)

    // Bottlenecks & needsLeaderAction STILL include external QA stale review (ERP-953)
    assert.equal(board.bottlenecks.staleReviewCount, 1)
    assert.equal(board.rhythmHighlights.qaBlockedCount, 1)
    assert.equal(board.needsLeaderActionCount, 1)
  })

  it('partitionLeaderBoardIssues handles empty members, non-open external issues, and buildTeamWorkloadJql includeWasIn=false', () => {
    const sprintMeta = 'com.atlassian.greenhopper.service.sprint.Sprint@1[id=88,name=Sprint 88,state=ACTIVE,startDate=2026-12-08T08:00:00.000+0700,endDate=2026-12-19T18:00:00.000+0700]'
    const nowMs = Date.parse('2026-12-14T10:00:00.000+0700')
    const cfg = {
      ...defaultLeaderModeConfig(),
      mode: 'on' as const,
      projectKey: 'ERP',
      members: [{ username: 'minh.dev', displayName: 'Minh Dev', role: 'BE', dailyTargetHours: 9 }],
    }

    const toCard = (raw: RawLeaderIssue) =>
      mapRawLeaderIssue({
        raw,
        jiraBaseUrl: 'https://jira.example.com',
        sprintFieldId: 'customfield_10101',
        activeSprintStartMs: Date.parse('2026-12-08T08:00:00.000+0700'),
        thresholds: cfg.thresholds,
        nowMs,
        todayIso: '2026-12-14',
      })!

    const mapped = [
      toCard(rawIssue('ERP-1', { assignee: 'minh.dev', sprintRaw: sprintMeta })),
      toCard(rawIssue('ERP-2', { assignee: 'hoa.qa', statusName: 'Chờ kiểm', sprintRaw: sprintMeta })),
      toCard(rawIssue('ERP-3', { assignee: 'outsider.dev', statusName: 'In Progress' })),
      toCard(rawIssue('ERP-4', { assignee: null, statusName: 'To Do', sprintRaw: sprintMeta })),
    ]

    const partitioned = partitionLeaderBoardIssues({
      mappedIssues: mapped,
      configuredMembers: cfg.members,
      nowMs,
    })
    assert.deepEqual(partitioned.tasks.map((t) => t.key), ['ERP-1'])
    assert.deepEqual(partitioned.handedOffToQaIssues.map((q) => q.key), ['ERP-2'])
    assert.equal(partitioned.outsideSprintCount, 0)

    const emptyCfgPartition = partitionLeaderBoardIssues({
      mappedIssues: mapped,
      configuredMembers: [],
      nowMs,
    })
    assert.deepEqual(emptyCfgPartition.tasks.map((t) => t.key), ['ERP-1', 'ERP-2', 'ERP-3', 'ERP-4'])
    assert.equal(emptyCfgPartition.handedOffToQaIssues.length, 0)
    assert.equal(emptyCfgPartition.outsideSprintCount, 1)

    const fallbackJql = buildTeamWorkloadJql('ERP', ['minh.dev'], { includeWasIn: false })
    assert.equal(fallbackJql.includes('WAS IN'), false)
    assert.ok(fallbackJql.includes('assignee in ("minh.dev")'))
  })

  it('buildSprintHealth safely computes 0% scope creep when there are no open sprint tasks or missing startDate', () => {
    const emptyHealth = buildSprintHealth(null, [])
    assert.equal(emptyHealth.totalTasks, 0)
    assert.equal(emptyHealth.scopeCreepCount, 0)
    assert.equal(emptyHealth.scopeCreepPercent, 0)
    assert.equal(emptyHealth.sprintName, null)

    const nowMs = Date.parse('2026-12-14T10:00:00.000+0700')
    const cfg = defaultLeaderModeConfig()
    const card = mapRawLeaderIssue({
      raw: rawIssue('ERP-99', {
        assignee: 'minh.dev',
        created: '2026-12-10T09:00:00.000+0700',
        sprintRaw: 'com.atlassian.greenhopper.service.sprint.Sprint@1[id=88,name=Sprint 88,state=ACTIVE]',
      }),
      jiraBaseUrl: 'https://jira.example.com',
      sprintFieldId: 'customfield_10101',
      activeSprintStartMs: null,
      thresholds: cfg.thresholds,
      nowMs,
      todayIso: '2026-12-14',
    })!
    const noStartHealth = buildSprintHealth(
      { id: 88, name: 'Sprint 88', state: 'ACTIVE', startDate: null, endDate: null, goal: null },
      [{ ...card, isScopeCreep: true }],
    )
    assert.equal(noStartHealth.scopeCreepCount, 0)
    assert.equal(noStartHealth.scopeCreepPercent, 0)
    assert.equal(Number.isNaN(noStartHealth.scopeCreepPercent), false)
  })

  it('recognizes carry-over issues across CLOSED and ACTIVE sprints via inOpenSprint', () => {
    const nowMs = Date.parse('2026-12-14T10:00:00.000+0700')
    const cfg = defaultLeaderModeConfig()
    const carryOverRaw: RawLeaderIssue = {
      key: 'ERP-777',
      fields: {
        summary: 'Carry-over issue across 2 sprints',
        status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        issuetype: { name: 'Task' },
        assignee: { name: 'minh.dev', displayName: 'Minh Dev' },
        created: '2026-12-01T08:00:00.000+0700',
        updated: '2026-12-14T08:00:00.000+0700',
        customfield_10101: [
          'com.atlassian.greenhopper.service.sprint.Sprint@1[id=87,name=Sprint 87,state=CLOSED,startDate=2026-11-24T08:00:00.000+0700,endDate=2026-12-07T18:00:00.000+0700]',
          'com.atlassian.greenhopper.service.sprint.Sprint@2[id=88,name=Sprint 88,state=ACTIVE,startDate=2026-12-08T08:00:00.000+0700,endDate=2026-12-19T18:00:00.000+0700]',
        ],
      },
    }
    const card = mapRawLeaderIssue({
      raw: carryOverRaw,
      jiraBaseUrl: 'https://jira.example.com',
      sprintFieldId: 'customfield_10101',
      activeSprintStartMs: Date.parse('2026-12-08T08:00:00.000+0700'),
      thresholds: cfg.thresholds,
      nowMs,
      todayIso: '2026-12-14',
    })!
    assert.equal(card.inOpenSprint, true)
    assert.equal(card.inActiveSprint, true)
    assert.equal(card.sprintName, 'Sprint 88')
    assert.equal(card.isScopeCreep, false)
  })
})
