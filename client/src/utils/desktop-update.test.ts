import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesktopUpdateInfo } from '../hooks/useDesktopBridge'
import {
  resolveAboutUpdateButtonAction,
  resolveAboutUpdateButtonLabel,
  resolveAboutUpdateCheckOutcome,
} from './desktop-update'

function makeState(patch: Partial<DesktopUpdateInfo>): DesktopUpdateInfo {
  return {
    status: 'idle',
    channel: 'stable',
    currentVersion: '1.0.2',
    availableVersion: null,
    releaseNotes: null,
    releaseDate: null,
    downloadPercent: 0,
    floorStatus: null,
    floorReason: null,
    downloadUrl: null,
    blockedReason: null,
    error: null,
    checkedAt: null,
    ...patch,
  }
}

describe('desktop-update UI helpers', () => {
  it('opens modal directly instead of re-checking when update is already available/downloaded', () => {
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'available', availableVersion: '1.0.3' }), true), 'open-modal')
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'downloading', downloadPercent: 42 }), true), 'open-modal')
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'downloaded', availableVersion: '1.0.3' }), true), 'open-modal')
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'floor-blocked' }), true), 'open-modal')
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'idle' }), false), 'check')
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'not-available' }), false), 'check')
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'error', error: 'timeout' }), false), 'check')
  })

  it('formats About update button label for each state', () => {
    assert.equal(resolveAboutUpdateButtonLabel(makeState({ status: 'idle' }), false, false), 'Kiểm tra cập nhật')
    assert.equal(resolveAboutUpdateButtonLabel(makeState({ status: 'idle' }), false, true), 'Đang kiểm tra...')
    assert.equal(resolveAboutUpdateButtonLabel(makeState({ status: 'checking' }), false, false), 'Đang kiểm tra...')
    assert.equal(resolveAboutUpdateButtonLabel(makeState({ status: 'available' }), true, false), 'Có bản cập nhật')
    assert.equal(resolveAboutUpdateButtonLabel(makeState({ status: 'downloading', downloadPercent: 68 }), true, false), 'Đang tải (68%)')
    assert.equal(resolveAboutUpdateButtonLabel(makeState({ status: 'downloaded' }), true, false), 'Cài bản cập nhật')
  })

  it('routes post-check outcomes including error visibility', () => {
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'available' })), 'open-modal')
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'downloaded' })), 'open-modal')
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'floor-blocked' })), 'open-modal')
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'not-available' })), 'notify-latest')
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'error', error: 'net::ERR_FAILED' })), 'notify-error-and-open')
    assert.equal(resolveAboutUpdateCheckOutcome(null), 'noop')
  })
})
