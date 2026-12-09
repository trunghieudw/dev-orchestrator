import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defaultJiraSyncConfig, type JiraSyncConfig } from './jira-sync-config.service'
import {
  computeBackoffMs,
  effectiveIntervalSec,
  JiraSyncHttpError,
  JiraSyncService,
  parseRetryAfterSec,
  relativeJqlSince,
  type JiraSyncDeps,
  type JiraSyncEventsPayload,
  type RawSyncIssue,
} from './jira-sync.service'

const ME = { name: 'dev.me', displayName: 'Dev Me' }
const OTHER = { name: 'qa.other', displayName: 'QA Other' }
const SECRET_PAT = 'synthetic-sync-pat-778899'

type IssueInput = {
  key: string
  status?: string
  assignee?: { name: string; displayName: string } | null
  summary?: string
  updated?: string
  comments?: number
  commentAuthors?: Array<{ name: string; displayName: string }>
}

function issue(input: IssueInput): RawSyncIssue {
  const comments = input.commentAuthors?.map((author) => ({ author, created: '2026-01-01T10:00:00.000+0700' }))
  return {
    key: input.key,
    fields: {
      summary: input.summary ?? `Summary ${input.key}`,
      status: { name: input.status ?? 'To Do' },
      assignee: input.assignee === undefined ? OTHER : input.assignee,
      priority: { name: 'Medium' },
      updated: input.updated ?? '2026-01-01T09:00:00.000+0700',
      comment: { total: input.comments ?? comments?.length ?? 0, comments: comments ?? [] },
    },
  }
}

function harness(options: { config?: Partial<JiraSyncConfig>; demo?: boolean; pat?: boolean } = {}) {
  let now = 1_700_000_000_000
  let config: JiraSyncConfig = { ...defaultJiraSyncConfig(), ...options.config }
  const timers: Array<{ id: number; fn: () => void; ms: number; cleared: boolean }> = []
  const published: Array<{ event: string; data: unknown }> = []
  const recorded: Array<{ events: JiraSyncEventsPayload['events']; at: string }> = []
  const logs: string[] = []
  const searches: string[] = []
  let nextId = 1
  let searchImpl: (jql: string) => Promise<RawSyncIssue[]> = async () => []
  let myselfCalls = 0
  const state = { demo: options.demo ?? false, pat: options.pat ?? true }

  const deps: JiraSyncDeps = {
    now: () => now,
    isDemoMode: () => state.demo,
    getJiraAuth: () => (state.pat ? { baseUrl: 'http://192.0.2.10:8080', pat: SECRET_PAT, allowSelfSignedSsl: false } : null),
    readConfig: async () => config,
    fetchMyself: async () => {
      myselfCalls += 1
      return { ids: [ME.name] }
    },
    searchIssues: async (_auth, jql) => {
      searches.push(jql)
      return { issues: await searchImpl(jql), truncated: false }
    },
    recordNotifications: async (events, at) => {
      recorded.push({ events: JSON.parse(JSON.stringify(events)), at })
    },
    publish: (event, data) => published.push({ event, data: JSON.parse(JSON.stringify(data)) }),
    log: (_level, message) => logs.push(message),
    setTimer: (fn, ms) => {
      const timer = { id: nextId++, fn, ms, cleared: false }
      timers.push(timer)
      return timer.id
    },
    clearTimer: (handle) => {
      const timer = timers.find((item) => item.id === handle)
      if (timer) timer.cleared = true
    },
  }
  const service = new JiraSyncService(deps)
  return {
    service,
    published,
    recorded,
    logs,
    searches,
    state,
    get myselfCalls() {
      return myselfCalls
    },
    advance(ms: number) {
      now += ms
    },
    setConfig(patch: Partial<JiraSyncConfig>) {
      config = { ...config, ...patch }
    },
    onSearch(fn: (jql: string) => Promise<RawSyncIssue[]> | RawSyncIssue[]) {
      searchImpl = async (jql) => fn(jql)
    },
    pendingTimers() {
      return timers.filter((timer) => !timer.cleared)
    },
    lastScheduledMs() {
      const pending = timers.filter((timer) => !timer.cleared)
      return pending[pending.length - 1]?.ms ?? null
    },
    syncEvents(): JiraSyncEventsPayload[] {
      return published.filter((item) => item.event === 'jira:sync-events').map((item) => item.data as JiraSyncEventsPayload)
    },
  }
}

/** Baseline + một chu kỳ delta, trả về payload `jira:sync-events` của chu kỳ delta (nếu có). */
async function baselineThenDelta(h: ReturnType<typeof harness>, baseline: RawSyncIssue[], delta: RawSyncIssue[]) {
  h.onSearch(() => baseline)
  h.service.start()
  await h.service.runCycle()
  h.onSearch((jql) => (jql.startsWith('key in (') ? [] : delta))
  h.advance(60_000)
  await h.service.runCycle()
  return h.syncEvents()
}

describe('JiraSyncService — baseline & diff', () => {
  it('initial baseline only loads snapshots and publishes no sync events', async () => {
    const h = harness()
    h.onSearch(() => [issue({ key: 'ACME-1', assignee: ME }), issue({ key: 'ACME-2' })])
    h.service.start()
    await h.service.runCycle()

    assert.equal(h.syncEvents().length, 0)
    const status = h.service.getStatus()
    assert.equal(status.baselineReady, true)
    assert.equal(status.trackedIssues, 2)
    assert.equal(status.state, 'idle')
    assert.match(h.searches[0]!, /^\(assignee = currentUser\(\) OR watcher = currentUser\(\)\)/)
    h.service.stop()
  })

  it('detects status_changed, assigned_to_me, comment_added and issue_updated', async () => {
    const h = harness()
    const baseline = [
      issue({ key: 'ACME-1', status: 'In Progress', assignee: ME }),
      issue({ key: 'ACME-2', assignee: OTHER }),
      issue({ key: 'ACME-3', assignee: ME, comments: 1, commentAuthors: [ME] }),
      issue({ key: 'ACME-4', assignee: ME, summary: 'Old title' }),
    ]
    const delta = [
      issue({ key: 'ACME-1', status: 'In Review', assignee: ME, updated: '2026-01-01T09:05:00.000+0700' }),
      issue({ key: 'ACME-2', assignee: ME, updated: '2026-01-01T09:05:00.000+0700' }),
      issue({ key: 'ACME-3', assignee: ME, commentAuthors: [ME, OTHER], updated: '2026-01-01T09:05:00.000+0700' }),
      issue({ key: 'ACME-4', assignee: ME, summary: 'New title', updated: '2026-01-01T09:05:00.000+0700' }),
    ]
    const [payload] = await baselineThenDelta(h, baseline, delta)
    assert.ok(payload)
    const byKey = Object.fromEntries(payload.events.map((event) => [event.issueKey, event]))
    assert.equal(byKey['ACME-1']?.type, 'status_changed')
    assert.equal(byKey['ACME-1']?.message, 'In Progress -> In Review')
    assert.equal(byKey['ACME-1']?.fromStatus, 'In Progress')
    assert.equal(byKey['ACME-1']?.toStatus, 'In Review')
    assert.equal(byKey['ACME-2']?.type, 'assigned_to_me')
    assert.equal(byKey['ACME-3']?.type, 'comment_added')
    assert.equal(byKey['ACME-3']?.commentCount, 1)
    assert.equal(byKey['ACME-4']?.type, 'issue_updated')
    assert.equal(payload.events.length, 4)
    assert.deepEqual([...payload.issueKeys].sort(), ['ACME-1', 'ACME-2', 'ACME-3', 'ACME-4'])
    // 4 sự kiện cần thông báo > ngưỡng 3 nên được gom, nhưng danh sách events vẫn đầy đủ.
    assert.equal(payload.coalesced, true)
    assert.equal(payload.summary, 'Có 4 cập nhật mới trên Jira')
    assert.ok(payload.events.every((event) => event.notify))
    h.service.stop()
  })

  it('uses a relative delta window covering lastSyncAt minus the 60s clock-skew buffer', async () => {
    const h = harness()
    await baselineThenDelta(h, [issue({ key: 'ACME-1' })], [])
    const deltaJql = h.searches[1]!
    assert.equal(
      deltaJql,
      '(assignee = currentUser() OR watcher = currentUser()) AND updated >= "-2m" ORDER BY updated DESC',
    )
    assert.equal(relativeJqlSince(1000, 1000), '-1m')
    assert.equal(relativeJqlSince(0, 121_000), '-3m')
    h.service.stop()
  })

  it('does not republish when an issue is unchanged across cycles', async () => {
    const h = harness()
    const same = [issue({ key: 'ACME-1' })]
    const events = await baselineThenDelta(h, same, same)
    assert.equal(events.length, 0)
    h.service.stop()
  })

  it('only reports assigned_to_me for an untracked issue when Jira confirms the assignee changed', async () => {
    const h = harness()
    h.onSearch(() => [])
    h.service.start()
    await h.service.runCycle()
    h.onSearch((jql) => {
      if (jql.startsWith('key in (')) {
        assert.match(jql, /^key in \(ACME-7,ACME-8\) AND assignee CHANGED TO currentUser\(\) AFTER "-2m"$/)
        return [issue({ key: 'ACME-7', assignee: ME })]
      }
      return [issue({ key: 'ACME-7', assignee: ME }), issue({ key: 'ACME-8', assignee: ME })]
    })
    h.advance(60_000)
    await h.service.runCycle()
    const [payload] = h.syncEvents()
    const types = Object.fromEntries(payload!.events.map((event) => [event.issueKey, event.type]))
    assert.deepEqual(types, { 'ACME-7': 'assigned_to_me', 'ACME-8': 'issue_updated' })
    h.service.stop()
  })

  it('marks events outside notifyEventTypes as notify=false but still lists their issue keys', async () => {
    const h = harness({ config: { notifyEventTypes: ['status_changed'] } })
    const [payload] = await baselineThenDelta(
      h,
      [issue({ key: 'ACME-1' }), issue({ key: 'ACME-2', summary: 'a' })],
      [issue({ key: 'ACME-1', status: 'Done', updated: 'x' }), issue({ key: 'ACME-2', summary: 'b', updated: 'x' })],
    )
    const notify = Object.fromEntries(payload!.events.map((event) => [event.issueKey, event.notify]))
    assert.deepEqual(notify, { 'ACME-1': true, 'ACME-2': false })
    assert.deepEqual([...payload!.issueKeys].sort(), ['ACME-1', 'ACME-2'])
    h.service.stop()
  })
})

describe('JiraSyncService — self-action suppression', () => {
  it('suppresses own transition, own comment and own assignee change but still lists the issue for refresh', async () => {
    const h = harness()
    h.onSearch(() => [issue({ key: 'ACME-1', status: 'In Progress', assignee: ME }), issue({ key: 'ACME-2', assignee: ME })])
    h.service.start()
    await h.service.runCycle()

    h.advance(5_000)
    h.service.recordLocalMutation('acme-1', { status: null })
    h.service.recordLocalMutation('ACME-1', { commentsAdded: 1 })
    h.service.recordLocalMutation('ACME-2', { assignee: true })

    h.onSearch((jql) =>
      jql.startsWith('key in (')
        ? []
        : [
            // comment.comments rỗng (Jira trả thiếu danh sách): dùng bộ đếm commentsAdded của mutation.
            { ...issue({ key: 'ACME-1', status: 'In Review', assignee: ME, updated: 'x' }), fields: { ...issue({ key: 'ACME-1', status: 'In Review', assignee: ME, updated: 'x' }).fields, comment: { total: 1 } } },
            issue({ key: 'ACME-2', assignee: OTHER, updated: 'x' }),
          ],
    )
    h.advance(60_000)
    await h.service.runCycle()

    const [payload] = h.syncEvents()
    assert.ok(payload)
    assert.deepEqual(payload.events, [])
    assert.deepEqual([...payload.issueKeys].sort(), ['ACME-1', 'ACME-2'])
    h.service.stop()
  })

  it('ignores comments authored by the current user when the full comment list is available', async () => {
    const h = harness()
    const events = await baselineThenDelta(
      h,
      [issue({ key: 'ACME-1', assignee: ME })],
      [issue({ key: 'ACME-1', assignee: ME, commentAuthors: [ME], updated: 'x' })],
    )
    assert.equal(events.length, 1)
    assert.deepEqual(events[0]!.events, [])
    h.service.stop()
  })

  it('still reports a change made by someone else on an issue the user also touched', async () => {
    const h = harness()
    h.onSearch(() => [issue({ key: 'ACME-1', status: 'In Progress', assignee: ME })])
    h.service.start()
    await h.service.runCycle()
    h.service.recordLocalMutation('ACME-1', { status: 'In Review' })
    h.onSearch((jql) => (jql.startsWith('key in (') ? [] : [issue({ key: 'ACME-1', status: 'Reopened', assignee: ME, updated: 'x' })]))
    h.advance(60_000)
    await h.service.runCycle()
    const [payload] = h.syncEvents()
    assert.equal(payload!.events[0]?.type, 'status_changed')
    assert.equal(payload!.events[0]?.toStatus, 'Reopened')
    h.service.stop()
  })
})

describe('JiraSyncService — coalescing', () => {
  it('coalesces more than 3 notifiable events into one summary but keeps every issue key', async () => {
    const h = harness()
    const keys = ['ACME-1', 'ACME-2', 'ACME-3', 'ACME-4']
    const [payload] = await baselineThenDelta(
      h,
      keys.map((key) => issue({ key, status: 'To Do' })),
      keys.map((key) => issue({ key, status: 'In Progress', updated: 'x' })),
    )
    assert.equal(payload!.coalesced, true)
    assert.equal(payload!.summary, 'Có 4 cập nhật mới trên Jira')
    assert.deepEqual([...payload!.issueKeys].sort(), keys)
    assert.equal(payload!.events.length, 4)
    h.service.stop()
  })

  it('does not coalesce exactly 3 events', async () => {
    const h = harness()
    const keys = ['ACME-1', 'ACME-2', 'ACME-3']
    const [payload] = await baselineThenDelta(
      h,
      keys.map((key) => issue({ key })),
      keys.map((key) => issue({ key, status: 'Done', updated: 'x' })),
    )
    assert.equal(payload!.coalesced, false)
    assert.equal(payload!.summary, null)
    h.service.stop()
  })
})

describe('JiraSyncService — backoff, guards & lifecycle', () => {
  it('backs off exponentially on 429 / network errors (max 10 minutes) and recovers after success', async () => {
    const h = harness()
    let failure: Error | null = new JiraSyncHttpError(429, 'Jira giới hạn tần suất (429 Too Many Requests)')
    h.onSearch(() => {
      if (failure) throw failure
      return []
    })
    h.service.start()

    await h.service.runCycle()
    assert.equal(h.service.getStatus().state, 'backoff')
    assert.equal(h.service.getStatus().lastError?.status, 429)
    assert.equal(h.lastScheduledMs(), 120_000)

    failure = new JiraSyncHttpError(null, 'Lỗi mạng khi gọi Jira')
    await h.service.runCycle()
    assert.equal(h.lastScheduledMs(), 240_000)
    failure = new JiraSyncHttpError(503, 'Jira lỗi máy chủ (503)')
    await h.service.runCycle()
    assert.equal(h.lastScheduledMs(), 480_000)
    await h.service.runCycle()
    assert.equal(h.lastScheduledMs(), 600_000)
    await h.service.runCycle()
    assert.equal(h.lastScheduledMs(), 600_000)
    assert.equal(h.service.getStatus().consecutiveFailures, 5)

    failure = null
    await h.service.runCycle()
    const status = h.service.getStatus()
    assert.equal(status.state, 'idle')
    assert.equal(status.consecutiveFailures, 0)
    assert.equal(status.lastError, null)
    assert.equal(h.lastScheduledMs(), 60_000)
    h.service.stop()
  })

  it('honours Retry-After but never waits more than 10 minutes', () => {
    assert.equal(computeBackoffMs(1, 60, 30), 120_000)
    assert.equal(computeBackoffMs(1, 60, 300), 300_000)
    assert.equal(computeBackoffMs(1, 60, 3600), 600_000)
    assert.equal(parseRetryAfterSec('120', 0), 120)
    assert.equal(parseRetryAfterSec(['7'], 0), 7)
    assert.equal(parseRetryAfterSec('Thu, 01 Jan 1970 00:01:00 GMT', 0), 60)
    assert.equal(parseRetryAfterSec(undefined, 0), null)
  })

  it('a rejected trigger during a 429 backoff does not poll', async () => {
    const h = harness()
    h.onSearch(() => {
      throw new JiraSyncHttpError(429, 'rate limited', 90)
    })
    h.service.start()
    await h.service.runCycle()
    const result = h.service.trigger()
    assert.equal(result.accepted, false)
    assert.equal(result.reason, 'rate_limited')
    h.service.stop()
  })

  it('never calls Jira in Demo Mode', async () => {
    const h = harness({ demo: true })
    h.onSearch(() => {
      throw new Error('must not search in demo mode')
    })
    h.service.start()
    await h.service.runCycle()
    assert.equal(h.searches.length, 0)
    assert.equal(h.myselfCalls, 0)
    assert.equal(h.service.getStatus().state, 'demo')
    assert.equal(h.syncEvents().length, 0)
    h.service.stop()
  })

  it('does not poll when disabled or when JIRA_PAT is missing, and rebuilds the baseline once re-enabled', async () => {
    const h = harness({ config: { enabled: false } })
    h.onSearch(() => [issue({ key: 'ACME-1' })])
    h.service.start()
    await h.service.runCycle()
    assert.equal(h.service.getStatus().state, 'disabled')
    assert.equal(h.searches.length, 0)

    h.setConfig({ enabled: true })
    h.state.pat = false
    await h.service.runCycle()
    assert.equal(h.service.getStatus().state, 'missing_pat')
    assert.equal(h.searches.length, 0)

    h.state.pat = true
    await h.service.runCycle()
    assert.equal(h.searches.length, 1)
    assert.equal(h.service.getStatus().baselineReady, true)
    assert.equal(h.syncEvents().length, 0)
    h.service.stop()
  })

  it('switches between active and background cadence on visibility changes', async () => {
    assert.equal(effectiveIntervalSec(60, true), 60)
    assert.equal(effectiveIntervalSec(60, false), 180)
    assert.equal(effectiveIntervalSec(180, false), 300)
    assert.equal(effectiveIntervalSec(300, false), 300)

    const h = harness()
    h.service.start()
    await h.service.runCycle()
    assert.equal(h.lastScheduledMs(), 60_000)
    const hidden = h.service.setVisibility(false)
    assert.equal(hidden.visible, false)
    assert.equal(hidden.effectiveIntervalSec, 180)
    assert.equal(h.lastScheduledMs(), 180_000)
    h.advance(20_000)
    h.service.setVisibility(true)
    assert.equal(h.lastScheduledMs(), 40_000)
    assert.ok(h.published.some((item) => item.event === 'jira:sync-status'))
    h.service.stop()
  })

  it('throttles manual triggers', async () => {
    const h = harness()
    h.service.start()
    await h.service.runCycle()
    assert.equal(h.service.trigger().accepted, true)
    await h.service.waitForIdle()
    h.advance(5_000)
    const throttled = h.service.trigger()
    assert.equal(throttled.accepted, false)
    assert.equal(throttled.reason, 'throttled')
    assert.equal(throttled.retryAfterSec, 10)
    h.advance(10_000)
    assert.equal(h.service.trigger().accepted, true)
    await h.service.waitForIdle()
    h.service.stop()
  })

  it('stop() clears every pending timer and a finishing cycle does not reschedule', async () => {
    const h = harness()
    let release: () => void = () => undefined
    h.onSearch(() => new Promise<RawSyncIssue[]>((resolve) => (release = () => resolve([]))))
    h.service.start()
    assert.equal(h.pendingTimers().length, 1)
    const cycle = h.service.runCycle()
    h.service.stop()
    assert.equal(h.pendingTimers().length, 0)
    await new Promise((resolve) => setImmediate(resolve))
    release()
    await cycle
    assert.equal(h.pendingTimers().length, 0)
    assert.equal(h.service.getStatus().state, 'stopped')
    assert.equal(h.service.isStarted(), false)
  })

  it('works with real timers and leaves no open handles after stop()', async () => {
    const service = new JiraSyncService({
      isDemoMode: () => false,
      getJiraAuth: () => null,
      readConfig: async () => defaultJiraSyncConfig(),
      publish: () => undefined,
      log: () => undefined,
    })
    service.start()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await service.waitForIdle()
    assert.equal(service.getStatus().state, 'missing_pat')
    assert.ok(service.getStatus().nextPollAt)
    service.stop()
    assert.equal(service.getStatus().nextPollAt, null)
  })

  it('never exposes the PAT, Authorization header or Jira URL in status, logs or published payloads', async () => {
    const h = harness()
    h.onSearch(() => {
      throw new Error(`GET http://192.0.2.10:8080/rest/api/2/search failed: Authorization: Bearer ${SECRET_PAT}`)
    })
    h.service.start()
    await h.service.runCycle()
    const blob = JSON.stringify({ status: h.service.getStatus(), logs: h.logs, published: h.published })
    assert.equal(blob.includes(SECRET_PAT), false)
    assert.equal(blob.includes('192.0.2.10'), false)
    assert.equal(/authorization|bearer/i.test(blob), false)
    assert.equal(h.service.getStatus().lastError?.message, 'Lỗi không xác định khi đồng bộ Jira')
    h.service.stop()
  })

  it('records notifications to the in-app Bell inbox even when desktopNotifications is false and dnd is true', async () => {
    const h = harness({ config: { desktopNotifications: false, dnd: true } })
    h.onSearch(async () => [issue({ key: 'ACME-77', status: 'In Progress', comments: 0 })])
    h.service.start()
    await h.service.runCycle()
    assert.equal(h.recorded.length, 0, 'baseline must not record notifications')

    h.onSearch(async () => [
      issue({
        key: 'ACME-77',
        status: 'Re-open',
        updated: '2026-01-01T10:05:00.000+0700',
        comments: 1,
        commentAuthors: [OTHER],
      }),
    ])
    await h.service.runCycle()
    assert.equal(h.recorded.length, 1)
    assert.equal(h.recorded[0]!.events.length, 2)
    assert.deepEqual(
      h.recorded[0]!.events.map((event) => event.type),
      ['status_changed', 'comment_added'],
    )
    h.service.stop()
  })
})
