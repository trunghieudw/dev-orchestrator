// Logic thuần cho Chuông Thông Báo (In-app Notification Inbox) — tách khỏi React để unit test bằng node:test.
import type { JiraNotificationItem, JiraSyncEventType, JiraSyncEventsPayload } from './types'

export type NotificationFilter = 'all' | 'unread'

export type LiveNotificationAlert = {
  id: string
  type: JiraSyncEventType
  title: string
  subtitle: string
  issueKey: string | null
  count: number
}

export type NotificationEventVisual = {
  label: string
  dotColor: string
}

const EVENT_VISUALS: Record<JiraSyncEventType, NotificationEventVisual> = {
  assigned_to_me: { label: 'Được giao task', dotColor: '#1D8BF1' },
  comment_added: { label: 'Bình luận mới', dotColor: '#D97706' },
  status_changed: { label: 'Đổi trạng thái', dotColor: '#10B981' },
  issue_updated: { label: 'Cập nhật', dotColor: '#71717A' },
}

export function notificationEventVisual(type: JiraSyncEventType): NotificationEventVisual {
  return EVENT_VISUALS[type] ?? EVENT_VISUALS.issue_updated
}

export function countUnreadNotifications(items: readonly JiraNotificationItem[]): number {
  let count = 0
  for (const item of items) {
    if (!item.read) count += 1
  }
  return count
}

export function formatNotificationBadge(unreadCount: number): string | null {
  if (!Number.isFinite(unreadCount) || unreadCount <= 0) return null
  if (unreadCount > 99) return '99+'
  return String(Math.floor(unreadCount))
}

export function filterNotifications(
  items: readonly JiraNotificationItem[],
  filter: NotificationFilter,
): JiraNotificationItem[] {
  if (filter === 'unread') return items.filter((item) => !item.read)
  return [...items]
}

export function formatAppDocumentTitle(unreadCount: number, baseTitle = 'Dev Orchestrator'): string {
  const badge = formatNotificationBadge(unreadCount)
  return badge ? `(${badge}) ${baseTitle}` : baseTitle
}

export function buildLiveNotificationAlert(payload: JiraSyncEventsPayload): LiveNotificationAlert | null {
  if (!payload.events || payload.events.length === 0) return null
  const first = payload.events[0]!
  const visual = notificationEventVisual(first.type)
  if (payload.events.length === 1) {
    return {
      id: `sync-${payload.cycleId}-${first.issueKey}`,
      type: first.type,
      title: `${first.issueKey} · ${visual.label}`,
      subtitle: first.message || first.issueSummary || 'Có thay đổi mới trên Jira',
      issueKey: first.issueKey,
      count: 1,
    }
  }
  return {
    id: `sync-${payload.cycleId}-batch`,
    type: first.type,
    title: `${payload.events.length} thay đổi mới trên Jira`,
    subtitle: payload.summary || `${first.issueKey}: ${first.message}`,
    issueKey: null,
    count: payload.events.length,
  }
}

export function applyMarkReadLocal(items: readonly JiraNotificationItem[], id: string): JiraNotificationItem[] {
  return items.map((item) => (item.id === id && !item.read ? { ...item, read: true } : item))
}

export function applyMarkAllReadLocal(items: readonly JiraNotificationItem[]): JiraNotificationItem[] {
  return items.map((item) => (item.read ? item : { ...item, read: true }))
}

export function formatRelativeTimeVi(iso: string, nowMs = Date.now()): string {
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return ''
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000))
  if (diffSec < 45) return 'Vừa xong'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} phút trước`
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return `${diffHours} giờ trước`
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays === 1) return 'Hôm qua'
  if (diffDays < 7) return `${diffDays} ngày trước`
  const date = new Date(parsed)
  const dd = String(date.getDate()).padStart(2, '0')
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  return `${dd}/${mm}`
}

export function notificationBellTooltip(input: {
  unreadCount: number
  dnd: boolean
  desktopNotifications: boolean
}): string {
  const base =
    input.unreadCount > 0 ? `Thông báo Jira (${input.unreadCount} chưa đọc)` : 'Thông báo Jira'
  if (input.dnd) return `${base} · Đang tắt popup Windows (DND)`
  if (!input.desktopNotifications) return `${base} · Thông báo Windows đang tắt`
  return base
}
