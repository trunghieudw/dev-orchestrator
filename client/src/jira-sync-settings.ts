import {
  JIRA_SYNC_EVENT_TYPES,
  type JiraSyncConfig,
  type JiraSyncConfigPatch,
  type JiraSyncEventType,
  type JiraSyncIntervalSec,
  type JiraSyncStatus,
  type JiraSyncTriggerResult,
} from './types'

import { JIRA_SYNC_CONFIG_EVENT } from './live-sync'

/**
 * Tên CustomEvent phát ra sau mỗi lần lưu cấu hình đồng bộ Jira thành công (định nghĩa duy nhất ở `live-sync.ts`).
 * Hook live sync lắng nghe sự kiện này để cập nhật {desktopNotifications, dnd, notifyEventTypes}.
 */
export { JIRA_SYNC_CONFIG_EVENT }

/** Chu kỳ refresh trạng thái trong màn hình Settings (ms). */
export const JIRA_SYNC_STATUS_REFRESH_MS = 15_000

export const JIRA_SYNC_INTERVAL_OPTIONS: ReadonlyArray<{ value: JiraSyncIntervalSec; label: string }> = [
  { value: 60, label: '1 phút' },
  { value: 180, label: '3 phút' },
  { value: 300, label: '5 phút' },
]

export const JIRA_SYNC_EVENT_TYPE_LABEL: Record<JiraSyncEventType, string> = {
  status_changed: 'Đổi trạng thái',
  assigned_to_me: 'Được giao task',
  comment_added: 'Bình luận mới',
  issue_updated: 'Cập nhật khác',
}

export type SyncTone = 'ok' | 'info' | 'warn' | 'bad' | 'neutral'

export type SyncStateDescription = {
  label: string
  tone: SyncTone
  detail: string | null
}

/** Chuẩn hóa danh sách loại sự kiện: bỏ trùng, bỏ giá trị lạ, giữ thứ tự chuẩn của JIRA_SYNC_EVENT_TYPES. */
export function normalizeEventTypes(list: readonly string[]): JiraSyncEventType[] {
  const set = new Set(list)
  return JIRA_SYNC_EVENT_TYPES.filter((type) => set.has(type))
}

/** Bật/tắt một loại sự kiện, kết quả luôn theo thứ tự chuẩn và không trùng lặp. */
export function toggleEventType(list: readonly JiraSyncEventType[], type: JiraSyncEventType): JiraSyncEventType[] {
  const current = normalizeEventTypes(list)
  if (current.includes(type)) return current.filter((item) => item !== type)
  return normalizeEventTypes([...current, type])
}

function sameEventTypes(a: readonly JiraSyncEventType[], b: readonly JiraSyncEventType[]): boolean {
  const left = normalizeEventTypes(a)
  const right = normalizeEventTypes(b)
  return left.length === right.length && left.every((type, index) => type === right[index])
}

/** Chỉ trả về các trường thực sự thay đổi để PUT patch tối thiểu. */
export function buildConfigPatch(prev: JiraSyncConfig, next: JiraSyncConfig): JiraSyncConfigPatch {
  const patch: JiraSyncConfigPatch = {}
  if (prev.enabled !== next.enabled) patch.enabled = next.enabled
  if (prev.intervalSec !== next.intervalSec) patch.intervalSec = next.intervalSec
  if (prev.desktopNotifications !== next.desktopNotifications) patch.desktopNotifications = next.desktopNotifications
  if (prev.dnd !== next.dnd) patch.dnd = next.dnd
  if (!sameEventTypes(prev.notifyEventTypes, next.notifyEventTypes)) {
    patch.notifyEventTypes = normalizeEventTypes(next.notifyEventTypes)
  }
  return patch
}

/** Patch cho nút bật/tắt nhanh Im lặng (DND). */
export function buildDndTogglePatch(config: Pick<JiraSyncConfig, 'dnd'>): JiraSyncConfigPatch {
  return { dnd: !config.dnd }
}

export function isEmptyPatch(patch: JiraSyncConfigPatch): boolean {
  return Object.keys(patch).length === 0
}

/** Ghép patch vào config hiện tại (dùng cho optimistic UI). */
export function applyConfigPatch(config: JiraSyncConfig, patch: JiraSyncConfigPatch): JiraSyncConfig {
  const next: JiraSyncConfig = { ...config, ...patch }
  if (patch.notifyEventTypes) next.notifyEventTypes = normalizeEventTypes(patch.notifyEventTypes)
  return next
}

export type OptimisticSaveResult =
  | { ok: true; config: JiraSyncConfig; skipped: boolean }
  | { ok: false; config: JiraSyncConfig; error: unknown }

/**
 * Lưu cấu hình theo kiểu optimistic: áp dụng ngay lên UI, gọi API,
 * thành công thì dùng bản server trả về, thất bại thì khôi phục bản cũ.
 */
export async function saveConfigOptimistic(options: {
  current: JiraSyncConfig
  patch: JiraSyncConfigPatch
  apply: (config: JiraSyncConfig) => void
  save: (patch: JiraSyncConfigPatch) => Promise<JiraSyncConfig>
  onSaved?: (config: JiraSyncConfig) => void
}): Promise<OptimisticSaveResult> {
  const { current, patch, apply, save, onSaved } = options
  if (isEmptyPatch(patch)) return { ok: true, config: current, skipped: true }
  apply(applyConfigPatch(current, patch))
  try {
    const saved = await save(patch)
    apply(saved)
    onSaved?.(saved)
    return { ok: true, config: saved, skipped: false }
  } catch (error) {
    apply(current)
    return { ok: false, config: current, error }
  }
}

/** Phát CustomEvent để hook live sync cập nhật bản sao cấu hình. `target` có thể inject trong test. */
export function dispatchJiraSyncConfigSaved(
  config: JiraSyncConfig,
  target: Pick<EventTarget, 'dispatchEvent'> | undefined = typeof window !== 'undefined' ? window : undefined,
): boolean {
  if (!target || typeof CustomEvent === 'undefined') return false
  target.dispatchEvent(new CustomEvent<JiraSyncConfig>(JIRA_SYNC_CONFIG_EVENT, { detail: config }))
  return true
}

function toMs(now: Date | number): number {
  return typeof now === 'number' ? now : now.getTime()
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function formatClock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** "vừa xong", "x phút trước", "lúc HH:mm" (cùng ngày) hoặc "lúc HH:mm dd/MM". */
export function formatLastSync(iso: string | null | undefined, now: Date | number): string {
  if (!iso) return 'chưa đồng bộ lần nào'
  const at = new Date(iso)
  const atMs = at.getTime()
  if (Number.isNaN(atMs)) return 'chưa đồng bộ lần nào'
  const diffSec = Math.max(0, Math.round((toMs(now) - atMs) / 1000))
  if (diffSec < 45) return 'vừa xong'
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return `${Math.max(1, diffMin)} phút trước`
  const nowDate = new Date(toMs(now))
  const sameDay =
    at.getFullYear() === nowDate.getFullYear() && at.getMonth() === nowDate.getMonth() && at.getDate() === nowDate.getDate()
  if (sameDay) return `lúc ${formatClock(at)}`
  return `lúc ${formatClock(at)} ${pad2(at.getDate())}/${pad2(at.getMonth() + 1)}`
}

/** 60 -> "1 phút", 90 -> "90 giây". */
export function formatIntervalSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '—'
  if (sec % 60 === 0) return `${sec / 60} phút`
  return `${Math.round(sec)} giây`
}

/** Mô tả nhịp poll thực tế; ghi chú khi cửa sổ ẩn làm chu kỳ chậm hơn. */
export function describeCadence(status: Pick<JiraSyncStatus, 'visible' | 'intervalSec' | 'effectiveIntervalSec'>): string {
  const base = `Chu kỳ thực tế: mỗi ${formatIntervalSec(status.effectiveIntervalSec)}`
  if (!status.visible && status.effectiveIntervalSec > status.intervalSec) {
    return `${base} (cửa sổ đang ẩn nên giãn nhịp)`
  }
  return base
}

function syncedDetail(status: JiraSyncStatus, now: Date | number): string {
  return `Lần cuối ${formatLastSync(status.lastSuccessAt, now)} · Theo dõi ${status.trackedIssues} task`
}

export function describeSyncState(status: JiraSyncStatus, now: Date | number): SyncStateDescription {
  switch (status.state) {
    case 'idle':
      return { label: 'Đang theo dõi', tone: 'ok', detail: syncedDetail(status, now) }
    case 'polling':
      return { label: 'Đang đồng bộ…', tone: 'info', detail: syncedDetail(status, now) }
    case 'backoff': {
      const message = status.lastError?.message?.trim() || 'Lỗi không xác định'
      const parts = [message, `thất bại liên tiếp ${status.consecutiveFailures} lần`]
      if (status.nextPollAt) {
        const next = new Date(status.nextPollAt)
        if (!Number.isNaN(next.getTime())) parts.push(`thử lại lúc ${formatClock(next)}`)
      }
      return { label: 'Tạm hoãn do lỗi', tone: 'warn', detail: parts.join(' · ') }
    }
    case 'disabled':
      return { label: 'Đã tắt', tone: 'neutral', detail: 'Bật Live Sync để theo dõi thay đổi trên Jira.' }
    case 'demo':
      return { label: 'Demo Mode — không gọi Jira', tone: 'neutral', detail: 'Đang dùng dữ liệu mẫu, không có sự kiện thật.' }
    case 'missing_pat':
      return { label: 'Chưa cấu hình Jira PAT', tone: 'bad', detail: 'Thêm Jira PAT trong phần kết nối để bắt đầu đồng bộ.' }
    case 'stopped':
    default:
      return { label: 'Chưa chạy', tone: 'neutral', detail: 'Service đồng bộ chưa khởi động.' }
  }
}

/** Câu phản hồi cho nút "Đồng bộ ngay". */
export function triggerReasonText(result: Pick<JiraSyncTriggerResult, 'accepted' | 'reason' | 'retryAfterSec'>): string {
  if (result.accepted) return 'Đã yêu cầu đồng bộ ngay'
  const wait =
    typeof result.retryAfterSec === 'number' && Number.isFinite(result.retryAfterSec) && result.retryAfterSec > 0
      ? Math.ceil(result.retryAfterSec)
      : null
  switch (result.reason) {
    case 'throttled':
      return `Thử lại sau ${wait ?? 15}s`
    case 'rate_limited':
      return wait ? `Jira đang giới hạn tần suất, thử lại sau ${wait}s` : 'Jira đang giới hạn tần suất, thử lại sau'
    case 'in_flight':
      return 'Đang có một lượt đồng bộ chạy'
    case 'demo':
      return 'Demo Mode không gọi Jira'
    case 'stopped':
      return 'Live Sync đang tắt hoặc chưa chạy'
    default:
      return 'Server chưa nhận yêu cầu đồng bộ'
  }
}

export const SYNC_TONE_DOT_CLASS: Record<SyncTone, string> = {
  ok: 'dot-ok',
  info: 'dot-info',
  warn: 'dot-warn',
  bad: 'dot-bad',
  neutral: 'dot-neutral',
}
