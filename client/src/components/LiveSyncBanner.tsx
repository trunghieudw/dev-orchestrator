import type { ReactNode } from 'react'
import { RefreshCw, X } from 'lucide-react'

type Props = {
  text: string
  reloading: boolean
  onReload: () => void
  onDismiss: () => void
  /** Phần tử phụ cuối hàng, ví dụ chip "+N nhắc nhở" của ngân sách banner. */
  trailing?: ReactNode
}

/** Banner mảnh ở đầu pane chi tiết khi task đang mở vừa đổi trên Jira. Không tự tải lại để giữ draft. */
export function LiveSyncBanner({ text, reloading, onReload, onDismiss, trailing }: Props) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#ebebeb] bg-white px-4 py-2 text-[12px] text-[#52525B]"
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--badge-info-dot)]" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate" title={text}>{text}</span>
      <button type="button" className="btn btn-xs btn-soft" onClick={onReload} disabled={reloading}>
        <RefreshCw size={12} strokeWidth={1.5} className={reloading ? 'animate-spin' : undefined} />
        <span>{reloading ? 'Đang tải...' : 'Tải lại'}</span>
      </button>
      <button type="button" className="btn btn-xs btn-ghost" onClick={onDismiss} aria-label="Ẩn thông báo cập nhật" title="Ẩn">
        <X size={12} strokeWidth={1.5} />
      </button>
      {trailing}
    </div>
  )
}
