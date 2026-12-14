import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defaultLeaderModeConfig, type LeaderModeConfig } from '../config'
import { dateInTimezoneOffset } from '../utils/jira-time'
import {
  buildTeamLogworkComplianceJql,
  resolveComplianceDateRange,
  runWithConcurrency,
  type RawComplianceIssue,
  type RawJiraWorklogEntry,
} from '../utils/leader-logwork-compliance'
import { getLeaderLogworkCompliance } from './leader-board.service'

describe('leader-logwork-compliance (DO-014)', () => {
  it('builds single batched JQL 3 and guards against empty members (no worklogAuthor in ())', () => {
    const jql = buildTeamLogworkComplianceJql('erp', '2026-12-14', '2026-12-18', [
      'minh.dev',
      'thao.dev',
      'MINH.DEV',
    ])
    assert.equal(
      jql,
      'project = "ERP" AND worklogDate >= "2026-12-14" AND worklogDate <= "2026-12-18" AND worklogAuthor in ("minh.dev", "thao.dev")',
    )

    assert.equal(buildTeamLogworkComplianceJql('ERP', '2026-12-14', '2026-12-18', []), null)
    assert.equal(buildTeamLogworkComplianceJql('ERP', '2026-12-14', '2026-12-18', ['   ', '']), null)
  })

  it('defaults to current Mon-Fri workweek in +0700 and validates invalid/oversized ranges', () => {
    // 2026-12-16 is Wednesday in +0700
    const defaultRange = resolveComplianceDateRange({
      nowMs: Date.parse('2026-12-16T09:00:00.000+0700'),
    })
    assert.deepEqual(defaultRange, {
      from: '2026-12-14',
      to: '2026-12-18',
      today: '2026-12-16',
    })

    // Sunday 2026-12-20 -> previous Monday 2026-12-14 to Friday 2026-12-18
    const sundayRange = resolveComplianceDateRange({
      nowMs: Date.parse('2026-12-20T18:00:00.000+0700'),
    })
    assert.deepEqual(sundayRange, {
      from: '2026-12-14',
      to: '2026-12-18',
      today: '2026-12-20',
    })

    assert.throws(() => resolveComplianceDateRange({ from: '2026-12-20', to: '2026-12-14' }), /không được lớn hơn/i)
    assert.throws(() => resolveComplianceDateRange({ from: 'bad-date', to: '2026-12-14' }), /không hợp lệ/i)
    assert.throws(() => resolveComplianceDateRange({ from: '2026-11-01', to: '2026-12-15' }), /tối đa/i)
  })

  it('normalizes Jira DC +0700 and UTC Z timestamps strictly to +0700 calendar dates', () => {
    assert.equal(dateInTimezoneOffset('2026-12-14T00:15:00.000+0700'), '2026-12-14')
    assert.equal(dateInTimezoneOffset('2026-12-14T23:50:00.000+0700'), '2026-12-14')
    // 16:45Z = 23:45+0700 -> still 2026-12-14
    assert.equal(dateInTimezoneOffset('2026-12-14T16:45:00.000Z'), '2026-12-14')
    // 17:15Z = 00:15+0700 next day -> 2026-12-15
    assert.equal(dateInTimezoneOffset('2026-12-14T17:15:00.000Z'), '2026-12-15')
  })

  it('skips Jira API completely and returns warning when members config is empty', async () => {
    let searchCalls = 0
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      projectKey: 'ERP',
      members: [],
    }

    const res = await getLeaderLogworkCompliance(
      { from: '2026-12-14', to: '2026-12-18', refresh: true },
      {
        now: () => Date.parse('2026-12-16T10:00:00.000+0700'),
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        getJiraBaseUrl: () => 'https://jira.example.com',
        searchIssues: async () => {
          searchCalls += 1
          return []
        },
      },
    )

    assert.equal(searchCalls, 0)
    assert.deepEqual(res.members, [])
    assert.deepEqual(res.overEstimateIssues, [])
    assert.equal(res.days.length, 5)
    assert.ok(res.warnings.some((w) => w.includes('members')))
  })

  it('enforces max concurrency limit when fetching paginated worklogs and avoids N+1 search', async () => {
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      projectKey: 'ERP',
      members: [
        { username: 'minh.dev', displayName: 'Minh Dev', role: 'BE', dailyTargetHours: 9 },
        { username: 'thao.dev', displayName: 'Thao Dev', role: 'FE', dailyTargetHours: 8 },
      ],
    }

    const searchQueries: string[] = []
    // 8 issues where total > maxResults to verify concurrency cap = 3
    const issues: RawComplianceIssue[] = Array.from({ length: 8 }, (_, idx) => ({
      key: `ERP-${200 + idx}`,
      fields: {
        summary: `Paginated issue ${idx}`,
        status: { name: 'In Progress' },
        issuetype: { name: 'Task' },
        assignee: { name: 'minh.dev', displayName: 'Minh Dev' },
        timeoriginalestimate: 4 * 3600,
        timespent: idx === 0 ? 7 * 3600 : 3 * 3600,
        worklog: {
          startAt: 0,
          maxResults: 20,
          total: 25,
          worklogs: [],
        },
      },
    }))

    let activeFetches = 0
    let maxObservedConcurrency = 0
    const fetchedKeys: string[] = []

    const res = await getLeaderLogworkCompliance(
      { from: '2026-12-14', to: '2026-12-18', refresh: true },
      {
        now: () => Date.parse('2026-12-16T11:00:00.000+0700'),
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        getJiraBaseUrl: () => 'https://jira.example.com',
        worklogConcurrency: 3,
        searchIssues: async (jql) => {
          searchQueries.push(jql)
          return issues
        },
        fetchIssueWorklogs: async (key): Promise<RawJiraWorklogEntry[]> => {
          activeFetches += 1
          maxObservedConcurrency = Math.max(maxObservedConcurrency, activeFetches)
          fetchedKeys.push(key)
          await new Promise((r) => setTimeout(r, 15))
          activeFetches -= 1
          return [
            {
              id: `wl-${key}-1`,
              started: '2026-12-14T00:30:00.000+0700', // still 2026-12-14 in +0700!
              timeSpentSeconds: 4500, // 1.25h * 8 issues = 10h on Mon
              author: { name: 'minh.dev', displayName: 'Minh Dev' },
            },
          ]
        },
      },
    )

    assert.equal(searchQueries.length, 1)
    assert.equal(fetchedKeys.length, 8)
    assert.ok(maxObservedConcurrency <= 3, `Expected concurrency <= 3, got ${maxObservedConcurrency}`)
    assert.ok(maxObservedConcurrency >= 2, `Expected parallel worklog fetches, got ${maxObservedConcurrency}`)

    const minh = res.members.find((m) => m.username === 'minh.dev')!
    assert.equal(minh.cells[0]!.date, '2026-12-14')
    assert.equal(minh.cells[0]!.loggedSeconds, 8 * 4500) // 10h >= 9h -> complete
    assert.equal(minh.cells[0]!.status, 'complete')
    assert.equal(minh.cells[1]!.status, 'missing') // Tue 12-15
    assert.equal(minh.cells[2]!.status, 'missing') // Wed 12-16 (today)
    assert.equal(minh.cells[3]!.status, 'future') // Thu 12-17
    assert.equal(minh.cells[4]!.status, 'future') // Fri 12-18

    assert.equal(res.overEstimateIssues.length, 1)
    assert.equal(res.overEstimateIssues[0]!.issueKey, 'ERP-200')
    assert.equal(res.overEstimateIssues[0]!.overrunSeconds, 3 * 3600)
    assert.equal(res.overEstimateIssues[0]!.overrunPercent, 75)
  })

  it('computes complete/partial/missing/weekend/future cells, streaks, and sorted over-estimate issues', async () => {
    const cfg: LeaderModeConfig = {
      ...defaultLeaderModeConfig(),
      projectKey: 'ERP',
      members: [
        { username: 'thao.dev', displayName: 'Thao Dev', role: 'FE', dailyTargetHours: 9 },
        { username: 'hung.dev', displayName: 'Hung Dev', role: 'BE', dailyTargetHours: 8 },
      ],
    }

    const issues: RawComplianceIssue[] = [
      {
        key: 'ERP-301',
        fields: {
          summary: 'Large overrun task',
          status: { name: 'In Progress' },
          issuetype: { name: 'Story' },
          assignee: { name: 'hung.dev', displayName: 'Hung Dev' },
          timeoriginalestimate: 8 * 3600,
          timespent: 14 * 3600,
          worklog: {
            total: 5,
            maxResults: 20,
            worklogs: [
              // thao.dev: Mon 9h, Tue 9h, Wed 9h (3-day streak)
              { id: '1', started: '2026-12-14T08:00:00.000+0700', timeSpentSeconds: 9 * 3600, author: { name: 'thao.dev' } },
              { id: '2', started: '2026-12-15T08:00:00.000+0700', timeSpentSeconds: 9 * 3600, author: { name: 'thao.dev' } },
              { id: '3', started: '2026-12-16T16:30:00.000Z', timeSpentSeconds: 9 * 3600, author: { key: 'thao.dev' } }, // 23:30 +0700 on 12-16
              // hung.dev (target 8h): Mon 4.5h (partial), Tue 8h (complete), Wed 0h (missing)
              { id: '4', started: '2026-12-14T09:00:00.000+0700', timeSpentSeconds: 4.5 * 3600, author: { name: 'hung.dev' } },
              { id: '5', started: '2026-12-15T09:00:00.000+0700', timeSpentSeconds: 8 * 3600, author: { name: 'hung.dev' } },
            ],
          },
        },
      },
      {
        key: 'ERP-302',
        fields: {
          summary: 'Smaller overrun task',
          status: { name: 'Chờ kiểm' },
          issuetype: { name: 'Bug' },
          assignee: { name: 'thao.dev', displayName: 'Thao Dev' },
          timeoriginalestimate: 4 * 3600,
          timespent: 5 * 3600,
          worklog: { total: 0, maxResults: 20, worklogs: [] },
        },
      },
      {
        key: 'ERP-303',
        fields: {
          summary: 'Zero original estimate should NOT appear as over-estimate',
          status: { name: 'In Progress' },
          issuetype: { name: 'Task' },
          assignee: { name: 'thao.dev', displayName: 'Thao Dev' },
          timeoriginalestimate: 0,
          timespent: 5 * 3600,
          worklog: { total: 0, maxResults: 20, worklogs: [] },
        },
      },
    ]

    // Range includes Saturday 2026-12-19 and Sunday 2026-12-20; today is Wed 2026-12-16
    const res = await getLeaderLogworkCompliance(
      { from: '2026-12-14', to: '2026-12-20', refresh: true },
      {
        now: () => Date.parse('2026-12-16T15:00:00.000+0700'),
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        getJiraBaseUrl: () => 'https://jira.example.com',
        searchIssues: async () => issues,
      },
    )

    const thao = res.members.find((m) => m.username === 'thao.dev')!
    assert.equal(thao.completeDaysCount, 3)
    assert.equal(thao.streakDays, 3)
    assert.equal(thao.complianceRate, 100)
    assert.equal(thao.cells[5]!.status, 'weekend') // Sat
    assert.equal(thao.cells[6]!.status, 'weekend') // Sun

    const hung = res.members.find((m) => m.username === 'hung.dev')!
    assert.equal(hung.dailyTargetHours, 8)
    assert.equal(hung.cells[0]!.status, 'partial')
    assert.equal(hung.cells[1]!.status, 'complete')
    assert.equal(hung.cells[2]!.status, 'missing')
    assert.equal(hung.streakDays, 0)
    assert.equal(hung.partialDaysCount, 1)
    assert.equal(hung.missingDaysCount, 1)

    assert.equal(res.summary.fullyCompliantMembersCount, 1)
    assert.equal(res.summary.bestStreakDays, 3)
    assert.equal(res.summary.todayCompleteMembersCount, 1)
    assert.equal(res.summary.todayLoggedMembersCount, 1)

    assert.deepEqual(
      res.overEstimateIssues.map((i) => i.issueKey),
      ['ERP-301', 'ERP-302'],
    )
    assert.equal(res.overEstimateIssues[0]!.overrunPercent, 75)
    assert.equal(res.overEstimateIssues[1]!.overrunPercent, 25)
  })

  it('runWithConcurrency caps concurrency at 4 even if caller asks for more', async () => {
    let active = 0
    let peak = 0
    const outputs = await runWithConcurrency([1, 2, 3, 4, 5, 6, 7], 10, async (n) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 10))
      active -= 1
      return n * 2
    })
    assert.deepEqual(outputs, [2, 4, 6, 8, 10, 12, 14])
    assert.ok(peak <= 4)
  })
})
