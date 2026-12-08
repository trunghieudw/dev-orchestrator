import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  beginQuickDndToggle,
  initialQuickDndState,
  isQuickDndVisible,
  quickDndLabel,
  reduceQuickDnd,
  type QuickDndState,
} from './quick-dnd'
import type { JiraSyncConfig } from './types'

function config(overrides: Partial<JiraSyncConfig> = {}): JiraSyncConfig {
  return {
    schemaVersion: 1,
    enabled: true,
    intervalSec: 180,
    desktopNotifications: true,
    dnd: false,
    notifyEventTypes: ['status_changed', 'assigned_to_me'],
    ...overrides,
  }
}

function loaded(overrides: Partial<JiraSyncConfig> = {}): QuickDndState {
  return reduceQuickDnd(initialQuickDndState(), { type: 'loaded', config: config(overrides) })
}

describe('quick DND state machine', () => {
  it('is hidden until the config loads, and hidden when loading fails', () => {
    assert.equal(isQuickDndVisible(initialQuickDndState()), false)
    assert.equal(isQuickDndVisible(loaded()), true)
    const failed = reduceQuickDnd(initialQuickDndState(), { type: 'load_failed' })
    assert.equal(failed.unavailable, true)
    assert.equal(isQuickDndVisible(failed), false)
  })

  it('flips immediately and commits the server config on success', () => {
    const { state: pending, request } = beginQuickDndToggle(loaded())
    assert.ok(request)
    assert.deepEqual(request.patch, { dnd: true })
    assert.equal(pending.dnd, true)
    assert.equal(pending.config?.dnd, false)
    assert.equal(pending.pendingId, request.id)

    const done = reduceQuickDnd(pending, { type: 'resolved', requestId: request.id, config: config({ dnd: true }) })
    assert.equal(done.dnd, true)
    assert.equal(done.config?.dnd, true)
    assert.equal(done.pendingId, null)
    assert.equal(done.error, null)
  })

  it('rolls back to the previous value and keeps the error on failure', () => {
    const { state: pending, request } = beginQuickDndToggle(loaded({ dnd: true }))
    assert.ok(request)
    assert.equal(pending.dnd, false)

    const failed = reduceQuickDnd(pending, { type: 'rejected', requestId: request.id, message: 'Demo Mode chỉ đọc' })
    assert.equal(failed.dnd, true)
    assert.equal(failed.config?.dnd, true)
    assert.equal(failed.pendingId, null)
    assert.equal(failed.error, 'Demo Mode chỉ đọc')

    assert.equal(reduceQuickDnd(failed, { type: 'clear_error' }).error, null)
  })

  it('ignores a second click while a request is in flight', () => {
    const first = beginQuickDndToggle(loaded())
    const second = beginQuickDndToggle(first.state)
    assert.equal(second.request, null)
    assert.equal(second.state, first.state)
    assert.equal(second.state.dnd, true)
  })

  it('ignores clicks before the config is known', () => {
    const result = beginQuickDndToggle(initialQuickDndState())
    assert.equal(result.request, null)
  })

  it('follows a config event from Settings while idle', () => {
    const next = reduceQuickDnd(loaded(), { type: 'external', config: config({ dnd: true, intervalSec: 60 }) })
    assert.equal(next.dnd, true)
    assert.equal(next.config?.intervalSec, 60)
    assert.equal(next.pendingId, null)
  })

  it('keeps the pending toggle when a config event arrives mid-request, then lets the server answer win', () => {
    const { state: pending, request } = beginQuickDndToggle(loaded())
    assert.ok(request)
    assert.equal(pending.dnd, true)

    // Phản hồi của một lần lưu khác ở Settings (đến server trước) về trong lúc nút đang chờ.
    const afterEvent = reduceQuickDnd(pending, { type: 'external', config: config({ dnd: false, intervalSec: 300 }) })
    assert.equal(afterEvent.dnd, true, 'optimistic value stays while our request is pending')
    assert.equal(afterEvent.pendingId, request.id)
    assert.equal(afterEvent.config?.intervalSec, 300)

    const resolved = reduceQuickDnd(afterEvent, { type: 'resolved', requestId: request.id, config: config({ dnd: true, intervalSec: 300 }) })
    assert.equal(resolved.dnd, true)
    assert.equal(resolved.pendingId, null)
    assert.equal(resolved.config?.intervalSec, 300)
  })

  it('rolls back to the latest confirmed config when the request fails after a config event', () => {
    const { state: pending, request } = beginQuickDndToggle(loaded())
    assert.ok(request)
    const afterEvent = reduceQuickDnd(pending, { type: 'external', config: config({ dnd: false, intervalSec: 300 }) })
    const failed = reduceQuickDnd(afterEvent, { type: 'rejected', requestId: request.id, message: 'lỗi' })
    assert.equal(failed.dnd, false)
    assert.equal(failed.pendingId, null)
    assert.equal(failed.error, 'lỗi')
  })

  it('ignores a response for a request that is no longer pending', () => {
    const { state: pending, request } = beginQuickDndToggle(loaded())
    assert.ok(request)
    const done = reduceQuickDnd(pending, { type: 'resolved', requestId: request.id, config: config({ dnd: true }) })
    assert.equal(reduceQuickDnd(done, { type: 'resolved', requestId: request.id, config: config({ dnd: false }) }), done)
    assert.equal(reduceQuickDnd(done, { type: 'rejected', requestId: request.id, message: 'lỗi' }), done)

    // Bấm tiếp được với id mới.
    const again = beginQuickDndToggle(done)
    assert.ok(again.request)
    assert.notEqual(again.request.id, request.id)
    assert.deepEqual(again.request.patch, { dnd: false })
  })

  it('keeps a config event that arrived before the initial GET resolved', () => {
    const fromEvent = reduceQuickDnd(initialQuickDndState(), { type: 'external', config: config({ dnd: true }) })
    const afterGet = reduceQuickDnd(fromEvent, { type: 'loaded', config: config({ dnd: false }) })
    assert.equal(afterGet.dnd, true)
    assert.equal(reduceQuickDnd(fromEvent, { type: 'load_failed' }).unavailable, false)
  })

  it('describes the button for both states', () => {
    assert.match(quickDndLabel(false), /Im lặng/)
    assert.match(quickDndLabel(true), /bật lại thông báo/)
  })
})
