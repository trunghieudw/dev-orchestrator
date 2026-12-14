import { useEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Bell, BellOff, CheckCheck, RefreshCw, Trash2, X } from 'lucide-react'
import {
  filterNotifications,
  formatRelativeTimeVi,
  notificationEventVisual,
  type NotificationFilter,
} from '../notification-inbox'
import { isQuickDndVisible, quickDndLabel, type QuickDndState } from '../quick-dnd'
import type { JiraNotificationItem } from '../types'

type Props = {
  open: boolean
  anchorLeft: number
  panelRef: RefObject<HTMLDivElement>
  notifications: JiraNotificationItem[]
  unreadCount: number
  dndState: QuickDndState
  syncNowBusy: boolean
  relativeNow: number
  onClose: () => void
  onSyncNow: () => void
  onToggleDnd: () => void
  onOpenNotification: (item: JiraNotificationItem) => void
  onMarkAllRead: () => void
  onClearAll: () => void
  onOpenSettings: () => void
}

export function NotificationInboxPanel({
  open,
  anchorLeft,
  panelRef,
  notifications,
  unreadCount,
  dndState,
  syncNowBusy,
  relativeNow,
  onClose,
  onSyncNow,
  onToggleDnd,
  onOpenNotification,
  onMarkAllRead,
  onClearAll,
  onOpenSettings,
}: Props) {
  const [filter, setFilter] = useState<NotificationFilter>('all')

  useEffect(() => {
    if (!open) return
    if (unreadCount === 0 && filter === 'unread') {
      setFilter('all')
    }
  }, [filter, open, unreadCount])

  if (!open) return null

  const visibleItems = filterNotifications(notifications, filter)
  const panelWidth = 380
  const maxLeft = typeof window !== 'undefined' ? Math.max(12, window.innerWidth - panelWidth - 12) : anchorLeft
  const clampedLeft = Math.min(maxLeft, Math.max(12, anchorLeft))

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Thông báo thay đổi Jira"
      style={{ top: 12, left: clampedLeft, width: panelWidth, maxHeight: 'calc(100vh - 24px)' }}
      className="fixed z-50 flex flex-col overflow-hidden rounded-[14px] border border-[#EBEBEB] bg-white text-[#111111] shadow-[0_12px_32px_rgba(17,17,17,0.08)]"
    >
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-[#F4F4F5] px-3.5 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#F5F5F5] text-[#111111]">
            <Bell size={13.5} strokeWidth={1.6} />
          </span>
          <span className="truncate text-[13px] font-semibold tracking-tight text-[#111111]">Thông báo Jira</span>
          {unreadCount > 0 ? (
            <span className="inline-flex h-[18px] shrink-0 items-center rounded-full border border-[#FECACA] bg-[#FEF2F2] px-1.5 text-[10.5px] font-semibold tabular-nums text-[#B91C1C]">
              {unreadCount > 99 ? '99+' : unreadCount} mới
            </span>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onSyncNow}
          disabled={syncNowBusy}
          title="Kiểm tra thay đổi Jira ngay"
          aria-label="Kiểm tra thay đổi Jira ngay"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#52525B] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111] disabled:opacity-40"
        >
          <RefreshCw size={13.5} strokeWidth={1.5} className={syncNowBusy ? 'animate-spin' : undefined} />
        </button>

        {isQuickDndVisible(dndState) ? (
          <button
            type="button"
            aria-label={quickDndLabel(Boolean(dndState.dnd))}
            aria-pressed={Boolean(dndState.dnd)}
            aria-busy={dndState.pendingId !== null}
            title={
              dndState.dnd
                ? 'Đang tắt popup góc màn hình Windows (DND) · bấm để bật lại'
                : 'Tạm tắt popup góc màn hình Windows (hộp thư vẫn báo số)'
            }
            onClick={onToggleDnd}
            className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors ${
              dndState.dnd
                ? 'bg-[#18181B] text-white hover:bg-[#27272A]'
                : 'bg-[#F5F5F5] text-[#52525B] hover:bg-[#EAEAEA] hover:text-[#111111]'
            }`}
          >
            {dndState.dnd ? <BellOff size={11.5} strokeWidth={1.6} /> : <Bell size={11.5} strokeWidth={1.6} />}
            <span>{dndState.dnd ? 'Im lặng' : 'Popup'}</span>
          </button>
        ) : null}

        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng hộp thư thông báo"
          title="Đóng (Esc)"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#71717A] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111]"
        >
          <X size={14} strokeWidth={1.6} />
        </button>
      </div>

      {/* Filter Tabs */}
      {notifications.length > 0 ? (
        <div className="flex items-center justify-between gap-2 border-b border-[#F4F4F5] bg-[#FAFAFA] px-3.5 py-2">
          <div className="seg-pill">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={filter === 'all' ? 'active' : undefined}
            >
              Tất cả ({notifications.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('unread')}
              className={filter === 'unread' ? 'active' : undefined}
            >
              Chưa đọc ({unreadCount})
            </button>
          </div>
          {unreadCount > 0 ? (
            <button
              type="button"
              onClick={onMarkAllRead}
              className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-[#52525B] transition-colors hover:bg-[#EAEAEA] hover:text-[#111111]"
            >
              <CheckCheck size={12} strokeWidth={1.6} />
              <span>Đọc hết</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {dndState.dnd || dndState.config?.desktopNotifications === false ? (
        <div className="border-b border-[#F4F4F5] bg-[#F5F5F5] px-3.5 py-1.5 text-[11px] text-[#52525B]">
          Popup Windows đang tắt · Thay đổi Jira vẫn báo số và lưu tại đây.
        </div>
      ) : null}

      {dndState.error ? (
        <div role="alert" className="border-b border-[#FEE2E2] bg-[#FEF2F2] px-3.5 py-1.5 text-[11px] text-[#B91C1C]">
          Không lưu được Im lặng · {dndState.error}
        </div>
      ) : null}

      {/* Body */}
      {visibleItems.length === 0 ? (
        <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#F5F5F5] text-[#A1A1AA]">
            <Bell size={18} strokeWidth={1.5} />
          </div>
          <p className="mt-3 text-[13px] font-medium text-[#111111]">
            {filter === 'unread' && notifications.length > 0 ? 'Đã đọc hết thông báo' : 'Chưa có thay đổi mới'}
          </p>
          <p className="mt-1 max-w-[270px] text-[11.5px] leading-relaxed text-[#71717A]">
            {filter === 'unread' && notifications.length > 0
              ? 'Chuyển sang tab Tất cả để xem lại các thay đổi trước đó.'
              : 'Khi có bình luận mới, đổi trạng thái hoặc task vừa giao, số lượng chưa đọc sẽ hiển thị ngay trên mục Thông báo.'}
          </p>
        </div>
      ) : (
        <ul className="min-h-0 flex-1 divide-y divide-[#F4F4F5] overflow-y-auto">
          {visibleItems.map((item) => {
            const visual = notificationEventVisual(item.type)
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onOpenNotification(item)
                  }}
                  className={`relative block w-full px-3.5 py-2.5 text-left transition-colors hover:bg-[#F5F5F5] ${
                    item.read
                      ? 'bg-white'
                      : 'bg-[#F8FAFC] before:absolute before:inset-y-0 before:left-0 before:w-[2.5px] before:bg-[#1D8BF1]'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: visual.dotColor }}
                      aria-hidden="true"
                    />
                    <span className="font-mono text-[11.5px] font-semibold text-[#111111]">{item.issueKey}</span>
                    <span className="truncate text-[11px] text-[#52525B]">{visual.label}</span>
                    <span className="ml-auto shrink-0 text-[10.5px] tabular-nums text-[#9CA3AF]">
                      {formatRelativeTimeVi(item.createdAt, relativeNow)}
                    </span>
                    {!item.read ? (
                      <span
                        className="h-2 w-2 shrink-0 rounded-full bg-[#EF4444]"
                        aria-label="Chưa đọc"
                      />
                    ) : null}
                  </div>
                  <p className={`mt-0.5 text-[12px] leading-snug ${item.read ? 'text-[#52525B]' : 'font-medium text-[#111111]'}`}>
                    {item.message}
                  </p>
                  {item.issueSummary ? (
                    <p className="mt-0.5 truncate text-[11px] text-[#71717A]" title={item.issueSummary}>
                      {item.issueSummary}
                    </p>
                  ) : null}
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 border-t border-[#F4F4F5] bg-white px-3.5 py-2">
        <div className="flex items-center gap-1">
          {notifications.length > 0 ? (
            <button
              type="button"
              onClick={onClearAll}
              className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[#71717A] transition-colors hover:bg-[#F5F5F5] hover:text-[#B91C1C]"
            >
              <Trash2 size={12} strokeWidth={1.5} />
              <span>Xóa tất cả</span>
            </button>
          ) : (
            <span className="text-[11px] text-[#9CA3AF]">Lưu cục bộ tối đa 100 mục</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            onClose()
            onOpenSettings()
          }}
          className="inline-flex h-6 items-center rounded-md px-2 text-[11px] font-medium text-[#52525B] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111]"
        >
          Cài đặt thông báo
        </button>
      </div>
    </div>,
    document.body,
  )
}
