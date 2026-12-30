// Logic thuần cho Jira Live Sync phía client (không phụ thuộc DOM/React để test bằng node:test).
import type { DesktopJiraNotifyPayload } from './hooks/useDesktopBridge'
import {
  JIRA_SYNC_EVENT_TYPES,
  type JiraSyncConfig,
  type JiraSyncEvent,
  type JiraSyncEventType,
  type JiraSyncEventsPayload,
  type JiraSyncIntervalSec,
  type JiraSyncState,
  type JiraSyncStatus,
} from './types'

/** CustomEvent trên `window` khi Settings lưu cấu hình sync; `detail` là JiraSyncConfig đầy đủ. */
export const JIRA_SYNC_CONFIG_EVENT = 'dev-orchestrator:jira-sync-config'
export const SYNC_STREAM_URL = '/api/events/stream'
export const SSE_EVENT_SYNC_EVENTS = 'jira:sync-events'
export const SSE_EVENT_SYNC_STATUS = 'jira:sync-status'
export const SSE_EVENT_PIPELINE_SNAPSHOT = 'pipeline:snapshot-updated'
export const SSE_EVENT_PIPELINE_ARTIFACT = 'pipeline:artifact-ready'
export const PIPELINE_CUSTOM_EVENT = 'pipeline:event'
/** Throttle phía client khi cửa sổ lấy lại focus (server tự giới hạn thêm 15s). */
export const FOCUS_TRIGGER_THROTTLE_MS = 25_000
export const RECONNECT_BASE_MS = 1_000
export const RECONNECT_MAX_MS = 30_000
export const SILENT_REFRESH_DEBOUNCE_MS = 1_500
export const DESKTOP_NOTIFY_MAX_EVENTS = 20

const MAX_EVENTS = 200
const MAX_ISSUE_KEYS = 500
const MAX_TEXT = 300
const MAX_BANNER_SUMMARY = 160
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/
const SYNC_STATES: readonly JiraSyncState[] = ['stopped', 'idle', 'polling', 'backoff', 'disabled', 'demo', 'missing_pat']
const INTERVALS: readonly JiraSyncIntervalSec[] = [60, 180, 300]

// ---------- Validate dữ liệu từ SSE / API ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clipText(value: unknown, max = MAX_TEXT): string {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function optionalText(value: unknown): string | undefined {
  const text = clipText(value)
  return text ? text : undefined
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function isEventType(value: unknown): value is JiraSyncEventType {
  return typeof value === 'string' && (JIRA_SYNC_EVENT_TYPES as readonly string[]).includes(value)
}

/** Chuẩn hoá issue key (trim + uppercase); `null` nếu không đúng dạng ACME-1042. */
export function normalizeIssueKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const key = value.trim().toUpperCase()
  return key.length <= 64 && ISSUE_KEY_RE.test(key) ? key : null
}

/** Parse chuỗi `data` của một frame SSE; `undefined` khi không phải JSON hợp lệ. */
export function parseSseJson(data: unknown): unknown {
  if (typeof data !== 'string' || data.length === 0 || data.length > 1_000_000) return undefined
  try {
    return JSON.parse(data) as unknown
  } catch {
    return undefined
  }
}

function parseSyncEvent(raw: unknown): JiraSyncEvent | null {
  if (!isRecord(raw) || !isEventType(raw.type)) return null
  const issueKey = normalizeIssueKey(raw.issueKey)
  const message = clipText(raw.message)
  if (!issueKey || !message) return null
  const event: JiraSyncEvent = {
    type: raw.type,
    issueKey,
    issueSummary: clipText(raw.issueSummary),
    message,
    notify: raw.notify === true,
  }
  const fromStatus = optionalText(raw.fromStatus)
  const toStatus = optionalText(raw.toStatus)
  if (fromStatus) event.fromStatus = fromStatus
  if (toStatus) event.toStatus = toStatus
  if (typeof raw.commentCount === 'number' && Number.isInteger(raw.commentCount) && raw.commentCount >= 0) {
    event.commentCount = raw.commentCount
  }
  return event
}

/** Validate chặt payload `jira:sync-events`; bỏ event lỗi, chuẩn hoá & khử trùng issueKeys. */
export function parseSyncEventsPayload(raw: unknown): JiraSyncEventsPayload | null {
  if (!isRecord(raw)) return null
  if (typeof raw.cycleId !== 'number' || !Number.isFinite(raw.cycleId)) return null
  if (typeof raw.at !== 'string' || !raw.at) return null
  const events: JiraSyncEvent[] = []
  if (Array.isArray(raw.events)) {
    for (const item of raw.events.slice(0, MAX_EVENTS)) {
      const event = parseSyncEvent(item)
      if (event) events.push(event)
    }
  }
  const seen = new Set<string>()
  const issueKeys: string[] = []
  const pushKey = (value: unknown) => {
    const key = normalizeIssueKey(value)
    if (!key || seen.has(key) || issueKeys.length >= MAX_ISSUE_KEYS) return
    seen.add(key)
    issueKeys.push(key)
  }
  if (Array.isArray(raw.issueKeys)) {
    for (const item of raw.issueKeys.slice(0, MAX_ISSUE_KEYS * 2)) pushKey(item)
  }
  // Mọi issue có event cũng là issue đã đổi, kể cả khi server quên đưa vào issueKeys.
  for (const event of events) pushKey(event.issueKey)
  const summary = clipText(raw.summary)
  return {
    cycleId: raw.cycleId,
    at: clipText(raw.at, 64),
    events,
    issueKeys,
    coalesced: raw.coalesced === true,
    summary: summary || null,
  }
}

/** Validate `JiraSyncStatus`; chỉ giữ message lỗi đã cắt ngắn (server đã redact). */
export function parseSyncStatus(raw: unknown): JiraSyncStatus | null {
  if (!isRecord(raw)) return null
  const state = raw.state
  if (typeof state !== 'string' || !(SYNC_STATES as readonly string[]).includes(state)) return null
  const intervalSec = finiteNumber(raw.intervalSec, 60)
  let lastError: JiraSyncStatus['lastError'] = null
  if (isRecord(raw.lastError)) {
    const status = raw.lastError.status
    lastError = {
      status: typeof status === 'number' && Number.isFinite(status) ? status : null,
      message: clipText(raw.lastError.message, 200),
    }
  }
  return {
    state: state as JiraSyncState,
    enabled: raw.enabled === true,
    visible: raw.visible !== false,
    intervalSec,
    effectiveIntervalSec: finiteNumber(raw.effectiveIntervalSec, intervalSec),
    baselineReady: raw.baselineReady === true,
    trackedIssues: Math.max(0, finiteNumber(raw.trackedIssues, 0)),
    lastSuccessAt: typeof raw.lastSuccessAt === 'string' ? clipText(raw.lastSuccessAt, 64) || null : null,
    nextPollAt: typeof raw.nextPollAt === 'string' ? clipText(raw.nextPollAt, 64) || null : null,
    consecutiveFailures: Math.max(0, finiteNumber(raw.consecutiveFailures, 0)),
    lastError,
  }
}

/** Validate `JiraSyncConfig` (vd. `detail` của CustomEvent từ Settings). */
export function parseSyncConfig(raw: unknown): JiraSyncConfig | null {
  if (!isRecord(raw)) return null
  if (typeof raw.enabled !== 'boolean' || typeof raw.desktopNotifications !== 'boolean' || typeof raw.dnd !== 'boolean') return null
  if (typeof raw.intervalSec !== 'number' || !(INTERVALS as readonly number[]).includes(raw.intervalSec)) return null
  if (!Array.isArray(raw.notifyEventTypes)) return null
  const notifyEventTypes = JIRA_SYNC_EVENT_TYPES.filter((type) => (raw.notifyEventTypes as unknown[]).includes(type))
  return {
    schemaVersion: finiteNumber(raw.schemaVersion, 1),
    enabled: raw.enabled,
    intervalSec: raw.intervalSec as JiraSyncIntervalSec,
    desktopNotifications: raw.desktopNotifications,
    dnd: raw.dnd,
    notifyEventTypes,
  }
}

// ---------- Demo Mode / trạng thái ----------

export function isDemoStatus(status: Pick<JiraSyncStatus, 'state'> | null | undefined): boolean {
  return status?.state === 'demo'
}

/** Có nên gọi `POST /api/sync/jira/trigger` không (bỏ qua ở Demo Mode, khi tắt sync hoặc thiếu PAT). */
export function shouldSkipTrigger(
  status: Pick<JiraSyncStatus, 'state'> | null,
  config: Pick<JiraSyncConfig, 'enabled'> | null,
): boolean {
  if (config && !config.enabled) return true
  if (!status) return false
  return status.state === 'demo' || status.state === 'disabled' || status.state === 'missing_pat' || status.state === 'stopped'
}

export type LiveSyncConnectionState = 'connecting' | 'open' | 'reconnecting' | 'demo'

/** Ở Demo Mode luôn báo `demo` để UI không hiện lỗi kết nối giả. */
export function resolveConnectionState(raw: LiveSyncConnectionState, demo: boolean): LiveSyncConnectionState {
  return demo ? 'demo' : raw
}

// ---------- Throttle focus & khử trùng visibility ----------

export function shouldTriggerOnFocus(lastAt: number | null, now: number, throttleMs = FOCUS_TRIGGER_THROTTLE_MS): boolean {
  return lastAt === null || now - lastAt >= throttleMs || now < lastAt
}

export type FocusTriggerGate = {
  /** `true` nếu được phép trigger tại `now` (và ghi nhận lần trigger). */
  tryAcquire: (now: number) => boolean
  /** Chặn trigger tới `until` (vd. theo `retryAfterSec` server trả về). */
  blockUntil: (until: number) => void
}

export function createFocusTriggerGate(throttleMs = FOCUS_TRIGGER_THROTTLE_MS): FocusTriggerGate {
  let lastAt: number | null = null
  let blockedUntil = 0
  return {
    tryAcquire(now) {
      if (now < blockedUntil) return false
      if (!shouldTriggerOnFocus(lastAt, now, throttleMs)) return false
      lastAt = now
      return true
    },
    blockUntil(until) {
      if (Number.isFinite(until)) blockedUntil = Math.max(blockedUntil, until)
    },
  }
}

export type VisibilityTracker = {
  /** `true` nếu cần POST giá trị này (khác lần gửi trước). */
  next: (visible: boolean) => boolean
  /** Gửi thất bại: quên giá trị để lần sau gửi lại. */
  fail: (visible: boolean) => void
}

export function createVisibilityTracker(): VisibilityTracker {
  let last: boolean | null = null
  return {
    next(visible) {
      if (last === visible) return false
      last = visible
      return true
    },
    fail(visible) {
      if (last === visible) last = null
    },
  }
}

// ---------- Kết nối EventSource ----------

/** Backoff 1s, 2s, 4s… tối đa 30s. `attempt` bắt đầu từ 0. */
export function reconnectDelayMs(attempt: number): number {
  const safe = Math.max(0, Math.min(30, Math.floor(attempt)))
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** safe)
}

export type SseMessageLike = { data?: unknown }
export type EventSourceLike = {
  readonly readyState: number
  addEventListener: (type: string, listener: (event: SseMessageLike) => void) => void
  removeEventListener: (type: string, listener: (event: SseMessageLike) => void) => void
  close: () => void
}
export type TimerApi = {
  setTimeout: (callback: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
}

export type LiveSyncConnectionOptions = {
  url?: string
  createEventSource: (url: string) => EventSourceLike
  timers: TimerApi
  onSyncEvents: (payload: JiraSyncEventsPayload) => void
  onPipelineEvent?: (type: typeof SSE_EVENT_PIPELINE_SNAPSHOT | typeof SSE_EVENT_PIPELINE_ARTIFACT, data: unknown) => void
  onStatus: (status: JiraSyncStatus) => void
  onConnectionChange: (state: LiveSyncConnectionState) => void
}

export type LiveSyncConnection = {
  connect: () => void
  /** Đóng hẳn: huỷ timer reconnect, gỡ listener; sau đó không callback nào được gọi nữa. */
  close: () => void
}

const EVENT_SOURCE_CLOSED = 2

export function createLiveSyncConnection(options: LiveSyncConnectionOptions): LiveSyncConnection {
  const url = options.url ?? SYNC_STREAM_URL
  let source: EventSourceLike | null = null
  let detach: (() => void) | null = null
  let timer: unknown = null
  let hasTimer = false
  let attempt = 0
  let closed = false
  let demo = false
  let rawState: LiveSyncConnectionState = 'connecting'
  let lastState: LiveSyncConnectionState | null = null

  const emitState = (raw: LiveSyncConnectionState) => {
    if (closed) return
    rawState = raw
    const next = resolveConnectionState(raw, demo)
    if (next === lastState) return
    lastState = next
    options.onConnectionChange(next)
  }

  const clearTimer = () => {
    if (!hasTimer) return
    options.timers.clearTimeout(timer)
    hasTimer = false
    timer = null
  }

  const teardownSource = () => {
    detach?.()
    detach = null
    if (source) {
      try {
        source.close()
      } catch {
        // EventSource đã đóng.
      }
    }
    source = null
  }

  const scheduleReconnect = () => {
    if (closed || hasTimer) return
    const delay = reconnectDelayMs(attempt)
    attempt += 1
    hasTimer = true
    timer = options.timers.setTimeout(() => {
      hasTimer = false
      timer = null
      open()
    }, delay)
  }

  function open() {
    if (closed || source) return
    let es: EventSourceLike
    try {
      es = options.createEventSource(url)
    } catch {
      emitState('reconnecting')
      scheduleReconnect()
      return
    }
    source = es
    const isCurrent = () => !closed && source === es

    const onOpen = () => {
      if (!isCurrent()) return
      attempt = 0
      emitState('open')
    }
    const onError = () => {
      if (!isCurrent()) return
      if (es.readyState === EVENT_SOURCE_CLOSED) {
        // Lỗi HTTP / sai content-type: trình duyệt không tự nối lại, tự tạo EventSource mới theo backoff.
        teardownSource()
        emitState('reconnecting')
        scheduleReconnect()
        return
      }
      // Lỗi mạng: EventSource tự nối lại (retry: 5000 từ server).
      emitState('reconnecting')
    }
    const onSyncEvents = (event: SseMessageLike) => {
      if (!isCurrent()) return
      const payload = parseSyncEventsPayload(parseSseJson(event.data))
      if (payload) options.onSyncEvents(payload)
    }
    const onStatus = (event: SseMessageLike) => {
      if (!isCurrent()) return
      const status = parseSyncStatus(parseSseJson(event.data))
      if (!status) return
      demo = isDemoStatus(status)
      options.onStatus(status)
      if (!isCurrent()) return
      // Nhận được frame nghĩa là stream đang mở.
      emitState(rawState === 'reconnecting' || rawState === 'connecting' ? 'open' : rawState)
    }

    const onPipelineSnapshot = (event: SseMessageLike) => {
      if (!isCurrent()) return
      options.onPipelineEvent?.(SSE_EVENT_PIPELINE_SNAPSHOT, parseSseJson(event.data))
    }
    const onPipelineArtifact = (event: SseMessageLike) => {
      if (!isCurrent()) return
      options.onPipelineEvent?.(SSE_EVENT_PIPELINE_ARTIFACT, parseSseJson(event.data))
    }

    es.addEventListener('open', onOpen)
    es.addEventListener('error', onError)
    es.addEventListener(SSE_EVENT_SYNC_EVENTS, onSyncEvents)
    es.addEventListener(SSE_EVENT_SYNC_STATUS, onStatus)
    es.addEventListener(SSE_EVENT_PIPELINE_SNAPSHOT, onPipelineSnapshot)
    es.addEventListener(SSE_EVENT_PIPELINE_ARTIFACT, onPipelineArtifact)
    detach = () => {
      es.removeEventListener('open', onOpen)
      es.removeEventListener('error', onError)
      es.removeEventListener(SSE_EVENT_SYNC_EVENTS, onSyncEvents)
      es.removeEventListener(SSE_EVENT_SYNC_STATUS, onStatus)
      es.removeEventListener(SSE_EVENT_PIPELINE_SNAPSHOT, onPipelineSnapshot)
      es.removeEventListener(SSE_EVENT_PIPELINE_ARTIFACT, onPipelineArtifact)
    }
  }

  return {
    connect() {
      if (closed || source || hasTimer) return
      emitState('connecting')
      open()
    },
    close() {
      if (closed) return
      closed = true
      clearTimer()
      teardownSource()
    },
  }
}

// ---------- Banner cho task đang mở ----------

export type OpenIssueBanner = {
  issueKey: string
  text: string
  cycleId: number
}

export const BANNER_NEUTRAL_SUMMARY = 'có thay đổi mới'

export function buildIssueChangeSummary(payload: Pick<JiraSyncEventsPayload, 'events'>, issueKey: string): string {
  const parts: string[] = []
  for (const event of payload.events) {
    if (event.issueKey !== issueKey) continue
    if (!parts.includes(event.message)) parts.push(event.message)
  }
  if (parts.length === 0) return BANNER_NEUTRAL_SUMMARY
  const shown = parts.slice(0, 3).join(' · ')
  const extra = parts.length > 3 ? ` · +${parts.length - 3}` : ''
  return clipText(`${shown}${extra}`, MAX_BANNER_SUMMARY)
}

export function formatBannerText(issueKey: string, summary: string): string {
  return `${issueKey} vừa cập nhật trên Jira (${summary})`
}

/**
 * Tính banner cho task đang mở. Chỉ trả dữ liệu hiển thị — không bao giờ tự tải lại context;
 * người dùng phải bấm "Tải lại" để giữ nguyên draft đang nhập.
 * - Người dùng đã mở task khác / đóng task: bỏ banner cũ.
 * - Task đang mở có trong `payload.issueKeys`: banner mới với tóm tắt từ các event của task đó.
 */
export function computeOpenIssueBanner(
  prev: OpenIssueBanner | null,
  payload: JiraSyncEventsPayload | null,
  openIssueKey: string | null | undefined,
): OpenIssueBanner | null {
  const openKey = normalizeIssueKey(openIssueKey)
  if (!openKey) return null
  const base = prev && prev.issueKey === openKey ? prev : null
  if (!payload || !payload.issueKeys.includes(openKey)) return base
  const summary = buildIssueChangeSummary(payload, openKey)
  // Lần đổi mới không có event (vd. do chính mình sửa) thì giữ tóm tắt cụ thể hơn của banner trước.
  if (summary === BANNER_NEUTRAL_SUMMARY && base) return { ...base, cycleId: payload.cycleId }
  return { issueKey: openKey, text: formatBannerText(openKey, summary), cycleId: payload.cycleId }
}

// ---------- Payload thông báo desktop ----------

export type DesktopNotifyConfig = Pick<JiraSyncConfig, 'desktopNotifications' | 'dnd' | 'notifyEventTypes'>

/** Chỉ lấy event `notify === true` (và đúng loại user chọn), tối đa 20; `null` khi không có gì để báo. */
export function toDesktopNotifyPayload(
  payload: JiraSyncEventsPayload,
  config: DesktopNotifyConfig | null,
): DesktopJiraNotifyPayload | null {
  if (!config) return null
  const allowed = new Set<JiraSyncEventType>(config.notifyEventTypes)
  const serverNotifiable = payload.events.filter((event) => event.notify)
  const notifiable = serverNotifiable.filter((event) => allowed.has(event.type))
  if (notifiable.length === 0) return null
  // Config phía client mới hơn (vừa bỏ chọn loại sự kiện) thì tự tính lại cờ gộp & câu tóm tắt.
  const filteredLocally = notifiable.length !== serverNotifiable.length
  const coalesced = filteredLocally ? notifiable.length > 3 : payload.coalesced || notifiable.length > 3
  const fallbackSummary = coalesced ? `Có ${notifiable.length} cập nhật mới trên Jira` : null
  const summary = filteredLocally ? fallbackSummary : payload.summary ?? fallbackSummary
  return {
    desktopNotifications: config.desktopNotifications,
    dnd: config.dnd,
    coalesced,
    summary,
    events: notifiable.slice(0, DESKTOP_NOTIFY_MAX_EVENTS).map((event) => ({
      type: event.type,
      issueKey: event.issueKey,
      issueSummary: clipText(event.issueSummary, 200),
      message: clipText(event.message, 200),
    })),
  }
}

// ---------- Làm mới ngầm inbox ----------

/** Gộp nhiều lần gọi `schedule()` trong `delayMs` thành một lần `run()`. */
export function createRefreshCoalescer(timers: TimerApi, delayMs: number, run: () => void) {
  let handle: unknown = null
  let pending = false
  return {
    schedule() {
      if (pending) return
      pending = true
      handle = timers.setTimeout(() => {
        pending = false
        handle = null
        run()
      }, delayMs)
    },
    cancel() {
      if (!pending) return
      timers.clearTimeout(handle)
      pending = false
      handle = null
    },
    isPending: () => pending,
  }
}

/** Danh sách inbox mới nhưng giữ lại task đang mở nếu nó biến khỏi kết quả (tránh nhảy lựa chọn). */
export function mergeSilentInbox<T extends { key: string }>(current: T[], next: T[], openKey: string | null): T[] {
  if (!openKey || next.some((item) => item.key === openKey)) return next
  const kept = current.find((item) => item.key === openKey)
  return kept ? [kept, ...next] : next
}
