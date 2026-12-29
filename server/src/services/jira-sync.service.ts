import crypto from 'node:crypto'
import { getConfig, ISSUE_KEY_RE } from '../config'
import { recordDiagnosticLog } from '../utils/diagnostics'
import { ApiError, createPatClient, redactSecrets } from '../utils/http'
import { SchemaVersionTooNewError } from '../utils/storage-guard'
import { eventHub, type ServerEventName } from './event-hub'
import { appendJiraNotifications } from './jira-notifications.service'
import {
  defaultJiraSyncConfig,
  readJiraSyncConfig,
  type JiraSyncConfig,
  type JiraSyncEventType,
} from './jira-sync-config.service'
import { resolveEffectiveStgFreeze, type LiveHotfixTicket } from '../utils/hotfix-rules'
import { readWorkflowPolicy } from './workflow-policy.service'

// ---------------------------------------------------------------------------
// Hằng số
// ---------------------------------------------------------------------------

export const SYNC_FIELDS = 'summary,status,assignee,priority,updated,comment'
export const CLOCK_SKEW_BUFFER_MS = 60_000
export const MAX_BACKOFF_SEC = 600
export const HIDDEN_MIN_INTERVAL_SEC = 180
export const HIDDEN_MAX_INTERVAL_SEC = 300
export const TRIGGER_THROTTLE_MS = 15_000
export const COALESCE_THRESHOLD = 3
export const LOCAL_MUTATION_TTL_MS = 15 * 60_000
const PAGE_SIZE = 50
const BASELINE_MAX_PAGES = 6
const DELTA_MAX_PAGES = 4
const MAX_TRACKED_ISSUES = 2000

// ---------------------------------------------------------------------------
// Kiểu dữ liệu
// ---------------------------------------------------------------------------

type JiraUserRef = {
  name?: string
  key?: string
  accountId?: string
  emailAddress?: string
  displayName?: string
} | null

export type RawSyncIssue = {
  key?: string
  fields?: {
    summary?: string
    status?: { name?: string } | null
    assignee?: JiraUserRef
    priority?: { name?: string } | null
    updated?: string
    comment?: {
      total?: number
      comments?: Array<{ author?: JiraUserRef; created?: string }>
    } | null
  }
}

export type IssueSnapshot = {
  status: string
  updated: string
  commentCount: number
  assignee: string | null
  summary: string
}

export type JiraIdentity = { ids: string[] }

export type JiraAuth = { baseUrl: string; pat: string; allowSelfSignedSsl: boolean }

export type JiraSyncEvent = {
  type: JiraSyncEventType
  issueKey: string
  issueSummary: string
  message: string
  fromStatus?: string
  toStatus?: string
  commentCount?: number
  /** `true` khi loại sự kiện nằm trong `notifyEventTypes` của người dùng. */
  notify: boolean
}

export type JiraSyncEventsPayload = {
  cycleId: number
  at: string
  events: JiraSyncEvent[]
  /** Mọi issue có thay đổi trong chu kỳ (kể cả thay đổi do chính người dùng) để UI làm mới ngầm. */
  issueKeys: string[]
  coalesced: boolean
  summary: string | null
}

export type JiraSyncState = 'stopped' | 'idle' | 'polling' | 'backoff' | 'disabled' | 'demo' | 'missing_pat'

export type JiraSyncStatus = {
  state: JiraSyncState
  enabled: boolean
  visible: boolean
  intervalSec: number
  effectiveIntervalSec: number
  baselineReady: boolean
  trackedIssues: number
  lastSuccessAt: string | null
  nextPollAt: string | null
  consecutiveFailures: number
  lastError: { status: number | null; message: string } | null
}

export type TriggerResult = {
  accepted: boolean
  reason?: 'stopped' | 'in_flight' | 'throttled' | 'rate_limited'
  retryAfterSec?: number
  status: JiraSyncStatus
}

/** Thao tác ghi Jira mà người dùng vừa làm qua app, dùng để không tự báo lại. */
export type LocalMutationChange = {
  /** Tên trạng thái đích nếu biết; `null` = có chuyển trạng thái nhưng không rõ đích. */
  status?: string | null
  /** Số comment người dùng vừa gửi. */
  commentsAdded?: number
  /** Người dùng vừa đổi assignee. */
  assignee?: boolean
  /** Thao tác chỉ làm đổi `updated` (worklog, estimate...). */
  touched?: boolean
}

type PendingMutation = {
  at: number
  statusChanged: boolean
  statusTargets: string[]
  commentsAdded: number
  assignee: boolean
}

export type JiraSyncDeps = {
  now: () => number
  isDemoMode: () => boolean
  /** `null` khi chưa cấu hình JIRA_PAT. */
  getJiraAuth: () => JiraAuth | null
  readConfig: () => Promise<JiraSyncConfig>
  fetchMyself: (auth: JiraAuth) => Promise<JiraIdentity>
  searchIssues: (auth: JiraAuth, jql: string, options: { maxPages: number }) => Promise<{ issues: RawSyncIssue[]; truncated: boolean }>
  recordNotifications: (events: JiraSyncEvent[], at: string) => Promise<void>
  publish: (event: ServerEventName, data: unknown) => void
  log: (level: 'info' | 'warn' | 'error', message: string) => void
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
}

// ---------------------------------------------------------------------------
// Lỗi HTTP an toàn (không mang URL, header hay PAT)
// ---------------------------------------------------------------------------

export class JiraSyncHttpError extends Error {
  status: number | null
  retryAfterSec: number | null

  constructor(status: number | null, message: string, retryAfterSec: number | null = null) {
    super(message)
    this.name = 'JiraSyncHttpError'
    this.status = status
    this.retryAfterSec = retryAfterSec
  }
}

function safeHttpMessage(status: number | null, code?: string): string {
  if (status === 429) return 'Jira giới hạn tần suất (429 Too Many Requests)'
  if (status === 401) return 'PAT không hợp lệ hoặc đã hết hạn'
  if (status === 403) return 'PAT không đủ quyền'
  if (status != null && status >= 500) return `Jira lỗi máy chủ (${status})`
  if (status != null && status >= 400) return `Jira trả lỗi ${status}`
  if (code === 'ECONNREFUSED') return 'Không kết nối được máy chủ Jira (ECONNREFUSED)'
  if (code === 'ENOTFOUND') return 'Không phân giải được host Jira'
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED') return 'Hết thời gian chờ kết nối Jira'
  if (code === 'ECONNRESET') return 'Kết nối Jira bị ngắt (ECONNRESET)'
  if (code && /CERT|UNABLE_TO_VERIFY|SELF_SIGNED/i.test(code)) return 'Lỗi chứng chỉ SSL khi gọi Jira'
  return 'Lỗi mạng khi gọi Jira'
}

export function parseRetryAfterSec(raw: unknown, nowMs: number): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).trim()
  if (!text) return null
  if (/^\d+$/.test(text)) return Number.parseInt(text, 10)
  const at = Date.parse(text)
  if (Number.isNaN(at)) return null
  return Math.max(0, Math.ceil((at - nowMs) / 1000))
}

async function jiraGet<T>(auth: JiraAuth, url: string, params?: Record<string, unknown>): Promise<T> {
  const client = createPatClient(auth.baseUrl, auth.pat, auth.allowSelfSignedSsl)
  let res
  try {
    res = await client.get<T>(url, params ? { params } : undefined)
  } catch (error) {
    const err = error as { code?: string; response?: { status?: number; headers?: Record<string, unknown> } }
    const status = err.response?.status ?? null
    throw new JiraSyncHttpError(status, safeHttpMessage(status, err.code), parseRetryAfterSec(err.response?.headers?.['retry-after'], Date.now()))
  }
  if (res.status >= 400) {
    const headers = (res.headers ?? {}) as Record<string, unknown>
    throw new JiraSyncHttpError(res.status, safeHttpMessage(res.status), parseRetryAfterSec(headers['retry-after'], Date.now()))
  }
  if (typeof res.data === 'string' && /<html|<!doctype/i.test(res.data)) {
    throw new JiraSyncHttpError(502, 'Jira trả về trang HTML thay vì JSON')
  }
  if (!res.data || typeof res.data !== 'object') {
    throw new JiraSyncHttpError(502, 'Phản hồi Jira không hợp lệ')
  }
  return res.data
}

async function defaultFetchMyself(auth: JiraAuth): Promise<JiraIdentity> {
  const me = await jiraGet<NonNullable<JiraUserRef>>(auth, '/rest/api/2/myself')
  return { ids: identityIds(me) }
}

async function defaultSearchIssues(
  auth: JiraAuth,
  jql: string,
  options: { maxPages: number },
): Promise<{ issues: RawSyncIssue[]; truncated: boolean }> {
  const issues: RawSyncIssue[] = []
  let startAt = 0
  for (let page = 0; page < options.maxPages; page += 1) {
    const data = await jiraGet<{ issues?: RawSyncIssue[]; total?: number }>(auth, '/rest/api/2/search', {
      jql,
      fields: SYNC_FIELDS,
      startAt,
      maxResults: PAGE_SIZE,
    })
    const batch = Array.isArray(data.issues) ? data.issues : []
    issues.push(...batch)
    startAt += batch.length
    const total = typeof data.total === 'number' ? data.total : startAt
    if (batch.length === 0 || startAt >= total) return { issues, truncated: false }
  }
  return { issues, truncated: true }
}

// ---------------------------------------------------------------------------
// Hàm thuần (export để test)
// ---------------------------------------------------------------------------

function identityIds(user: JiraUserRef | undefined): string[] {
  if (!user) return []
  return [user.name, user.key, user.accountId, user.emailAddress]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim().toLowerCase())
}

function primaryIdentity(user: JiraUserRef | undefined): string | null {
  return identityIds(user)[0] ?? (user?.displayName?.trim().toLowerCase() || null)
}

function isMe(assignee: string | null, me: JiraIdentity): boolean {
  return Boolean(assignee && me.ids.includes(assignee))
}

export function toSnapshot(issue: RawSyncIssue): IssueSnapshot {
  const fields = issue.fields ?? {}
  const comment = fields.comment
  const commentCount =
    typeof comment?.total === 'number' ? comment.total : Array.isArray(comment?.comments) ? comment.comments.length : 0
  return {
    status: fields.status?.name ?? '',
    updated: fields.updated ?? '',
    commentCount,
    assignee: primaryIdentity(fields.assignee),
    summary: fields.summary ?? '',
  }
}

/**
 * Mốc delta dạng tương đối của JQL (`-Nm`), làm tròn lên theo phút.
 * Jira hiểu ngày tuyệt đối theo múi giờ hồ sơ người dùng (không biết trước), còn mốc tương đối thì không phụ thuộc múi giờ.
 * Lấy dư vài chục giây không sao vì diff snapshot là idempotent.
 */
export function relativeJqlSince(sinceMs: number, nowMs: number): string {
  return `-${Math.max(1, Math.ceil((nowMs - sinceMs) / 60_000))}m`
}

export function buildDeltaJql(bufferTimestamp: string): string {
  return `(assignee = currentUser() OR watcher = currentUser()) AND updated >= "${bufferTimestamp}" ORDER BY updated DESC`
}

export function buildAssignedSinceJql(keys: string[], bufferTimestamp: string): string {
  const safeKeys = keys.filter((key) => ISSUE_KEY_RE.test(key))
  return `key in (${safeKeys.join(',')}) AND assignee CHANGED TO currentUser() AFTER "${bufferTimestamp}"`
}

export function buildBaselineJql(): string {
  return '(assignee = currentUser() OR watcher = currentUser()) AND (updated >= -30d OR (assignee = currentUser() AND statusCategory != Done)) ORDER BY updated DESC'
}

export function effectiveIntervalSec(intervalSec: number, visible: boolean): number {
  if (visible) return intervalSec
  return Math.min(HIDDEN_MAX_INTERVAL_SEC, Math.max(intervalSec * 3, HIDDEN_MIN_INTERVAL_SEC))
}

/** Exponential backoff theo nhịp hiện tại, tối đa 10 phút; tôn trọng `Retry-After` (cũng tối đa 10 phút). */
export function computeBackoffMs(consecutiveFailures: number, baseSec: number, retryAfterSec: number | null): number {
  const exponential = Math.min(MAX_BACKOFF_SEC, baseSec * 2 ** Math.max(1, consecutiveFailures))
  const retryAfter = Math.min(MAX_BACKOFF_SEC, Math.max(0, retryAfterSec ?? 0))
  return Math.max(exponential, retryAfter) * 1000
}

export function detectIssueEvents(input: {
  issue: RawSyncIssue
  prev: IssueSnapshot | undefined
  cur: IssueSnapshot
  me: JiraIdentity
  mutation: PendingMutation | undefined
  /** Chỉ dùng khi chưa có snapshot: Jira xác nhận assignee vừa đổi sang mình trong khoảng delta. */
  assignedRecently?: boolean
}): JiraSyncEvent[] {
  const { issue, prev, cur, me, mutation } = input
  const issueKey = String(issue.key ?? '').toUpperCase()
  const base = { issueKey, issueSummary: cur.summary, notify: false }
  const events: JiraSyncEvent[] = []

  if (!prev) {
    if (isMe(cur.assignee, me) && input.assignedRecently && !mutation?.assignee) {
      events.push({ ...base, type: 'assigned_to_me', message: 'Bạn vừa được giao task' })
    } else if (!mutation) {
      events.push({ ...base, type: 'issue_updated', message: 'Task vừa được cập nhật' })
    }
    return events
  }

  if (prev.updated === cur.updated && prev.status === cur.status && prev.commentCount === cur.commentCount && prev.assignee === cur.assignee && prev.summary === cur.summary) {
    return events
  }

  if (prev.status !== cur.status) {
    const ownTransition =
      mutation?.statusChanged &&
      (mutation.statusTargets.length === 0 || mutation.statusTargets.includes(cur.status.trim().toLowerCase()))
    if (!ownTransition) {
      events.push({
        ...base,
        type: 'status_changed',
        message: `${prev.status || '?'} -> ${cur.status || '?'}`,
        fromStatus: prev.status,
        toStatus: cur.status,
      })
    }
  }

  if (isMe(cur.assignee, me) && !isMe(prev.assignee, me) && !mutation?.assignee) {
    events.push({ ...base, type: 'assigned_to_me', message: 'Bạn vừa được giao task' })
  }

  let selfComments = 0
  const delta = cur.commentCount - prev.commentCount
  if (delta > 0) {
    const list = issue.fields?.comment?.comments ?? []
    let fromOthers: number
    if (list.length > 0 && list.length >= cur.commentCount) {
      // Danh sách comment đầy đủ: lọc theo tác giả, comment của chính mình không tính.
      fromOthers = list.slice(-delta).filter((item) => !identityIds(item.author).some((id) => me.ids.includes(id))).length
    } else {
      fromOthers = Math.max(0, delta - (mutation?.commentsAdded ?? 0))
    }
    selfComments = delta - fromOthers
    if (fromOthers > 0) {
      events.push({
        ...base,
        type: 'comment_added',
        message: fromOthers === 1 ? 'Có 1 bình luận mới' : `Có ${fromOthers} bình luận mới`,
        commentCount: fromOthers,
      })
    }
  }

  const summaryChanged = prev.summary !== cur.summary
  const updatedOnly = prev.updated !== cur.updated && events.length === 0 && !mutation && selfComments === 0
  if (summaryChanged || updatedOnly) {
    events.push({ ...base, type: 'issue_updated', message: summaryChanged ? 'Tiêu đề task đã đổi' : 'Task vừa được cập nhật' })
  }

  return events
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

function authFingerprint(auth: JiraAuth): string {
  return crypto.createHash('sha256').update(`${auth.baseUrl}\n${auth.pat}`).digest('hex')
}

function defaultDeps(): JiraSyncDeps {
  return {
    now: () => Date.now(),
    isDemoMode: () => process.env.DEV_ORCHESTRATOR_DEMO_MODE === 'true',
    getJiraAuth: () => {
      const config = getConfig()
      if (!config.jiraPat) return null
      return { baseUrl: config.jiraBaseUrl, pat: config.jiraPat, allowSelfSignedSsl: config.allowSelfSignedSsl }
    },
    readConfig: readJiraSyncConfig,
    fetchMyself: defaultFetchMyself,
    searchIssues: defaultSearchIssues,
    recordNotifications: async (events, at) => {
      await appendJiraNotifications(events, at)
    },
    publish: (event, data) => eventHub.publish(event, data),
    log: (level, message) => {
      recordDiagnosticLog(level, 'jira-sync', message)
    },
    setTimer: (fn, ms) => {
      const handle = setTimeout(fn, ms)
      if (typeof handle.unref === 'function') handle.unref()
      return handle
    },
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
  }
}

export class JiraSyncService {
  private readonly deps: JiraSyncDeps
  private started = false
  private timer: unknown = null
  private inFlight: Promise<void> | null = null
  private config: JiraSyncConfig = defaultJiraSyncConfig()
  private visible = true
  private state: JiraSyncState = 'stopped'
  private snapshots = new Map<string, IssueSnapshot>()
  private baselineReady = false
  private me: JiraIdentity | null = null
  private fingerprint: string | null = null
  private lastSyncStartedAt: number | null = null
  private lastSuccessAt: number | null = null
  private lastCycleEndedAt: number | null = null
  private nextPollAt: number | null = null
  private consecutiveFailures = 0
  private lastError: { status: number | null; message: string; retryAfterSec: number | null } | null = null
  private lastTriggerAt: number | null = null
  private cycleId = 0
  private readonly mutations = new Map<string, PendingMutation>()

  constructor(deps: Partial<JiraSyncDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps }
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.state = 'idle'
    this.schedule(0)
  }

  stop(): void {
    this.started = false
    this.clearScheduled()
    this.state = 'stopped'
    this.nextPollAt = null
  }

  isStarted(): boolean {
    return this.started
  }

  /** Chờ chu kỳ poll đang chạy (nếu có) kết thúc. */
  async waitForIdle(): Promise<void> {
    while (this.inFlight) await this.inFlight
  }

  getStatus(): JiraSyncStatus {
    return {
      state: this.state,
      enabled: this.config.enabled,
      visible: this.visible,
      intervalSec: this.config.intervalSec,
      effectiveIntervalSec: effectiveIntervalSec(this.config.intervalSec, this.visible),
      baselineReady: this.baselineReady,
      trackedIssues: this.snapshots.size,
      lastSuccessAt: this.lastSuccessAt == null ? null : new Date(this.lastSuccessAt).toISOString(),
      nextPollAt: this.nextPollAt == null ? null : new Date(this.nextPollAt).toISOString(),
      consecutiveFailures: this.consecutiveFailures,
      lastError: this.lastError ? { status: this.lastError.status, message: this.lastError.message } : null,
    }
  }

  /** Đọc nhanh snapshot Jira đã lưu trong RAM (0 JQL dư) cho Live Task Radar. */
  getIssueSnapshot(issueKeyRaw: string): {
    key: string
    summary: string
    status: string
    statusCategory: string | null
    updated: string | null
  } | null {
    const key = issueKeyRaw.trim().toUpperCase()
    const snap = this.snapshots.get(key)
    if (!snap) return null
    return {
      key,
      summary: snap.summary,
      status: snap.status,
      statusCategory: null,
      updated: snap.updated,
    }
  }

  /** Poll ngay (nút làm mới / cửa sổ lấy lại focus), có throttle chống spam. */
  trigger(): TriggerResult {
    const now = this.deps.now()
    if (!this.started) return { accepted: false, reason: 'stopped', status: this.getStatus() }
    if (this.inFlight) return { accepted: false, reason: 'in_flight', status: this.getStatus() }
    if (this.lastTriggerAt != null && now - this.lastTriggerAt < TRIGGER_THROTTLE_MS) {
      return {
        accepted: false,
        reason: 'throttled',
        retryAfterSec: Math.ceil((TRIGGER_THROTTLE_MS - (now - this.lastTriggerAt)) / 1000),
        status: this.getStatus(),
      }
    }
    if (this.consecutiveFailures > 0 && this.lastError?.status === 429 && this.nextPollAt != null && this.nextPollAt > now) {
      return {
        accepted: false,
        reason: 'rate_limited',
        retryAfterSec: Math.ceil((this.nextPollAt - now) / 1000),
        status: this.getStatus(),
      }
    }
    this.lastTriggerAt = now
    this.clearScheduled()
    void this.runCycle()
    return { accepted: true, status: this.getStatus() }
  }

  /** App hiện/ẩn (System Tray): đổi giữa nhịp chủ động và nhịp nền. */
  setVisibility(visible: boolean): JiraSyncStatus {
    if (this.visible === visible) return this.getStatus()
    this.visible = visible
    if (this.started && !this.inFlight && this.consecutiveFailures === 0) {
      const intervalMs = effectiveIntervalSec(this.config.intervalSec, visible) * 1000
      const since = this.lastCycleEndedAt ?? this.deps.now()
      this.schedule(Math.max(0, since + intervalMs - this.deps.now()))
    }
    this.publishStatus()
    return this.getStatus()
  }

  /** Gọi sau khi lưu cấu hình để áp dụng ngay (trừ khi đang backoff). */
  reconfigure(config: JiraSyncConfig): JiraSyncStatus {
    const wasPaused = this.state === 'disabled'
    this.config = config
    if (this.started && !this.inFlight && this.consecutiveFailures === 0) {
      if (wasPaused && config.enabled) {
        this.schedule(0)
      } else {
        const intervalMs = effectiveIntervalSec(config.intervalSec, this.visible) * 1000
        const since = this.lastCycleEndedAt ?? this.deps.now()
        this.schedule(Math.max(0, since + intervalMs - this.deps.now()))
      }
    }
    this.publishStatus()
    return this.getStatus()
  }

  recordLocalMutation(rawKey: string, change: LocalMutationChange = {}): void {
    const key = rawKey.trim().toUpperCase()
    if (!key) return
    const existing = this.mutations.get(key)
    const next: PendingMutation = existing ?? { at: 0, statusChanged: false, statusTargets: [], commentsAdded: 0, assignee: false }
    next.at = this.deps.now()
    if (change.status !== undefined) {
      next.statusChanged = true
      if (typeof change.status === 'string' && change.status.trim()) next.statusTargets.push(change.status.trim().toLowerCase())
    }
    next.commentsAdded += Math.max(0, Math.floor(change.commentsAdded ?? 0))
    next.assignee = next.assignee || Boolean(change.assignee)
    this.mutations.set(key, next)
  }

  /** Chạy một chu kỳ poll; luôn tự lên lịch chu kỳ kế tiếp khi service đang chạy. */
  runCycle(): Promise<void> {
    if (this.inFlight) return this.inFlight
    const run = this.cycle().finally(() => {
      this.inFlight = null
    })
    this.inFlight = run
    return run
  }

  private async cycle(): Promise<void> {
    let nextDelayMs: number
    try {
      nextDelayMs = await this.poll()
    } catch (error) {
      this.consecutiveFailures += 1
      this.lastError = this.toSafeError(error)
      this.state = 'backoff'
      nextDelayMs = computeBackoffMs(
        this.consecutiveFailures,
        effectiveIntervalSec(this.config.intervalSec, this.visible),
        this.lastError.retryAfterSec,
      )
      this.deps.log(
        'warn',
        `Poll Jira thất bại lần ${this.consecutiveFailures} (${this.lastError.status ?? 'network'}): ${this.lastError.message}. Thử lại sau ${Math.round(nextDelayMs / 1000)}s.`,
      )
    }
    this.lastCycleEndedAt = this.deps.now()
    if (this.started) this.schedule(nextDelayMs)
    else this.state = 'stopped'
    this.publishStatus()
  }

  /** Trả về độ trễ (ms) tới chu kỳ kế tiếp. */
  private async poll(): Promise<number> {
    if (this.deps.isDemoMode()) {
      return this.pause('demo', effectiveIntervalSec(this.config.intervalSec, this.visible) * 1000)
    }
    this.config = await this.deps.readConfig()
    const intervalMs = effectiveIntervalSec(this.config.intervalSec, this.visible) * 1000

    if (!this.config.enabled) return this.pause('disabled', intervalMs)
    const auth = this.deps.getJiraAuth()
    if (!auth) return this.pause('missing_pat', intervalMs)

    const fingerprint = authFingerprint(auth)
    if (fingerprint !== this.fingerprint) {
      this.resetBaseline()
      this.fingerprint = fingerprint
    }

    this.state = 'polling'
    const startedAt = this.deps.now()
    if (!this.me) this.me = await this.deps.fetchMyself(auth)

    if (!this.baselineReady) {
      const { issues, truncated } = await this.deps.searchIssues(auth, buildBaselineJql(), { maxPages: BASELINE_MAX_PAGES })
      for (const issue of issues) this.storeSnapshot(issue)
      this.baselineReady = true
      if (truncated) this.deps.log('warn', `Baseline Jira chỉ nạp ${issues.length} task đầu tiên (giới hạn ${BASELINE_MAX_PAGES * PAGE_SIZE}).`)
      this.deps.log('info', `Đã nạp baseline ${this.snapshots.size} task, không phát thông báo cho dữ liệu cũ.`)
    } else {
      const since = relativeJqlSince((this.lastSyncStartedAt ?? startedAt) - CLOCK_SKEW_BUFFER_MS, startedAt)
      const { issues, truncated } = await this.deps.searchIssues(auth, buildDeltaJql(since), { maxPages: DELTA_MAX_PAGES })
      if (truncated) this.deps.log('warn', `Delta Jira có hơn ${DELTA_MAX_PAGES * PAGE_SIZE} task, chỉ xử lý phần đầu.`)
      const recentlyAssigned = await this.findRecentlyAssigned(auth, issues, since)
      await this.processDelta(issues, startedAt, recentlyAssigned)
    }

    this.pruneMutations(startedAt)
    await this.syncActiveHotfixesForStgFreeze(auth, startedAt)
    this.lastSyncStartedAt = startedAt
    this.lastSuccessAt = this.deps.now()
    this.consecutiveFailures = 0
    this.lastError = null
    this.state = 'idle'
    return intervalMs
  }

  private async syncActiveHotfixesForStgFreeze(auth: JiraAuth, nowMs: number): Promise<void> {
    if (liveHotfixTestOverride !== null) return
    let policy
    try {
      policy = readWorkflowPolicy()
    } catch {
      return
    }
    if (!policy.enabled || policy.stgFreeze?.autoSyncFromJiraHotfix === false) {
      if (liveActiveHotfixes.length > 0) {
        liveActiveHotfixes = []
      }
      return
    }
    if (nowMs - liveHotfixLastFetchedAt < LIVE_HOTFIX_CACHE_TTL_MS) {
      return
    }
    liveHotfixLastFetchedAt = nowMs
    const hotfixTag = (policy.jiraStatuses.hotfixIssueType || 'Hotfix').trim()
    if (!hotfixTag) return

    try {
      const prevFreeze = resolveEffectiveStgFreeze(policy, liveActiveHotfixes)
      const jql = buildLiveHotfixJql(hotfixTag)
      const { issues } = await this.deps.searchIssues(auth, jql, { maxPages: 1 })
      const baseUrl = auth.baseUrl.replace(/\/+$/, '')
      const next: LiveHotfixTicket[] = issues
        .map((issue): LiveHotfixTicket | null => {
          const key = String(issue.key ?? '').trim().toUpperCase()
          if (!key) return null
          const summary = String(issue.fields?.summary ?? key).trim()
          const status = String(issue.fields?.status?.name ?? 'In Progress').trim()
          const updated = String(issue.fields?.updated ?? new Date(nowMs).toISOString())
          const severity = /critical|p0|sev1|khẩn/i.test(summary.toLowerCase()) ? 'critical' : 'high'
          return {
            issueKey: key,
            summary,
            status,
            severity,
            createdAt: updated,
            url: `${baseUrl}/browse/${key}`,
          }
        })
        .filter((x): x is LiveHotfixTicket => x !== null)
      liveActiveHotfixes = next
      const nextFreeze = resolveEffectiveStgFreeze(policy, liveActiveHotfixes)
      if (
        prevFreeze.active !== nextFreeze.active ||
        prevFreeze.activeHotfixKeys.join(',') !== nextFreeze.activeHotfixKeys.join(',')
      ) {
        this.publishStatus()
      }
    } catch {
      // Degrade êm nếu Jira không có issuetype/label Hotfix — không làm gián đoạn poll chính.
    }
  }

  /**
   * Issue chưa có trong snapshot (ngoài phạm vi baseline) mà đang giao cho mình: chỉ báo "vừa được giao"
   * khi Jira xác nhận assignee vừa đổi sang mình, tránh báo nhầm khi task cũ chỉ có comment mới.
   */
  private async findRecentlyAssigned(auth: JiraAuth, issues: RawSyncIssue[], since: string): Promise<Set<string>> {
    const me = this.me ?? { ids: [] }
    const unknownMine = issues
      .map((issue) => ({ key: String(issue.key ?? '').trim().toUpperCase(), snapshot: toSnapshot(issue) }))
      .filter((item) => ISSUE_KEY_RE.test(item.key) && !this.snapshots.has(item.key) && isMe(item.snapshot.assignee, me))
      .map((item) => item.key)
      .slice(0, PAGE_SIZE)
    if (unknownMine.length === 0) return new Set()
    try {
      const { issues: matched } = await this.deps.searchIssues(auth, buildAssignedSinceJql(unknownMine, since), { maxPages: 1 })
      return new Set(matched.map((issue) => String(issue.key ?? '').trim().toUpperCase()))
    } catch (error) {
      if (error instanceof JiraSyncHttpError && (error.status === 429 || error.status == null || error.status >= 500)) throw error
      // JQL CHANGED không khả dụng: coi như không chắc chắn, báo dạng "issue_updated".
      this.deps.log('warn', `Không kiểm tra được lịch sử assignee (${error instanceof JiraSyncHttpError ? error.status : 'unknown'}).`)
      return new Set()
    }
  }

  private async processDelta(issues: RawSyncIssue[], startedAt: number, recentlyAssigned: Set<string>): Promise<void> {
    const me = this.me ?? { ids: [] }
    const events: JiraSyncEvent[] = []
    const changedKeys: string[] = []
    for (const issue of issues) {
      const key = String(issue.key ?? '').trim().toUpperCase()
      if (!key) continue
      const prev = this.snapshots.get(key)
      const cur = toSnapshot(issue)
      const changed =
        !prev ||
        prev.updated !== cur.updated ||
        prev.status !== cur.status ||
        prev.commentCount !== cur.commentCount ||
        prev.assignee !== cur.assignee ||
        prev.summary !== cur.summary
      if (!changed) continue
      changedKeys.push(key)
      const mutation = this.mutations.get(key)
      events.push(...detectIssueEvents({ issue, prev, cur, me, mutation, assignedRecently: recentlyAssigned.has(key) }))
      // Thao tác xảy ra trong lúc chu kỳ này đang chạy có thể chưa có trong dữ liệu vừa tải: giữ lại cho chu kỳ sau.
      if (mutation && mutation.at < startedAt) this.mutations.delete(key)
      this.storeSnapshot(issue)
    }
    if (changedKeys.length === 0) return

    const notifyTypes = new Set(this.config.notifyEventTypes)
    for (const event of events) event.notify = notifyTypes.has(event.type)
    const notifiable = events.filter((event) => event.notify).length
    const coalesced = notifiable > COALESCE_THRESHOLD
    this.cycleId += 1
    const atIso = new Date(startedAt).toISOString()
    if (notifiable > 0) {
      // Lưu vào hộp thư Chuông trước khi phát SSE (hoạt động độc lập với Thông báo Windows / DND).
      try {
        await this.deps.recordNotifications(events, atIso)
      } catch (error) {
        this.deps.log(
          'warn',
          `Không lưu được thông báo Jira vào hộp thư: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
        )
      }
    }
    const payload: JiraSyncEventsPayload = {
      cycleId: this.cycleId,
      at: atIso,
      events,
      issueKeys: changedKeys,
      coalesced,
      summary: coalesced ? `Có ${notifiable} cập nhật mới trên Jira` : null,
    }
    this.deps.publish('jira:sync-events', payload)
    this.deps.log('info', `Phát hiện ${events.length} sự kiện trên ${changedKeys.length} task${coalesced ? ' (gom thông báo)' : ''}.`)
  }

  private storeSnapshot(issue: RawSyncIssue): void {
    const key = String(issue.key ?? '').trim().toUpperCase()
    if (!key) return
    const snapshot = toSnapshot(issue)
    this.snapshots.delete(key)
    this.snapshots.set(key, snapshot)
    while (this.snapshots.size > MAX_TRACKED_ISSUES) {
      const oldest = this.snapshots.keys().next().value
      if (oldest === undefined) break
      this.snapshots.delete(oldest)
    }
  }

  private pause(state: 'demo' | 'disabled' | 'missing_pat', intervalMs: number): number {
    this.resetBaseline()
    this.state = state
    this.consecutiveFailures = 0
    this.lastError = null
    return intervalMs
  }

  private resetBaseline(): void {
    this.snapshots.clear()
    this.baselineReady = false
    this.me = null
    this.fingerprint = null
    this.lastSyncStartedAt = null
  }

  private pruneMutations(now: number): void {
    for (const [key, mutation] of this.mutations) {
      if (now - mutation.at > LOCAL_MUTATION_TTL_MS) this.mutations.delete(key)
    }
  }

  private toSafeError(error: unknown): { status: number | null; message: string; retryAfterSec: number | null } {
    if (error instanceof JiraSyncHttpError) {
      return { status: error.status, message: redactSecrets(error.message), retryAfterSec: error.retryAfterSec }
    }
    if (error instanceof ApiError) {
      return { status: error.status, message: redactSecrets(error.message), retryAfterSec: null }
    }
    if (error instanceof SchemaVersionTooNewError) {
      return { status: 409, message: redactSecrets(error.message), retryAfterSec: null }
    }
    return { status: null, message: 'Lỗi không xác định khi đồng bộ Jira', retryAfterSec: null }
  }

  private schedule(delayMs: number): void {
    this.clearScheduled()
    if (!this.started) return
    const delay = Math.max(0, Math.round(delayMs))
    this.nextPollAt = this.deps.now() + delay
    this.timer = this.deps.setTimer(() => {
      this.timer = null
      void this.runCycle()
    }, delay)
  }

  private clearScheduled(): void {
    if (this.timer != null) {
      this.deps.clearTimer(this.timer)
      this.timer = null
    }
  }

  private publishStatus(): void {
    this.deps.publish('jira:sync-status', this.getStatus())
  }
}

export const jiraSyncService = new JiraSyncService()

const LIVE_HOTFIX_CACHE_TTL_MS = 60_000
let liveActiveHotfixes: LiveHotfixTicket[] = []
let liveHotfixLastFetchedAt = 0
let liveHotfixTestOverride: LiveHotfixTicket[] | null = null

export function buildLiveHotfixJql(hotfixTypeOrLabel: string): string {
  const escaped = hotfixTypeOrLabel.trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return `(issuetype = "${escaped}" OR labels = "${escaped}") AND statusCategory != Done ORDER BY updated DESC`
}

export function getLiveActiveHotfixes(): LiveHotfixTicket[] {
  return liveHotfixTestOverride !== null ? [...liveHotfixTestOverride] : [...liveActiveHotfixes]
}

export function setLiveActiveHotfixesForTests(list: LiveHotfixTicket[] | null): void {
  liveHotfixTestOverride = list ? [...list] : null
  if (list === null) {
    liveActiveHotfixes = []
    liveHotfixLastFetchedAt = 0
  }
}

/** Gọi sau mỗi thao tác ghi Jira thành công để poller không tự báo lại thao tác của chính người dùng. */
export function recordLocalMutation(issueKey: string, change: LocalMutationChange = {}): void {
  jiraSyncService.recordLocalMutation(issueKey, change)
}
