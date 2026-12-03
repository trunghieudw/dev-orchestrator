import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { formatJiraDcTimestamp, parseJiraStarted } from '../utils/jira-time'
import {
  DEFAULT_TARGET_SECONDS,
  DEFAULT_WORK_BLOCKS,
  assertWithinTarget,
  buildDraftPlan,
  decideAutoAction,
  evaluateSchedulerGate,
  rebalanceDraftSeconds,
  toJiraWorklogBody,
  type AllocateInput,
} from './daily-allocate'

const DATE = '2026-12-02'

function at(hour: number, minute = 0): string {
  return formatJiraDcTimestamp(new Date(2026, 11, 2, hour, minute, 0, 0))
}

function base(overrides: Partial<AllocateInput> = {}): AllocateInput {
  return {
    dateStr: DATE,
    targetSeconds: DEFAULT_TARGET_SECONDS,
    existing: [],
    fixedTasks: [],
    timers: [],
    gitTasks: [],
    inProgress: [],
    metaByKey: {},
    fallbackTaskKey: '',
    respectRemainingEstimate: true,
    workBlocks: DEFAULT_WORK_BLOCKS,
    adjustEstimate: 'auto',
    ...overrides,
  }
}

function sumDrafts(plan: { draftEntries: Array<{ timeSpentSeconds: number }> }): number {
  return plan.draftEntries.reduce((total, row) => total + row.timeSpentSeconds, 0)
}

function sumKey(plan: { draftEntries: Array<{ issueKey: string; timeSpentSeconds: number }> }, key: string): number {
  return plan.draftEntries.filter((row) => row.issueKey === key).reduce((total, row) => total + row.timeSpentSeconds, 0)
}

function rangeOf(started: string, seconds: number): { start: number; end: number } {
  const date = parseJiraStarted(started)
  assert.ok(date)
  return { start: date.getTime(), end: date.getTime() + seconds * 1000 }
}

function overlaps(left: { start: number; end: number }, right: { start: number; end: number }): boolean {
  return left.start < right.end && right.start < left.end
}

describe('daily allocation', () => {
  it('fills 3h30 when 5h30 is already logged and totals exactly 32400', () => {
    const plan = buildDraftPlan(
      base({
        existing: [{ issueKey: 'ERP-100', id: '1', summary: 'Đã log', started: at(8), timeSpentSeconds: 5.5 * 3600, comment: 'sáng' }],
        inProgress: [{ issueKey: 'ERP-200', summary: 'Làm daily logwork', remainingEstimateSeconds: 8 * 3600 }],
        metaByKey: {
          'ERP-200': { issueKey: 'ERP-200', summary: 'Làm daily logwork', remainingEstimateSeconds: 8 * 3600 },
        },
      }),
    )
    const drafted = sumDrafts(plan)
    assert.equal(plan.alreadyLoggedSeconds, 19800)
    assert.equal(plan.missingSeconds, 3.5 * 3600)
    assert.equal(drafted, 12600)
    assert.equal(plan.alreadyLoggedSeconds + drafted, 32400)
    assert.equal(plan.draftEntries[0]?.comment, 'Làm daily logwork')
    assert.equal(typeof plan.draftEntries[0]?.timeSpentSeconds, 'number')
    const body = toJiraWorklogBody(plan.draftEntries[0])
    assert.equal(body.timeSpentSeconds, plan.draftEntries[0].timeSpentSeconds)
    assert.equal(Object.hasOwn(body, 'timeSpent'), false)
    assert.notEqual(body.timeSpentSeconds, undefined)
  })

  it('dumps rounding remainder so already logged plus drafts stay on the 9h target', () => {
    const plan = buildDraftPlan(
      base({
        existing: [{ issueKey: 'ERP-0', summary: 'sáng', started: at(8), timeSpentSeconds: 19800 }],
        timers: [
          { issueKey: 'ERP-A', seconds: 300, summary: 'A' },
          { issueKey: 'ERP-B', seconds: 12300, summary: 'B' },
        ],
        metaByKey: {
          'ERP-A': { issueKey: 'ERP-A', summary: 'Việc A', remainingEstimateSeconds: 8 * 3600 },
          'ERP-B': { issueKey: 'ERP-B', summary: 'Việc B', remainingEstimateSeconds: 8 * 3600 },
        },
      }),
    )
    assert.equal(plan.missingSeconds, 12600)
    assert.equal(sumDrafts(plan), 12600)
    assert.equal(plan.alreadyLoggedSeconds + sumDrafts(plan), 32400)
    assert.equal(plan.draftEntries.some((row) => row.timeSpentSeconds % 900 !== 0) || sumDrafts(plan) === 12600, true)
  })

  it('starts the next log after lunch and does not overlap existing worklogs', () => {
    const existing = [
      { issueKey: 'ERP-1', summary: 'sáng', started: at(8), timeSpentSeconds: 4 * 3600 },
      { issueKey: 'ERP-2', summary: 'chiều', started: at(14), timeSpentSeconds: 3600 },
    ]
    const plan = buildDraftPlan(
      base({
        existing,
        inProgress: [{ issueKey: 'ERP-200', summary: 'Việc đang làm', remainingEstimateSeconds: 8 * 3600 }],
        metaByKey: {
          'ERP-200': { issueKey: 'ERP-200', summary: 'Việc đang làm', remainingEstimateSeconds: 8 * 3600 },
        },
      }),
    )
    assert.equal(plan.alreadyLoggedSeconds, 5 * 3600)
    assert.equal(plan.missingSeconds, 4 * 3600)
    assert.equal(sumDrafts(plan), 4 * 3600)
    assert.equal(plan.alreadyLoggedSeconds + sumDrafts(plan), 32400)
    const starts = plan.draftEntries.map((row) => row.started)
    assert.ok(starts.some((value) => value.startsWith(`${DATE}T13:00:00`)))
    assert.ok(starts.some((value) => value.startsWith(`${DATE}T15:00:00`)))
    assert.equal(starts.some((value) => value.includes('T12:')), false)
    for (const row of plan.draftEntries) {
      assert.match(row.started, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{4}$/)
      assert.equal(row.started.includes('Z'), false)
    }
    const lunch = { start: new Date(2026, 11, 2, 12, 0, 0, 0).getTime(), end: new Date(2026, 11, 2, 13, 0, 0, 0).getTime() }
    const occupied = existing.map((entry) => rangeOf(entry.started, entry.timeSpentSeconds))
    const drafts = plan.draftEntries.map((row) => rangeOf(row.started, row.timeSpentSeconds))
    for (const draft of drafts) {
      assert.equal(overlaps(draft, lunch), false)
      for (const slot of occupied) assert.equal(overlaps(draft, slot), false)
    }
    for (let index = 0; index < drafts.length; index += 1) {
      for (let other = index + 1; other < drafts.length; other += 1) {
        assert.equal(overlaps(drafts[index], drafts[other]), false)
      }
    }
  })

  it('spills time that would exceed remaining estimate onto the next task and fallbackTaskKey', () => {
    const plan = buildDraftPlan(
      base({
        inProgress: [
          { issueKey: 'ERP-1', summary: 'Một', remainingEstimateSeconds: 3600 },
          { issueKey: 'ERP-2', summary: 'Hai', remainingEstimateSeconds: 7200 },
        ],
        fallbackTaskKey: 'ERP-FB',
        metaByKey: {
          'ERP-1': { issueKey: 'ERP-1', summary: 'Một', remainingEstimateSeconds: 3600 },
          'ERP-2': { issueKey: 'ERP-2', summary: 'Hai', remainingEstimateSeconds: 7200 },
          'ERP-FB': { issueKey: 'ERP-FB', summary: 'Việc bù', remainingEstimateSeconds: 60 },
        },
      }),
    )
    assert.equal(plan.missingSeconds, 32400)
    assert.equal(plan.hasActivityToday, false)
    assert.equal(sumKey(plan, 'ERP-1'), 3600)
    assert.equal(sumKey(plan, 'ERP-2'), 7200)
    assert.equal(sumKey(plan, 'ERP-FB'), 21600)
    assert.equal(sumDrafts(plan), 32400)
    assert.equal(plan.draftEntries.find((row) => row.issueKey === 'ERP-1')?.source, 'in_progress')
    assert.equal(plan.draftEntries.find((row) => row.issueKey === 'ERP-2')?.source, 'in_progress')
    assert.ok(plan.draftEntries.some((row) => row.issueKey === 'ERP-FB' && row.source === 'fallback' && row.comment === 'Việc bù'))
    for (const row of plan.draftEntries) {
      if (row.source === 'fallback' || row.remainingEstimateSeconds == null) continue
      assert.ok(sumKey(plan, row.issueKey) <= row.remainingEstimateSeconds)
    }
  })

  it('skips a fixed daily task that was already logged that day', () => {
    const plan = buildDraftPlan(
      base({
        existing: [{ issueKey: 'ERP-1', summary: 'Cố định', started: at(8), timeSpentSeconds: 3600 }],
        fixedTasks: [
          { issueKey: 'ERP-1', minutes: 60, comment: 'đã có' },
          { issueKey: 'ERP-2', minutes: 60, comment: 'họp ngày' },
        ],
        fallbackTaskKey: 'ERP-FB',
        metaByKey: {
          'ERP-2': { issueKey: 'ERP-2', summary: 'Họp', remainingEstimateSeconds: 8 * 3600 },
          'ERP-FB': { issueKey: 'ERP-FB', summary: 'Bù', remainingEstimateSeconds: null },
        },
      }),
    )
    assert.equal(plan.draftEntries.some((row) => row.issueKey === 'ERP-1'), false)
    assert.equal(sumKey(plan, 'ERP-2'), 3600)
    assert.equal(plan.draftEntries.find((row) => row.issueKey === 'ERP-2')?.comment, 'họp ngày')
    assert.equal(plan.alreadyLoggedSeconds + sumDrafts(plan), 32400)
  })

  it('splits git time by weight and keeps the commit comment with the key prefix removed', () => {
    const plan = buildDraftPlan(
      base({
        existing: [{ issueKey: 'ERP-0', summary: 'sáng', started: at(8), timeSpentSeconds: 7 * 3600 }],
        gitTasks: [
          { issueKey: 'ERP-1', commitCount: 1, changedLines: 10, suggestedComment: 'thêm màn daily' },
          { issueKey: 'ERP-2', commitCount: 1, changedLines: 10, suggestedComment: 'sửa làm tròn' },
        ],
        metaByKey: {
          'ERP-1': { issueKey: 'ERP-1', summary: 'Một', remainingEstimateSeconds: 8 * 3600 },
          'ERP-2': { issueKey: 'ERP-2', summary: 'Hai', remainingEstimateSeconds: 8 * 3600 },
        },
      }),
    )
    assert.equal(sumKey(plan, 'ERP-1'), 3600)
    assert.equal(sumKey(plan, 'ERP-2'), 3600)
    assert.equal(plan.alreadyLoggedSeconds + sumDrafts(plan), 32400)
    assert.equal(plan.draftEntries.find((row) => row.issueKey === 'ERP-1')?.comment, 'thêm màn daily')
    assert.equal(plan.draftEntries.find((row) => row.issueKey === 'ERP-2')?.comment, 'sửa làm tròn')
    assert.equal(plan.hasActivityToday, true)
  })

  it('rebalance keeps enabled drafts plus logged time on the target', () => {
    const next = rebalanceDraftSeconds({
      targetSeconds: 32400,
      alreadyLoggedSeconds: 19800,
      rows: [
        { seconds: 300, enabled: true },
        { seconds: 12300, enabled: true },
        { seconds: 1800, enabled: false },
      ],
    })
    assert.equal(next[0] + next[1], 12600)
    assert.equal(next[2], 1800)
    assert.equal(19800 + next[0] + next[1], 32400)
  })
})

describe('daily auto submit guards', () => {
  it('blocks auto_submit without activity, off work days, and when the day is already at 9h', () => {
    const wednesday = new Date(2026, 11, 2, 18, 0, 0, 0)
    assert.equal(wednesday.getDay(), 3)
    const open = evaluateSchedulerGate({
      autoEnabled: true,
      workDays: [1, 2, 3, 4, 5],
      skipDates: [],
      now: wednesday,
      triggerTime: '17:45',
      lastRunDate: null,
    })
    assert.equal(open.open, true)

    const sunday = evaluateSchedulerGate({
      autoEnabled: true,
      workDays: [1, 2, 3, 4, 5],
      skipDates: [],
      now: new Date(2026, 11, 6, 18, 0, 0, 0),
      triggerTime: '17:45',
      lastRunDate: null,
    })
    assert.equal(new Date(2026, 11, 6).getDay(), 0)
    assert.equal(sunday.open, false)
    assert.equal(sunday.reason, 'not_workday')

    const skipped = evaluateSchedulerGate({
      autoEnabled: true,
      workDays: [1, 2, 3, 4, 5],
      skipDates: [DATE],
      now: wednesday,
      triggerTime: '17:45',
      lastRunDate: null,
    })
    assert.equal(skipped.open, false)
    assert.equal(skipped.reason, 'skip_date')

    const early = evaluateSchedulerGate({
      autoEnabled: true,
      workDays: [1, 2, 3, 4, 5],
      skipDates: [],
      now: new Date(2026, 11, 2, 17, 44, 0, 0),
      triggerTime: '17:45',
      lastRunDate: null,
    })
    assert.equal(early.open, false)

    const quiet = decideAutoAction({
      autoMode: 'auto_submit',
      requireActivityForAutoSubmit: true,
      missingSeconds: 3600,
      hasActivityToday: false,
    })
    assert.equal(quiet.action, 'pending_no_activity')
    assert.equal(quiet.submit, false)

    const remind = decideAutoAction({
      autoMode: 'remind_only',
      requireActivityForAutoSubmit: true,
      missingSeconds: 3600,
      hasActivityToday: false,
    })
    assert.equal(remind.action, 'reminder_ready')
    assert.equal(remind.submit, false)

    const full = decideAutoAction({
      autoMode: 'auto_submit',
      requireActivityForAutoSubmit: true,
      missingSeconds: 0,
      hasActivityToday: false,
    })
    assert.equal(full.action, 'skipped_already_full')
    assert.equal(full.submit, false)

    const duplicate = assertWithinTarget({
      alreadyLoggedSeconds: 32400,
      entrySeconds: [900],
      targetSeconds: 32400,
      allowOverTarget: false,
    })
    assert.equal(duplicate.ok, false)

    const overtime = assertWithinTarget({
      alreadyLoggedSeconds: 32400,
      entrySeconds: [900],
      targetSeconds: 32400,
      allowOverTarget: true,
    })
    assert.equal(overtime.ok, true)

    const exact = assertWithinTarget({
      alreadyLoggedSeconds: 19800,
      entrySeconds: [12600],
      targetSeconds: 32400,
      allowOverTarget: false,
    })
    assert.equal(exact.ok, true)
  })
})
