import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  JIRA_SYNC_CONFIG_EVENT,
  JIRA_SYNC_INTERVAL_OPTIONS,
  applyConfigPatch,
  buildConfigPatch,
  buildDndTogglePatch,
  describeCadence,
  describeSyncState,
  dispatchJiraSyncConfigSaved,
  formatLastSync,
  saveConfigOptimistic,
  toggleEventType,
  triggerReasonText,
} from './jira-sync-settings'
import type { JiraSyncConfig, JiraSyncConfigPatch, JiraSyncStatus } from './types'

const baseConfig: JiraSyncConfig = {
  schemaVersion: 1,
  enabled: true,
  intervalSec: 180,
  desktopNotifications: true,
  dnd: false,
  notifyEventTypes: ['status_changed', 'assigned_to_me', 'comment_added'],
}

function status(overrides: Partial<JiraSyncStatus> = {}): JiraSyncStatus {
  return {
    state: 'idle',
    enabled: true,
    visible: true,
    intervalSec: 180,
    effectiveIntervalSec: 180,
    baselineReady: true,
    trackedIssues: 12,
    lastSuccessAt: null,
    nextPollAt: null,
    consecutiveFailures: 0,
    lastError: null,
    ...overrides,
  }
}

describe('toggleEventType', () => {
  it('adds a type back in canonical order without duplicates', () => {
    assert.deepEqual(toggleEventType(['comment_added', 'status_changed'], 'assigned_to_me'), [
      'status_changed',
      'assigned_to_me',
      'comment_added',
    ])
    assert.deepEqual(toggleEventType(['issue_updated', 'issue_updated'], 'status_changed'), ['status_changed', 'issue_updated'])
  })

  it('removes a selected type and allows an empty selection', () => {
    assert.deepEqual(toggleEventType(['comment_added'], 'comment_added'), [])
    assert.deepEqual(toggleEventType(['status_changed', 'comment_added'], 'status_changed'), ['comment_added'])
  })
})

describe('buildConfigPatch', () => {
  it('returns an empty patch when nothing changed (event order ignored)', () => {
    const reordered = { ...baseConfig, notifyEventTypes: [...baseConfig.notifyEventTypes].reverse() }
    assert.deepEqual(buildConfigPatch(baseConfig, reordered), {})
  })

  it('returns only the changed fields and never schemaVersion', () => {
    const next: JiraSyncConfig = { ...baseConfig, schemaVersion: 2, intervalSec: 60, dnd: true }
    assert.deepEqual(buildConfigPatch(baseConfig, next), { intervalSec: 60, dnd: true })
  })

  it('normalizes notifyEventTypes when they changed', () => {
    const next: JiraSyncConfig = { ...baseConfig, notifyEventTypes: ['issue_updated', 'status_changed'] }
    assert.deepEqual(buildConfigPatch(baseConfig, next), { notifyEventTypes: ['status_changed', 'issue_updated'] })
  })
})

describe('DND quick toggle', () => {
  it('flips dnd and touches nothing else', () => {
    assert.deepEqual(buildDndTogglePatch({ dnd: false }), { dnd: true })
    assert.deepEqual(buildDndTogglePatch({ dnd: true }), { dnd: false })
    const applied = applyConfigPatch(baseConfig, buildDndTogglePatch(baseConfig))
    assert.equal(applied.dnd, true)
    assert.deepEqual(buildConfigPatch(baseConfig, applied), { dnd: true })
  })
})

describe('saveConfigOptimistic', () => {
  it('applies optimistically, then adopts the server copy and notifies listeners', async () => {
    const applied: JiraSyncConfig[] = []
    const sent: JiraSyncConfigPatch[] = []
    const savedEvents: JiraSyncConfig[] = []
    const serverCopy: JiraSyncConfig = { ...baseConfig, dnd: true, schemaVersion: 1 }
    const result = await saveConfigOptimistic({
      current: baseConfig,
      patch: { dnd: true },
      apply: (config) => applied.push(config),
      save: async (patch) => {
        sent.push(patch)
        assert.equal(applied.at(-1)?.dnd, true, 'UI phải được cập nhật trước khi gọi API')
        return serverCopy
      },
      onSaved: (config) => savedEvents.push(config),
    })
    assert.equal(result.ok, true)
    assert.deepEqual(sent, [{ dnd: true }])
    assert.equal(applied.length, 2)
    assert.equal(applied[1], serverCopy)
    assert.deepEqual(savedEvents, [serverCopy])
  })

  it('rolls back to the previous config on failure and does not notify listeners', async () => {
    const applied: JiraSyncConfig[] = []
    let notified = 0
    const failure = new Error('HTTP 400')
    const result = await saveConfigOptimistic({
      current: baseConfig,
      patch: { intervalSec: 60 },
      apply: (config) => applied.push(config),
      save: async () => {
        throw failure
      },
      onSaved: () => {
        notified += 1
      },
    })
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error, failure)
    assert.equal(applied[0]?.intervalSec, 60)
    assert.equal(applied.at(-1), baseConfig)
    assert.equal(notified, 0)
  })

  it('skips the API call for an empty patch', async () => {
    let calls = 0
    const result = await saveConfigOptimistic({
      current: baseConfig,
      patch: {},
      apply: () => {
        calls += 1
      },
      save: async () => {
        calls += 1
        return baseConfig
      },
    })
    assert.deepEqual(result, { ok: true, config: baseConfig, skipped: true })
    assert.equal(calls, 0)
  })
})

describe('dispatchJiraSyncConfigSaved', () => {
  it('dispatches the shared CustomEvent with the full saved config', () => {
    const target = new EventTarget()
    const received: unknown[] = []
    target.addEventListener(JIRA_SYNC_CONFIG_EVENT, (event) => received.push((event as CustomEvent).detail))
    assert.equal(dispatchJiraSyncConfigSaved(baseConfig, target), true)
    assert.equal(JIRA_SYNC_CONFIG_EVENT, 'dev-orchestrator:jira-sync-config')
    assert.deepEqual(received, [baseConfig])
  })

  it('is a no-op without a target', () => {
    assert.equal(dispatchJiraSyncConfigSaved(baseConfig, undefined), false)
  })
})

describe('formatLastSync', () => {
  const now = new Date(2026, 11, 4, 10, 30, 0)

  it('handles missing or invalid timestamps', () => {
    assert.equal(formatLastSync(null, now), 'chưa đồng bộ lần nào')
    assert.equal(formatLastSync('not-a-date', now), 'chưa đồng bộ lần nào')
  })

  it('uses relative text within the hour and local clock time after that', () => {
    assert.equal(formatLastSync(new Date(2026, 11, 4, 10, 29, 50).toISOString(), now), 'vừa xong')
    assert.equal(formatLastSync(new Date(2026, 11, 4, 10, 25, 0).toISOString(), now), '5 phút trước')
    assert.equal(formatLastSync(new Date(2026, 11, 4, 8, 5, 0).toISOString(), now), 'lúc 08:05')
    assert.equal(formatLastSync(new Date(2026, 11, 3, 23, 0, 0).toISOString(), now), 'lúc 23:00 03/12')
  })
})

describe('describeSyncState', () => {
  const now = Date.UTC(2026, 11, 4, 3, 0, 0)

  it('maps every state to a Vietnamese label', () => {
    const labels = {
      idle: 'Đang theo dõi',
      polling: 'Đang đồng bộ…',
      backoff: 'Tạm hoãn do lỗi',
      disabled: 'Đã tắt',
      demo: 'Demo Mode — không gọi Jira',
      missing_pat: 'Chưa cấu hình Jira PAT',
      stopped: 'Chưa chạy',
    } as const
    for (const [state, label] of Object.entries(labels)) {
      assert.equal(describeSyncState(status({ state: state as JiraSyncStatus['state'] }), now).label, label)
    }
  })

  it('includes the last error and failure count in backoff', () => {
    const description = describeSyncState(
      status({ state: 'backoff', consecutiveFailures: 3, lastError: { status: 503, message: 'Jira tạm thời không phản hồi' } }),
      now,
    )
    assert.equal(description.tone, 'warn')
    assert.match(description.detail ?? '', /Jira tạm thời không phản hồi/)
    assert.match(description.detail ?? '', /3 lần/)
  })

  it('shows tracked issues and last success when idle', () => {
    const description = describeSyncState(status({ lastSuccessAt: new Date(now - 120_000).toISOString() }), now)
    assert.equal(description.tone, 'ok')
    assert.equal(description.detail, 'Lần cuối 2 phút trước · Theo dõi 12 task')
  })
})

describe('describeCadence', () => {
  it('notes slower cadence when the window is hidden', () => {
    assert.equal(describeCadence({ visible: true, intervalSec: 60, effectiveIntervalSec: 60 }), 'Chu kỳ thực tế: mỗi 1 phút')
    assert.equal(
      describeCadence({ visible: false, intervalSec: 60, effectiveIntervalSec: 300 }),
      'Chu kỳ thực tế: mỗi 5 phút (cửa sổ đang ẩn nên giãn nhịp)',
    )
  })
})

describe('triggerReasonText', () => {
  it('explains each rejection reason', () => {
    assert.equal(triggerReasonText({ accepted: true }), 'Đã yêu cầu đồng bộ ngay')
    assert.equal(triggerReasonText({ accepted: false, reason: 'throttled', retryAfterSec: 9.2 }), 'Thử lại sau 10s')
    assert.equal(triggerReasonText({ accepted: false, reason: 'throttled' }), 'Thử lại sau 15s')
    assert.match(triggerReasonText({ accepted: false, reason: 'rate_limited', retryAfterSec: 120 }), /120s/)
    assert.equal(triggerReasonText({ accepted: false, reason: 'in_flight' }), 'Đang có một lượt đồng bộ chạy')
    assert.equal(triggerReasonText({ accepted: false, reason: 'demo' }), 'Demo Mode không gọi Jira')
    assert.equal(triggerReasonText({ accepted: false, reason: 'stopped' }), 'Live Sync đang tắt hoặc chưa chạy')
  })
})

describe('JIRA_SYNC_INTERVAL_OPTIONS', () => {
  it('offers exactly the server-accepted intervals', () => {
    assert.deepEqual(
      JIRA_SYNC_INTERVAL_OPTIONS.map((option) => option.value),
      [60, 180, 300],
    )
    assert.deepEqual(
      JIRA_SYNC_INTERVAL_OPTIONS.map((option) => option.label),
      ['1 phút', '3 phút', '5 phút'],
    )
  })
})
