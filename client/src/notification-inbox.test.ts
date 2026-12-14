import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  applyMarkAllReadLocal,
  applyMarkReadLocal,
  buildLiveNotificationAlert,
  countUnreadNotifications,
  filterNotifications,
  formatAppDocumentTitle,
  formatNotificationBadge,
  formatRelativeTimeVi,
  notificationBellTooltip,
  notificationEventVisual,
} from './notification-inbox'
import type { JiraNotificationItem, JiraSyncEventsPayload } from './types'

function item(overrides: Partial<JiraNotificationItem> = {}): JiraNotificationItem {
  return {
    id: 'n-1',
    type: 'comment_added',
    issueKey: 'ACME-100',
    issueSummary: 'Sample summary',
    message: 'Có 1 bình luận mới',
    createdAt: '2026-12-09T10:00:00.000Z',
    read: false,
    ...overrides,
  }
}

describe('notification-inbox helpers', () => {
  it('counts unread items and formats badge caps cleanly', () => {
    assert.equal(countUnreadNotifications([item({ id: '1', read: false }), item({ id: '2', read: true })]), 1)
    assert.equal(formatNotificationBadge(0), null)
    assert.equal(formatNotificationBadge(-3), null)
    assert.equal(formatNotificationBadge(5), '5')
    assert.equal(formatNotificationBadge(99), '99')
    assert.equal(formatNotificationBadge(120), '99+')
  })

  it('applies optimistic single-read and read-all transitions immutably', () => {
    const initial = [item({ id: '1', read: false }), item({ id: '2', read: false })]
    const afterOne = applyMarkReadLocal(initial, '1')
    assert.equal(initial[0]!.read, false)
    assert.equal(afterOne[0]!.read, true)
    assert.equal(afterOne[1]!.read, false)

    const afterAll = applyMarkAllReadLocal(afterOne)
    assert.equal(countUnreadNotifications(afterAll), 0)
  })

  it('formats Vietnamese relative timestamps cleanly', () => {
    const now = Date.parse('2026-12-09T12:00:00.000Z')
    assert.equal(formatRelativeTimeVi('2026-12-09T11:59:30.000Z', now), 'Vừa xong')
    assert.equal(formatRelativeTimeVi('2026-12-09T11:45:00.000Z', now), '15 phút trước')
    assert.equal(formatRelativeTimeVi('2026-12-09T09:00:00.000Z', now), '3 giờ trước')
    assert.equal(formatRelativeTimeVi('2026-12-08T10:00:00.000Z', now), 'Hôm qua')
    assert.equal(formatRelativeTimeVi('2026-12-05T10:00:00.000Z', now), '4 ngày trước')
    assert.equal(formatRelativeTimeVi('invalid', now), '')
  })

  it('describes bell tooltip for unread count and Windows mute states', () => {
    assert.equal(
      notificationBellTooltip({ unreadCount: 0, dnd: false, desktopNotifications: true }),
      'Thông báo Jira',
    )
    assert.equal(
      notificationBellTooltip({ unreadCount: 3, dnd: true, desktopNotifications: true }),
      'Thông báo Jira (3 chưa đọc) · Đang tắt popup Windows (DND)',
    )
    assert.equal(
      notificationBellTooltip({ unreadCount: 2, dnd: false, desktopNotifications: false }),
      'Thông báo Jira (2 chưa đọc) · Thông báo Windows đang tắt',
    )
  })

  it('returns semantic visual label and dot color per event type', () => {
    assert.equal(notificationEventVisual('assigned_to_me').label, 'Được giao task')
    assert.equal(notificationEventVisual('comment_added').label, 'Bình luận mới')
    assert.equal(notificationEventVisual('status_changed').label, 'Đổi trạng thái')
    assert.equal(notificationEventVisual('issue_updated').label, 'Cập nhật')
  })

  it('filters notifications by all vs unread and formats document title counter', () => {
    const list = [item({ id: '1', read: false }), item({ id: '2', read: true }), item({ id: '3', read: false })]
    assert.equal(filterNotifications(list, 'all').length, 3)
    assert.deepEqual(
      filterNotifications(list, 'unread').map((entry) => entry.id),
      ['1', '3'],
    )
    assert.equal(formatAppDocumentTitle(0), 'Dev Orchestrator')
    assert.equal(formatAppDocumentTitle(1), '(1) Dev Orchestrator')
    assert.equal(formatAppDocumentTitle(105), '(99+) Dev Orchestrator')
  })

  it('builds single-event and batched live notification alerts cleanly', () => {
    const empty: JiraSyncEventsPayload = {
      cycleId: 1,
      at: '2026-12-14T00:00:00.000Z',
      events: [],
      issueKeys: [],
      coalesced: false,
      summary: null,
    }
    assert.equal(buildLiveNotificationAlert(empty), null)

    const single = buildLiveNotificationAlert({
      ...empty,
      cycleId: 2,
      events: [
        {
          type: 'comment_added',
          issueKey: 'ACME-42',
          issueSummary: 'Fix auth',
          message: 'QA vừa bình luận',
          notify: true,
        },
      ],
      issueKeys: ['ACME-42'],
    })
    assert.ok(single)
    assert.equal(single.issueKey, 'ACME-42')
    assert.equal(single.count, 1)
    assert.equal(single.title, 'ACME-42 · Bình luận mới')
    assert.equal(single.subtitle, 'QA vừa bình luận')

    const batch = buildLiveNotificationAlert({
      ...empty,
      cycleId: 3,
      events: [
        { type: 'assigned_to_me', issueKey: 'ACME-1', issueSummary: 'A', message: 'Được giao', notify: true },
        { type: 'status_changed', issueKey: 'ACME-2', issueSummary: 'B', message: 'Đổi trạng thái', notify: true },
      ],
      issueKeys: ['ACME-1', 'ACME-2'],
      coalesced: false,
      summary: 'ACME-1 và ACME-2 có cập nhật',
    })
    assert.ok(batch)
    assert.equal(batch.issueKey, null)
    assert.equal(batch.count, 2)
    assert.equal(batch.title, '2 thay đổi mới trên Jira')
    assert.equal(batch.subtitle, 'ACME-1 và ACME-2 có cập nhật')
  })
})
