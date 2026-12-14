import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { formatJiraDcTimestamp } from './jira-time'
import { parseQuickNoteInput, parseSmartNoteCapture } from './note-parser'

describe('parseQuickNoteInput', () => {
  const now = new Date(2026, 11, 2, 9, 0, 0, 0)

  it('marks a leading ! or !gap / !urgent as urgent and pinned', () => {
    const bang = parseQuickNoteInput('! Sửa gấp', now)
    assert.equal(bang.category, 'urgent')
    assert.equal(bang.pinned, true)
    assert.equal(bang.title, 'Sửa gấp')

    const gap = parseQuickNoteInput('Chờ !gap khách', now)
    assert.equal(gap.category, 'urgent')
    assert.equal(gap.pinned, true)
    assert.equal(gap.title, 'Chờ khách')

    const token = parseQuickNoteInput('Gọi !urgent ngay', now)
    assert.equal(token.category, 'urgent')
    assert.equal(token.pinned, true)
    assert.equal(token.title, 'Gọi ngay')
  })

  it('pulls #ERP-8194 into linkedIssueKey', () => {
    const parsed = parseQuickNoteInput('Xem #ERP-8194 giúp', now)
    assert.equal(parsed.linkedIssueKey, 'ERP-8194')
    assert.equal(parsed.title, 'Xem giúp')
    assert.equal(parsed.category, 'todo')
    assert.equal(parsed.pinned, false)
    assert.equal(parsed.remindAt, null)
  })

  it('turns @14:30 into a local timestamp with a numeric offset', () => {
    const parsed = parseQuickNoteInput('Họp @14:30', now)
    const when = new Date(2026, 11, 2, 14, 30, 0, 0)
    assert.equal(parsed.remindAt, formatJiraDcTimestamp(when))
    assert.match(parsed.remindAt ?? '', /T14:30:00\.\d{3}[+-]\d{4}$/)
    assert.equal(parsed.title, 'Họp')
  })

  it('combines !, #ERP-8194, and @14:30', () => {
    const parsed = parseQuickNoteInput('! Sửa login #ERP-8194 @14:30', now)
    assert.equal(parsed.category, 'urgent')
    assert.equal(parsed.pinned, true)
    assert.equal(parsed.linkedIssueKey, 'ERP-8194')
    assert.equal(parsed.title, 'Sửa login')
    assert.equal(parsed.remindAt, formatJiraDcTimestamp(new Date(2026, 11, 2, 14, 30, 0, 0)))
  })

  it('keeps Vietnamese diacritics in the title', () => {
    const parsed = parseQuickNoteInput('!urgent Kiểm tra tiếng Việt: đã xử lý đăng nhập', now)
    assert.equal(parsed.category, 'urgent')
    assert.equal(parsed.pinned, true)
    assert.equal(parsed.title, 'Kiểm tra tiếng Việt: đã xử lý đăng nhập')
  })

  it('parseSmartNoteCapture splits multi-line pasted payloads into tech notes preserving indentation', () => {
    const raw = 'Query kiểm tra tồn kho #ERP-8065\nSELECT id, qty\nFROM inventory_stock\nWHERE qty < 0;'
    const parsed = parseSmartNoteCapture(raw, now)
    assert.equal(parsed.title, 'Query kiểm tra tồn kho')
    assert.equal(parsed.linkedIssueKey, 'ERP-8065')
    assert.equal(parsed.category, 'tech')
    assert.equal(parsed.body, 'SELECT id, qty\nFROM inventory_stock\nWHERE qty < 0;')
  })

  it('extracts #tag tokens and [[KEY-123]] issue links cleanly', () => {
    const parsed = parseQuickNoteInput('Tối ưu query [[ERP-9100]] #sql #cache-v2', now)
    assert.equal(parsed.linkedIssueKey, 'ERP-9100')
    assert.deepEqual(parsed.tags, ['sql', 'cache-v2'])
    assert.equal(parsed.tags.includes('erp-9100'), false)
  })
})
