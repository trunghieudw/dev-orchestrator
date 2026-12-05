import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BANNER_NEUTRAL_SUMMARY,
  DESKTOP_NOTIFY_MAX_EVENTS,
  FOCUS_TRIGGER_THROTTLE_MS,
  JIRA_SYNC_CONFIG_EVENT,
  RECONNECT_MAX_MS,
  SSE_EVENT_SYNC_EVENTS,
  SSE_EVENT_SYNC_STATUS,
  computeOpenIssueBanner,
  createFocusTriggerGate,
  createLiveSyncConnection,
  createRefreshCoalescer,
  createVisibilityTracker,
  isDemoStatus,
  mergeSilentInbox,
  normalizeIssueKey,
  parseSseJson,
  parseSyncConfig,
  parseSyncEventsPayload,
  parseSyncStatus,
  reconnectDelayMs,
  resolveConnectionState,
  shouldSkipTrigger,
  shouldTriggerOnFocus,
  toDesktopNotifyPayload,
  type EventSourceLike,
  type LiveSyncConnectionState,
  type SseMessageLike,
  type TimerApi,
} from './live-sync'
import type { JiraSyncConfig, JiraSyncEvent, JiraSyncEventsPayload, JiraSyncStatus } from './types'

// ---------- Fixtures & fakes ----------

function status(overrides: Partial<JiraSyncStatus> = {}): JiraSyncStatus {
  return {
    state: 'idle',
    enabled: true,
    visible: true,
    intervalSec: 60,
    effectiveIntervalSec: 60,
    baselineReady: true,
    trackedIssues: 3,
    lastSuccessAt: '2026-01-05T08:00:00.000Z',
    nextPollAt: '2026-01-05T08:01:00.000Z',
    consecutiveFailures: 0,
    lastError: null,
    ...overrides,
  }
}

function event(overrides: Partial<JiraSyncEvent> = {}): JiraSyncEvent {
  return {
    type: 'status_changed',
    issueKey: 'ACME-1042',
    issueSummary: 'Sửa form đăng nhập',
    message: 'In Progress -> In Review',
    fromStatus: 'In Progress',
    toStatus: 'In Review',
    notify: true,
    ...overrides,
  }
}

function payload(overrides: Partial<JiraSyncEventsPayload> = {}): JiraSyncEventsPayload {
  const events = overrides.events ?? [event()]
  return {
    cycleId: 7,
    at: '2026-01-05T08:00:00.000Z',
    events,
    issueKeys: overrides.issueKeys ?? [...new Set(events.map((item) => item.issueKey))],
    coalesced: false,
    summary: null,
    ...overrides,
  }
}

function config(overrides: Partial<JiraSyncConfig> = {}): JiraSyncConfig {
  return {
    schemaVersion: 1,
    enabled: true,
    intervalSec: 60,
    desktopNotifications: true,
    dnd: false,
    notifyEventTypes: ['status_changed', 'assigned_to_me', 'comment_added', 'issue_updated'],
    ...overrides,
  }
}

class FakeTimers implements TimerApi {
  now = 0
  private seq = 0
  pending = new Map<number, { at: number; callback: () => void }>()
  setTimeout = (callback: () => void, ms: number): unknown => {
    const id = ++this.seq
    this.pending.set(id, { at: this.now + ms, callback })
    return id
  }
  clearTimeout = (handle: unknown) => {
    this.pending.delete(handle as number)
  }
  advance(ms: number) {
    const target = this.now + ms
    for (;;) {
      const due = [...this.pending.entries()].filter(([, item]) => item.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      this.pending.delete(due[0])
      this.now = due[1].at
      due[1].callback()
    }
    this.now = target
  }
  get size() {
    return this.pending.size
  }
}

class FakeEventSource implements EventSourceLike {
  readyState = 0
  closed = false
  listeners = new Map<string, Set<(event: SseMessageLike) => void>>()
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (event: SseMessageLike) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(listener)
  }
  removeEventListener(type: string, listener: (event: SseMessageLike) => void) {
    this.listeners.get(type)?.delete(listener)
  }
  close() {
    this.closed = true
    this.readyState = 2
  }
  listenerCount() {
    let total = 0
    for (const set of this.listeners.values()) total += set.size
    return total
  }
  emit(type: string, data?: unknown) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ data: typeof data === 'string' ? data : JSON.stringify(data) })
  }
  open() {
    this.readyState = 1
    for (const listener of [...(this.listeners.get('open') ?? [])]) listener({})
  }
  fail(permanent: boolean) {
    this.readyState = permanent ? 2 : 0
    for (const listener of [...(this.listeners.get('error') ?? [])]) listener({})
  }
}

function setupConnection() {
  const timers = new FakeTimers()
  const sources: FakeEventSource[] = []
  const received: JiraSyncEventsPayload[] = []
  const statuses: JiraSyncStatus[] = []
  const states: LiveSyncConnectionState[] = []
  const conn = createLiveSyncConnection({
    createEventSource: (url) => {
      const source = new FakeEventSource(url)
      sources.push(source)
      return source
    },
    timers,
    onSyncEvents: (item) => received.push(item),
    onStatus: (item) => statuses.push(item),
    onConnectionChange: (state) => states.push(state),
  })
  return { timers, sources, received, statuses, states, conn }
}

// ---------- Tests ----------

describe('parseSyncEventsPayload', () => {
  it('rejects non-objects and payloads missing cycleId/at', () => {
    assert.equal(parseSyncEventsPayload(null), null)
    assert.equal(parseSyncEventsPayload('x'), null)
    assert.equal(parseSyncEventsPayload([]), null)
    assert.equal(parseSyncEventsPayload({ at: '2026-01-05T08:00:00Z', events: [] }), null)
    assert.equal(parseSyncEventsPayload({ cycleId: 1, events: [] }), null)
    assert.equal(parseSyncEventsPayload({ cycleId: Number.NaN, at: 'x' }), null)
  })

  it('normalizes and dedupes issue keys, drops invalid keys and malformed events', () => {
    const parsed = parseSyncEventsPayload({
      cycleId: 3,
      at: '2026-01-05T08:00:00.000Z',
      issueKeys: [' acme-1042 ', 'ACME-1042', 'not a key', 42, 'ACME-7', '<script>-1'],
      events: [
        event({ issueKey: 'acme-1042' }),
        { type: 'unknown_type', issueKey: 'ACME-1', message: 'x', notify: true },
        { type: 'comment_added', issueKey: 'bad key', message: 'x', notify: true },
        { type: 'comment_added', issueKey: 'ACME-8', message: '', notify: true },
        'garbage',
        { type: 'comment_added', issueKey: 'ACME-9', issueSummary: 'Task 9', message: 'Có 1 bình luận mới', commentCount: 1, notify: 'yes' },
      ],
      coalesced: 'true',
      summary: 123,
    })
    assert.ok(parsed)
    assert.deepEqual(parsed.issueKeys, ['ACME-1042', 'ACME-7', 'ACME-9'])
    assert.equal(parsed.events.length, 2)
    assert.equal(parsed.events[0].issueKey, 'ACME-1042')
    assert.equal(parsed.events[1].notify, false, 'notify must be strictly boolean true')
    assert.equal(parsed.events[1].commentCount, 1)
    assert.equal(parsed.coalesced, false)
    assert.equal(parsed.summary, null)
  })

  it('caps list sizes and trims long text', () => {
    const many = Array.from({ length: 2000 }, (_, index) => `ACME-${index + 1}`)
    const parsed = parseSyncEventsPayload({
      cycleId: 1,
      at: 'x',
      issueKeys: many,
      events: Array.from({ length: 500 }, () => event({ message: 'm'.repeat(1000) })),
    })
    assert.ok(parsed)
    assert.ok(parsed.issueKeys.length <= 500)
    assert.ok(parsed.events.length <= 200)
    assert.ok(parsed.events[0].message.length <= 300)
  })

  it('parses SSE JSON safely', () => {
    assert.equal(parseSseJson('{bad'), undefined)
    assert.equal(parseSseJson(undefined), undefined)
    assert.deepEqual(parseSseJson('{"a":1}'), { a: 1 })
  })

  it('normalizeIssueKey enforces ACME-1042 shape', () => {
    assert.equal(normalizeIssueKey(' acme-1042 '), 'ACME-1042')
    assert.equal(normalizeIssueKey('1ACME-1'), null)
    assert.equal(normalizeIssueKey('ACME1042'), null)
    assert.equal(normalizeIssueKey(null), null)
  })
})

describe('parseSyncStatus / parseSyncConfig', () => {
  it('accepts a valid status and rejects unknown states', () => {
    assert.deepEqual(parseSyncStatus(status()), status())
    assert.equal(parseSyncStatus({ ...status(), state: 'hacked' }), null)
    assert.equal(parseSyncStatus('demo'), null)
    const withError = parseSyncStatus({ ...status({ state: 'backoff' }), lastError: { status: 429, message: 'Rate limited' } })
    assert.deepEqual(withError?.lastError, { status: 429, message: 'Rate limited' })
  })

  it('validates config and filters unknown event types', () => {
    const parsed = parseSyncConfig({ ...config(), notifyEventTypes: ['comment_added', 'bogus'] })
    assert.deepEqual(parsed?.notifyEventTypes, ['comment_added'])
    assert.equal(parseSyncConfig({ ...config(), intervalSec: 90 }), null)
    assert.equal(parseSyncConfig({ ...config(), dnd: 'no' }), null)
    assert.equal(parseSyncConfig(null), null)
  })

  it('exports the cross-component config event name', () => {
    assert.equal(JIRA_SYNC_CONFIG_EVENT, 'dev-orchestrator:jira-sync-config')
  })
})

describe('computeOpenIssueBanner', () => {
  it('shows banner with summary built from the open issue events', () => {
    const banner = computeOpenIssueBanner(
      null,
      payload({
        events: [
          event(),
          event({ type: 'comment_added', message: 'Có 1 bình luận mới', fromStatus: undefined, toStatus: undefined }),
          event({ issueKey: 'ACME-7', message: 'Bạn vừa được giao task', type: 'assigned_to_me' }),
        ],
      }),
      'ACME-1042',
    )
    assert.deepEqual(banner, {
      issueKey: 'ACME-1042',
      text: 'ACME-1042 vừa cập nhật trên Jira (In Progress -> In Review · Có 1 bình luận mới)',
      cycleId: 7,
    })
  })

  it('uses a neutral summary when the issue changed without events (own change / suppressed)', () => {
    const banner = computeOpenIssueBanner(null, payload({ events: [], issueKeys: ['ACME-1042'] }), 'acme-1042')
    assert.equal(banner?.text, `ACME-1042 vừa cập nhật trên Jira (${BANNER_NEUTRAL_SUMMARY})`)
  })

  it('keeps the previous specific summary when a later cycle has no events for the issue', () => {
    const first = computeOpenIssueBanner(null, payload(), 'ACME-1042')
    const second = computeOpenIssueBanner(first, payload({ cycleId: 8, events: [], issueKeys: ['ACME-1042'] }), 'ACME-1042')
    assert.equal(second?.text, first?.text)
    assert.equal(second?.cycleId, 8)
  })

  it('keeps prev when the open issue is not in the payload, clears when navigating away', () => {
    const first = computeOpenIssueBanner(null, payload(), 'ACME-1042')
    assert.equal(computeOpenIssueBanner(first, payload({ events: [event({ issueKey: 'ACME-7' })] }), 'ACME-1042'), first)
    assert.equal(computeOpenIssueBanner(null, payload({ events: [event({ issueKey: 'ACME-7' })] }), 'ACME-1042'), null)
    assert.equal(computeOpenIssueBanner(first, null, 'ACME-7'), null)
    assert.equal(computeOpenIssueBanner(first, null, null), null)
    assert.equal(computeOpenIssueBanner(first, null, 'ACME-1042'), first)
  })

  it('returns plain display data only and never implies an automatic reload', () => {
    const banner = computeOpenIssueBanner(null, payload(), 'ACME-1042')
    assert.ok(banner)
    assert.deepEqual(Object.keys(banner).sort(), ['cycleId', 'issueKey', 'text'])
    for (const value of Object.values(banner)) assert.notEqual(typeof value, 'function')
  })

  it('limits the summary to 3 distinct messages', () => {
    const events = ['A', 'B', 'B', 'C', 'D', 'E'].map((message) => event({ message }))
    const banner = computeOpenIssueBanner(null, payload({ events }), 'ACME-1042')
    assert.equal(banner?.text, 'ACME-1042 vừa cập nhật trên Jira (A · B · C · +2)')
  })
})

describe('focus trigger throttle (25s)', () => {
  it('shouldTriggerOnFocus respects the 25s window', () => {
    assert.equal(FOCUS_TRIGGER_THROTTLE_MS, 25_000)
    assert.equal(shouldTriggerOnFocus(null, 1000), true)
    assert.equal(shouldTriggerOnFocus(1000, 1000 + 24_999), false)
    assert.equal(shouldTriggerOnFocus(1000, 1000 + 25_000), true)
    assert.equal(shouldTriggerOnFocus(50_000, 10_000), true, 'clock going backwards must not lock triggers forever')
  })

  it('gate allows one trigger per window and honours retryAfter blocks', () => {
    const gate = createFocusTriggerGate()
    assert.equal(gate.tryAcquire(0), true)
    assert.equal(gate.tryAcquire(10_000), false)
    assert.equal(gate.tryAcquire(25_000), true)
    gate.blockUntil(80_000)
    assert.equal(gate.tryAcquire(60_000), false)
    assert.equal(gate.tryAcquire(80_000), true)
  })

  it('visibility tracker avoids duplicate POSTs and retries after failure', () => {
    const tracker = createVisibilityTracker()
    assert.equal(tracker.next(true), true)
    assert.equal(tracker.next(true), false)
    assert.equal(tracker.next(false), true)
    tracker.fail(false)
    assert.equal(tracker.next(false), true)
  })
})

describe('reconnect backoff', () => {
  it('doubles from 1s and caps at 30s', () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 50].map(reconnectDelayMs), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000])
    assert.equal(RECONNECT_MAX_MS, 30_000)
    assert.equal(reconnectDelayMs(-3), 1000)
  })
})

describe('createLiveSyncConnection', () => {
  it('opens the stream, parses frames and ignores malformed data', () => {
    const { sources, received, statuses, states, conn } = setupConnection()
    conn.connect()
    assert.equal(sources.length, 1)
    assert.equal(sources[0].url, '/api/events/stream')
    sources[0].open()
    sources[0].emit(SSE_EVENT_SYNC_STATUS, status())
    sources[0].emit(SSE_EVENT_SYNC_EVENTS, payload())
    sources[0].emit(SSE_EVENT_SYNC_EVENTS, '{not json')
    sources[0].emit(SSE_EVENT_SYNC_EVENTS, { hello: 'world' })
    assert.equal(statuses.length, 1)
    assert.equal(received.length, 1)
    assert.deepEqual(received[0].issueKeys, ['ACME-1042'])
    assert.deepEqual(states, ['connecting', 'open'])
  })

  it('lets native EventSource retry network errors but recreates CLOSED sources with backoff', () => {
    const { timers, sources, states, conn } = setupConnection()
    conn.connect()
    sources[0].open()
    sources[0].fail(false)
    assert.equal(sources.length, 1, 'transient error: browser reconnects itself')
    assert.equal(timers.size, 0)
    assert.equal(states.at(-1), 'reconnecting')
    sources[0].open()
    assert.equal(states.at(-1), 'open')

    sources[0].fail(true)
    assert.equal(sources[0].closed, true)
    assert.equal(sources[0].listenerCount(), 0)
    assert.equal(timers.size, 1)
    timers.advance(999)
    assert.equal(sources.length, 1)
    timers.advance(1)
    assert.equal(sources.length, 2)
    sources[1].fail(true)
    timers.advance(1999)
    assert.equal(sources.length, 2)
    timers.advance(1)
    assert.equal(sources.length, 3)
    sources[2].open()
    sources[2].fail(true)
    timers.advance(1000)
    assert.equal(sources.length, 4, 'backoff resets after a successful open')
  })

  it('treats a status frame as proof the stream is open', () => {
    const { sources, states, conn } = setupConnection()
    conn.connect()
    sources[0].emit(SSE_EVENT_SYNC_STATUS, status())
    assert.equal(states.at(-1), 'open')
  })

  it('close() clears pending reconnect timers and removes listeners; late events are ignored', () => {
    const { timers, sources, received, statuses, states, conn } = setupConnection()
    conn.connect()
    const first = sources[0]
    first.fail(true)
    assert.equal(timers.size, 1)
    conn.close()
    assert.equal(timers.size, 0)
    timers.advance(60_000)
    assert.equal(sources.length, 1)

    const statesBefore = states.length
    first.emit(SSE_EVENT_SYNC_EVENTS, payload())
    first.emit(SSE_EVENT_SYNC_STATUS, status())
    assert.equal(received.length, 0)
    assert.equal(statuses.length, 0)
    assert.equal(states.length, statesBefore)
    conn.connect()
    assert.equal(sources.length, 1, 'connect after close is a no-op')
  })

  it('close() on an open stream closes the source and detaches handlers', () => {
    const { sources, received, conn } = setupConnection()
    conn.connect()
    sources[0].open()
    conn.close()
    assert.equal(sources[0].closed, true)
    assert.equal(sources[0].listenerCount(), 0)
    sources[0].emit(SSE_EVENT_SYNC_EVENTS, payload())
    assert.equal(received.length, 0)
  })

  it('connect() twice does not open a second stream (StrictMode-safe)', () => {
    const { sources, conn } = setupConnection()
    conn.connect()
    conn.connect()
    assert.equal(sources.length, 1)
  })

  it('reports demo instead of reconnecting once the server says Demo Mode', () => {
    const { sources, states, conn } = setupConnection()
    conn.connect()
    sources[0].emit(SSE_EVENT_SYNC_STATUS, status({ state: 'demo', enabled: false }))
    assert.equal(states.at(-1), 'demo')
    sources[0].fail(false)
    assert.ok(!states.includes('reconnecting'), 'no fake connection error in Demo Mode')
  })
})

describe('demo state handling', () => {
  it('detects demo and skips triggers', () => {
    assert.equal(isDemoStatus(status({ state: 'demo' })), true)
    assert.equal(isDemoStatus(null), false)
    assert.equal(shouldSkipTrigger(status({ state: 'demo' }), null), true)
    assert.equal(shouldSkipTrigger(status({ state: 'missing_pat' }), null), true)
    assert.equal(shouldSkipTrigger(status({ state: 'idle' }), config({ enabled: false })), true)
    assert.equal(shouldSkipTrigger(status({ state: 'idle' }), config()), false)
    assert.equal(shouldSkipTrigger(null, null), false)
    assert.equal(resolveConnectionState('reconnecting', true), 'demo')
    assert.equal(resolveConnectionState('reconnecting', false), 'reconnecting')
  })
})

describe('toDesktopNotifyPayload', () => {
  it('keeps only notify events and carries config + coalesced/summary', () => {
    const result = toDesktopNotifyPayload(
      payload({
        events: [event(), event({ issueKey: 'ACME-7', notify: false, message: 'Do chính bạn sửa' })],
        coalesced: false,
        summary: null,
      }),
      config({ dnd: true, desktopNotifications: false }),
    )
    assert.deepEqual(result, {
      desktopNotifications: false,
      dnd: true,
      coalesced: false,
      summary: null,
      events: [{ type: 'status_changed', issueKey: 'ACME-1042', issueSummary: 'Sửa form đăng nhập', message: 'In Progress -> In Review' }],
    })
  })

  it('returns null when nothing is notifiable or config is unknown', () => {
    assert.equal(toDesktopNotifyPayload(payload({ events: [event({ notify: false })] }), config()), null)
    assert.equal(toDesktopNotifyPayload(payload({ events: [], issueKeys: ['ACME-1042'] }), config()), null)
    assert.equal(toDesktopNotifyPayload(payload(), null), null)
    assert.equal(toDesktopNotifyPayload(payload(), config({ notifyEventTypes: ['comment_added'] })), null)
  })

  it('caps at 20 events and forwards the server coalesced summary', () => {
    const events = Array.from({ length: 30 }, (_, index) => event({ issueKey: `ACME-${index + 1}` }))
    const result = toDesktopNotifyPayload(payload({ events, coalesced: true, summary: 'Có 30 cập nhật mới trên Jira' }), config())
    assert.ok(result)
    assert.equal(result.events.length, DESKTOP_NOTIFY_MAX_EVENTS)
    assert.equal(result.coalesced, true)
    assert.equal(result.summary, 'Có 30 cập nhật mới trên Jira')
  })

  it('recomputes coalescing when fresher client config filters event types', () => {
    const events = [
      event({ issueKey: 'ACME-1' }),
      event({ issueKey: 'ACME-2', type: 'comment_added', message: 'Có 1 bình luận mới' }),
      event({ issueKey: 'ACME-3', type: 'comment_added', message: 'Có 1 bình luận mới' }),
      event({ issueKey: 'ACME-4', type: 'comment_added', message: 'Có 1 bình luận mới' }),
    ]
    const result = toDesktopNotifyPayload(
      payload({ events, coalesced: true, summary: 'Có 4 cập nhật mới trên Jira' }),
      config({ notifyEventTypes: ['status_changed'] }),
    )
    assert.ok(result)
    assert.equal(result.events.length, 1)
    assert.equal(result.coalesced, false)
    assert.equal(result.summary, null)
  })
})

describe('silent refresh helpers', () => {
  it('coalesces bursts into a single run and cancel() clears the timer', () => {
    const timers = new FakeTimers()
    let runs = 0
    const coalescer = createRefreshCoalescer(timers, 1500, () => runs++)
    coalescer.schedule()
    coalescer.schedule()
    timers.advance(1000)
    coalescer.schedule()
    timers.advance(500)
    assert.equal(runs, 1)
    coalescer.schedule()
    coalescer.cancel()
    timers.advance(5000)
    assert.equal(runs, 1)
    assert.equal(timers.size, 0)
  })

  it('mergeSilentInbox keeps the open task if it dropped out of the new list', () => {
    const current = [{ key: 'ACME-1042' }, { key: 'ACME-7' }]
    assert.deepEqual(mergeSilentInbox(current, [{ key: 'ACME-7' }], 'ACME-1042'), [{ key: 'ACME-1042' }, { key: 'ACME-7' }])
    assert.deepEqual(mergeSilentInbox(current, [{ key: 'ACME-7' }], null), [{ key: 'ACME-7' }])
    const next = [{ key: 'ACME-1042' }]
    assert.equal(mergeSilentInbox(current, next, 'ACME-1042'), next)
  })
})
