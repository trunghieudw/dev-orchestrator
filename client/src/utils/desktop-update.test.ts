import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DesktopUpdateInfo } from '../hooks/useDesktopBridge'
import {
  formatRelativeUpdateTime,
  formatTransferProgress,
  parseReleaseNotesSections,
  resolveAboutUpdateButtonAction,
  resolveAboutUpdateButtonLabel,
  resolveAboutUpdateCheckOutcome,
  resolveStorageGuardUpdateAction,
} from './desktop-update'

function makeState(patch: Partial<DesktopUpdateInfo>): DesktopUpdateInfo {
  return {
    status: 'idle',
    channel: 'stable',
    currentVersion: '1.0.2',
    availableVersion: null,
    latestVersion: null,
    releaseNotes: null,
    releaseDate: null,
    downloadPercent: 0,
    percent: 0,
    transferredBytes: 0,
    totalBytes: 0,
    bytesPerSecond: 0,
    sha512Verified: false,
    isVersionFloorBlocked: false,
    minimumSupportedVersion: null,
    activeSubmissionsCount: 0,
    floorStatus: null,
    floorReason: null,
    downloadUrl: null,
    blockedReason: null,
    error: null,
    checkedAt: null,
    lastCheckedAt: null,
    justUpdatedFromVersion: null,
    deferredUntilQuit: false,
    ...patch,
  }
}

describe('desktop-update UI helpers', () => {
  it('opens modal directly instead of re-checking when update is already available/downloaded/deferred-busy', () => {
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'available', availableVersion: '1.0.3' }), true), 'open-modal')
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'downloading', downloadPercent: 42 }), true), 'open-modal')
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'downloaded', availableVersion: '1.0.3' }), true), 'open-modal')
    assert.equal(resolveAboutUpdateButtonAction(makeState({ status: 'deferred-busy', activeSubmissionsCount: 1 }), true), 'open-modal')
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
    assert.equal(resolveAboutUpdateButtonLabel(makeState({ status: 'deferred-busy' }), true, false), 'Đang đợi tác vụ Jira...')
  })

  it('routes post-check outcomes including error visibility and deferred-busy', () => {
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'available' })), 'open-modal')
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'downloaded' })), 'open-modal')
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'deferred-busy' })), 'open-modal')
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'floor-blocked' })), 'open-modal')
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'not-available' })), 'notify-latest')
    assert.equal(resolveAboutUpdateCheckOutcome(makeState({ status: 'error', error: 'net::ERR_FAILED' })), 'notify-error-and-open')
    assert.equal(resolveAboutUpdateCheckOutcome(null), 'noop')
  })

  it('formats transfer progress, relative check timestamps, and Markdown changelog sections', () => {
    const progress = formatTransferProgress(
      makeState({
        status: 'downloading',
        percent: 50,
        downloadPercent: 50,
        transferredBytes: 25 * 1024 * 1024,
        totalBytes: 50 * 1024 * 1024,
        bytesPerSecond: 2.5 * 1024 * 1024,
      }),
    )
    assert.equal(progress.percent, 50)
    assert.equal(progress.summaryLine, '50% · 25.0 / 50.0 MB · 2.5 MB/s')

    const now = Date.parse('2026-12-14T10:00:00.000Z')
    assert.equal(formatRelativeUpdateTime(null, now), 'Chưa kiểm tra')
    assert.equal(formatRelativeUpdateTime('2026-12-14T09:59:40.000Z', now), 'Vừa xong')
    assert.equal(formatRelativeUpdateTime('2026-12-14T09:45:00.000Z', now), '15 phút trước')

    const sections = parseReleaseNotesSections([
      '## Tính năng mới',
      '- Thêm **Quick Note** toàn cục Ctrl+Alt+N',
      '## Sửa lỗi',
      '- Fix lỗi cập nhật trong About modal',
    ].join('\n'))
    assert.equal(sections.length, 2)
    assert.equal(sections[0]?.heading, 'Tính năng mới')
    assert.equal(sections[0]?.bullets[0]?.kind, 'feat')
    assert.equal(sections[1]?.heading, 'Sửa lỗi')
    assert.equal(sections[1]?.bullets[0]?.kind, 'fix')
  })

  it('resolves direct in-app install-over action on StorageGuardScreen', () => {
    assert.equal(resolveStorageGuardUpdateAction(null), 'check-and-download')
    assert.equal(resolveStorageGuardUpdateAction(makeState({ status: 'idle' })), 'check-and-download')
    assert.equal(resolveStorageGuardUpdateAction(makeState({ status: 'not-available' })), 'check-and-download')
    assert.equal(resolveStorageGuardUpdateAction(makeState({ status: 'error', error: 'net' })), 'check-and-download')
    assert.equal(resolveStorageGuardUpdateAction(makeState({ status: 'available', latestVersion: '1.2.5' })), 'download')
    assert.equal(resolveStorageGuardUpdateAction(makeState({ status: 'downloading', percent: 35 })), 'downloading')
    assert.equal(resolveStorageGuardUpdateAction(makeState({ status: 'downloaded', latestVersion: '1.2.5' })), 'install')
    assert.equal(resolveStorageGuardUpdateAction(makeState({ status: 'floor-blocked', isVersionFloorBlocked: true })), 'open-manual')
  })
})
