import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  detectSecrets,
  extractIssueReferences,
  formatHoursMinutes,
  normalizeNoteSearchText,
  redactText,
  showInTodayDrawer,
} from './notes'

describe('formatHoursMinutes', () => {
  it('carries rounded 60 minutes into the next hour (3590s -> 1h 0m)', () => {
    assert.equal(formatHoursMinutes(3590), '1h 0m')
    assert.equal(formatHoursMinutes(7175), '2h 0m')
  })

  it('formats standard durations and guards negative values', () => {
    assert.equal(formatHoursMinutes(0), '0h 0m')
    assert.equal(formatHoursMinutes(-120), '0h 0m')
    assert.equal(formatHoursMinutes(1800), '0h 30m')
    assert.equal(formatHoursMinutes(3600), '1h 0m')
    assert.equal(formatHoursMinutes(5430), '1h 31m')
  })
})

describe('Execution Notebook client helpers', () => {
  it('normalizes Vietnamese accents for full-text filtering and extracts [[KEY-123]] / #KEY-123 refs', () => {
    assert.equal(normalizeNoteSearchText('Đẩy dữ liệu Tồn Kho #ACME-1042'), 'day du lieu ton kho #acme-1042')
    assert.deepEqual(
      extractIssueReferences('Liên kết [[ACME-1042]], #ERP-9103 và [[ACME-1042]]'),
      ['ACME-1042', 'ERP-9103'],
    )
  })

  it('excludes archived, done, and skipped notes from Today drawer while retaining overdue open notes', () => {
    assert.equal(showInTodayDrawer({ status: 'todo', targetDate: '2026-12-14', overdueDays: 0, archived: false }, '2026-12-14'), true)
    assert.equal(showInTodayDrawer({ status: 'todo', targetDate: '2026-12-10', overdueDays: 4, archived: false }, '2026-12-14'), true)
    assert.equal(showInTodayDrawer({ status: 'todo', targetDate: '2026-12-14', overdueDays: 0, archived: true }, '2026-12-14'), false)
    assert.equal(showInTodayDrawer({ status: 'done', targetDate: '2026-12-14', overdueDays: 0, archived: false }, '2026-12-14'), false)
  })

  it('re-exports browser-safe Secret Guard detection and redaction for real-time capture warnings', () => {
    const warnings = detectSecrets('Authorization: Bearer live-capture-token-4455')
    assert.equal(warnings.length >= 1, true)
    const masked = redactText('Authorization: Bearer live-capture-token-4455')
    assert.equal(masked.includes('live-capture-token-4455'), false)
  })
})
