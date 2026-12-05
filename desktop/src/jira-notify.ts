// Logic thuần cho Jira Live Sync phía desktop (validate payload IPC, quyết định bắn toast,
// dựng request visibility). KHÔNG import 'electron' để có thể unit test bằng tsx --test.

/** renderer → main (invoke): bắn Windows Notification. Phải khớp với preload.ts. */
export const JIRA_NOTIFY_CHANNEL = 'desktop:jira-sync-notify'
/** main → renderer (send): mở đúng issue khi người dùng bấm toast. Phải khớp với preload.ts. */
export const OPEN_ISSUE_CHANNEL = 'desktop:open-issue'
/** main → renderer (send): cửa sổ đang hiện (true) hay ẩn xuống tray / thu nhỏ (false). Phải khớp với preload.ts. */
export const WINDOW_VISIBILITY_CHANNEL = 'desktop:window-visibility'

export const JIRA_NOTIFY_EVENT_TYPES = ['status_changed', 'assigned_to_me', 'comment_added', 'issue_updated'] as const
export type JiraNotifyEventType = (typeof JIRA_NOTIFY_EVENT_TYPES)[number]

export const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9]+-\d+$/
export const MAX_ISSUE_KEY_LENGTH = 32
export const MAX_TEXT_LENGTH = 200
export const MAX_NOTIFY_EVENTS = 20
/** Số event thô tối đa được duyệt, tránh payload khổng lồ làm treo main process. */
const MAX_RAW_EVENTS_SCANNED = 100
/** Trùng ngưỡng gộp của server: > 3 event thì server đặt cờ `coalesced`. */
export const MAX_SINGLE_TOASTS = 3

export const JIRA_EVENT_LABELS: Record<JiraNotifyEventType, string> = {
  status_changed: 'Đổi trạng thái',
  assigned_to_me: 'Được giao task',
  comment_added: 'Bình luận mới',
  issue_updated: 'Cập nhật',
}

export type JiraNotifyEvent = {
  type: JiraNotifyEventType
  issueKey: string
  issueSummary: string
  message: string
}

export type JiraNotifyPayload = {
  desktopNotifications: boolean
  dnd: boolean
  coalesced: boolean
  summary: string | null
  events: JiraNotifyEvent[]
}

export type JiraNotifySuppressReason = 'disabled' | 'dnd' | 'focused' | 'unsupported' | 'empty'

export type JiraNotifyResult = {
  shown: number
  suppressed: null | JiraNotifySuppressReason
}

export type JiraToast = {
  title: string
  body: string
  /** null → bấm toast chỉ focus cửa sổ, không điều hướng. */
  issueKey: string | null
}

export type JiraNotifyDecision = {
  notifications: JiraToast[]
  suppressed: null | JiraNotifySuppressReason
}

export type DesktopWindowState = {
  focused: boolean
  visible: boolean
  minimized: boolean
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const proto = Object.getPrototypeOf(raw)
  return proto === Object.prototype || proto === null
}

/** C0/C1 control chars + DEL + U+2028/U+2029 (line/paragraph separator). */
function isControlCharCode(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029
}

function replaceControlChars(value: string): string {
  let out = ''
  for (const char of value) {
    out += isControlCharCode(char.charCodeAt(0)) ? ' ' : char
  }
  return out
}

/** Bỏ ký tự điều khiển, gom khoảng trắng, cắt độ dài (kèm dấu "…"). */
export function sanitizeText(value: string, maxLength = MAX_TEXT_LENGTH): string {
  const cleaned = replaceControlChars(value).replace(/\s+/g, ' ').trim()
  if (cleaned.length <= maxLength) return cleaned
  return `${cleaned.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`
}

export function normalizeIssueKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const key = raw.trim().toUpperCase()
  if (key.length === 0 || key.length > MAX_ISSUE_KEY_LENGTH) return null
  return ISSUE_KEY_PATTERN.test(key) ? key : null
}

function isEventType(raw: unknown): raw is JiraNotifyEventType {
  return typeof raw === 'string' && (JIRA_NOTIFY_EVENT_TYPES as readonly string[]).includes(raw)
}

function parseEvent(raw: unknown): JiraNotifyEvent | null {
  if (!isPlainObject(raw)) return null
  if (!isEventType(raw.type)) return null
  const issueKey = normalizeIssueKey(raw.issueKey)
  if (!issueKey) return null
  if (typeof raw.issueSummary !== 'string' || typeof raw.message !== 'string') return null
  return {
    type: raw.type,
    issueKey,
    issueSummary: sanitizeText(raw.issueSummary),
    message: sanitizeText(raw.message),
  }
}

/**
 * Validate chặt payload từ renderer. Sai cấu trúc tổng → throw; event lẻ không hợp lệ → bỏ qua.
 */
export function parseJiraNotifyPayload(raw: unknown): JiraNotifyPayload {
  if (!isPlainObject(raw)) throw new Error('Invalid Jira notify payload')
  const { desktopNotifications, dnd, coalesced, summary, events } = raw
  if (typeof desktopNotifications !== 'boolean') throw new Error('Invalid desktopNotifications value')
  if (typeof dnd !== 'boolean') throw new Error('Invalid dnd value')
  if (typeof coalesced !== 'boolean') throw new Error('Invalid coalesced value')
  if (summary !== null && typeof summary !== 'string') throw new Error('Invalid summary value')
  if (!Array.isArray(events)) throw new Error('Invalid events value')

  const parsedEvents: JiraNotifyEvent[] = []
  for (const item of events.slice(0, MAX_RAW_EVENTS_SCANNED)) {
    const parsed = parseEvent(item)
    if (parsed) parsedEvents.push(parsed)
    if (parsedEvents.length >= MAX_NOTIFY_EVENTS) break
  }

  const cleanSummary = typeof summary === 'string' ? sanitizeText(summary) : ''
  return {
    desktopNotifications,
    dnd,
    coalesced,
    summary: cleanSummary.length > 0 ? cleanSummary : null,
    events: parsedEvents,
  }
}

function buildSingleToast(event: JiraNotifyEvent): JiraToast {
  const label = JIRA_EVENT_LABELS[event.type]
  const message = event.message || label
  return {
    title: `${event.issueKey} • ${label}`,
    body: event.issueSummary ? `${message} — ${event.issueSummary}` : message,
    issueKey: event.issueKey,
  }
}

/**
 * Quyết định có bắn toast hay không và nội dung toast.
 * Thứ tự ưu tiên lý do chặn: empty → disabled → dnd → focused → unsupported.
 */
export function decideJiraNotifications(
  payload: JiraNotifyPayload,
  windowState: DesktopWindowState,
  supported: boolean,
): JiraNotifyDecision {
  if (payload.events.length === 0) return { notifications: [], suppressed: 'empty' }
  if (!payload.desktopNotifications) return { notifications: [], suppressed: 'disabled' }
  if (payload.dnd) return { notifications: [], suppressed: 'dnd' }
  // Cửa sổ đang hiện và được focus → UI trong app đã hiển thị banner, không cần toast.
  if (windowState.focused && windowState.visible && !windowState.minimized) {
    return { notifications: [], suppressed: 'focused' }
  }
  if (!supported) return { notifications: [], suppressed: 'unsupported' }

  if (payload.coalesced) {
    const count = payload.events.length
    const distinctKeys = new Set(payload.events.map((event) => event.issueKey))
    const onlyKey = distinctKeys.size === 1 ? [...distinctKeys][0] : null
    return {
      notifications: [
        {
          title: `Jira • ${count} cập nhật`,
          body: payload.summary ?? `Có ${count} cập nhật mới trên Jira`,
          issueKey: onlyKey,
        },
      ],
      suppressed: null,
    }
  }

  return {
    notifications: payload.events.slice(0, MAX_SINGLE_TOASTS).map(buildSingleToast),
    suppressed: null,
  }
}

export type VisibilityRequest = {
  url: string
  body: string
}

/** Request báo trạng thái hiện/ẩn cửa sổ cho embedded server — chỉ loopback 127.0.0.1. */
export function buildVisibilityRequest(port: number, visible: boolean): VisibilityRequest {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid server port')
  }
  if (typeof visible !== 'boolean') throw new Error('Invalid visible value')
  return {
    url: `http://127.0.0.1:${port}/api/sync/jira/visibility`,
    body: JSON.stringify({ visible }),
  }
}
