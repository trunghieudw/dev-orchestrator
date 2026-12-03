import { formatJiraDcTimestamp, jiraStartedLocalDate, parseJiraStarted } from '../utils/jira-time'

export const QUARTER_SECONDS = 900
export const DEFAULT_TARGET_SECONDS = 9 * 3600

export const DEFAULT_WORK_BLOCKS: WorkBlock[] = [
  { start: '08:00', end: '12:00' },
  { start: '13:00', end: '18:00' },
]

export const OVER_ESTIMATE_WARNING = 'Vượt remaining estimate'
const SPLIT_WARNING = 'Tách để tránh giờ nghỉ hoặc worklog đã có'

export type DraftSource = 'fixed' | 'timer' | 'git' | 'in_progress' | 'fallback' | 'manual'
export type AdjustEstimate = 'auto' | 'leave' | 'new'
export type WorkBlock = { start: string; end: string }

export type ExistingSlot = {
  issueKey: string
  id?: string
  summary?: string
  started: string | null
  timeSpentSeconds: number
  timeSpent?: string | null
  comment?: string
  authorDisplayName?: string | null
  remainingEstimateSeconds?: number | null
  url?: string
  author?: {
    name: string | null
    key: string | null
    displayName: string | null
    emailAddress: string | null
    accountId: string | null
  }
}

export type IssueMeta = {
  issueKey: string
  summary: string
  remainingEstimateSeconds: number | null
}

export type FixedTaskInput = {
  issueKey: string
  minutes: number
  comment: string
}

export type TimerInput = {
  issueKey: string
  seconds: number
  summary?: string
}

export type GitTaskInput = {
  issueKey: string
  commitCount: number
  changedLines: number
  suggestedComment: string
  summary?: string
}

export type AllocateInput = {
  dateStr: string
  targetSeconds: number
  existing: ExistingSlot[]
  fixedTasks: FixedTaskInput[]
  timers: TimerInput[]
  gitTasks: GitTaskInput[]
  inProgress: IssueMeta[]
  metaByKey: Record<string, IssueMeta>
  fallbackTaskKey: string
  respectRemainingEstimate: boolean
  workBlocks: WorkBlock[]
  adjustEstimate: AdjustEstimate
  warnings?: string[]
}

export type DraftEntry = {
  issueKey: string
  summary: string
  source: DraftSource
  remainingEstimateSeconds: number | null
  timeSpentSeconds: number
  started: string
  comment: string
  adjustEstimate: AdjustEstimate
  warnings: string[]
  url?: string
  sourceNoteId?: string
}

export type DailyPlanCore = {
  date: string
  targetSeconds: number
  alreadyLoggedSeconds: number
  missingSeconds: number
  existingWorklogs: ExistingSlot[]
  draftEntries: DraftEntry[]
  hasActivityToday: boolean
  warnings: string[]
}

type Bucket = {
  issueKey: string
  source: DraftSource
  seconds: number
  summary: string
  remainingEstimateSeconds: number | null
  fixedComment: string
  gitComment: string
}

type Interval = { startMs: number; endMs: number }

export function targetSecondsFromHours(hours: number): number {
  if (!Number.isFinite(hours) || hours <= 0) return DEFAULT_TARGET_SECONDS
  return Math.round(hours * 3600)
}

export function formatHoursMinutes(totalSeconds: number): string {
  const abs = Math.abs(Math.round(totalSeconds))
  const hours = Math.floor(abs / 3600)
  const minutes = Math.floor((abs % 3600) / 60)
  if (hours === 0) return `${minutes}m`
  if (minutes === 0) return `${hours}h`
  return `${hours}h ${minutes}m`
}

export function roundToQuarter(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  const rounded = Math.round(seconds / QUARTER_SECONDS) * QUARTER_SECONDS
  return Math.max(QUARTER_SECONDS, rounded)
}

export function computeHasActivity(input: { commitCount: number; timerSeconds: number; manualLogCount: number }): boolean {
  return input.commitCount > 0 || input.timerSeconds > 0 || input.manualLogCount > 0
}

export function timerSecondsOnDate(
  timer: { elapsedSeconds: number; runningSince?: number; updatedAt: string },
  dateStr: string,
  now: Date,
): number {
  const today = localDate(now)
  const updated = new Date(timer.updatedAt)
  const updatedDay = Number.isNaN(updated.getTime()) ? null : localDate(updated)
  const runningDay = typeof timer.runningSince === 'number' ? localDate(new Date(timer.runningSince)) : null
  const activeToday = typeof timer.runningSince === 'number' && today === dateStr
  if (updatedDay !== dateStr && runningDay !== dateStr && !activeToday) return 0
  const base = Number.isFinite(timer.elapsedSeconds) ? Math.max(0, timer.elapsedSeconds) : 0
  if (activeToday && typeof timer.runningSince === 'number') {
    return Math.max(0, Math.round(base + (now.getTime() - timer.runningSince) / 1000))
  }
  return Math.max(0, Math.round(base))
}

function localDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function canon(key: string): string {
  return key.trim().toUpperCase()
}

function shortSummary(summary: string, key: string): string {
  const text = summary.trim()
  if (!text) return key
  return text.length > 140 ? `${text.slice(0, 137).trimEnd()}...` : text
}

export function toJiraWorklogBody(entry: { timeSpentSeconds: number; started: string; comment?: string }): {
  timeSpentSeconds: number
  started: string
  comment?: string
} {
  const body: { timeSpentSeconds: number; started: string; comment?: string } = {
    timeSpentSeconds: Math.round(entry.timeSpentSeconds),
    started: entry.started,
  }
  const comment = entry.comment?.trim()
  if (comment) body.comment = comment
  return body
}

export function assertWithinTarget(input: {
  alreadyLoggedSeconds: number
  entrySeconds: number[]
  targetSeconds: number
  allowOverTarget: boolean
}): { ok: true } | { ok: false; message: string } {
  const sum = input.entrySeconds.reduce((total, seconds) => total + Math.max(0, seconds), 0)
  if (input.alreadyLoggedSeconds + sum > input.targetSeconds && input.allowOverTarget !== true) {
    return {
      ok: false,
      message: `Tổng worklog vượt mục tiêu ${formatHoursMinutes(input.targetSeconds)}. Bật OT nếu muốn ghi thêm.`,
    }
  }
  return { ok: true }
}

export function evaluateSchedulerGate(input: {
  autoEnabled: boolean
  workDays: number[]
  skipDates: string[]
  now: Date
  triggerTime: string
  lastRunDate: string | null
}): { open: boolean; today: string; reason: string } {
  const today = localDate(input.now)
  if (!input.autoEnabled) return { open: false, today, reason: 'disabled' }
  if (!input.workDays.includes(input.now.getDay())) return { open: false, today, reason: 'not_workday' }
  if (input.skipDates.includes(today)) return { open: false, today, reason: 'skip_date' }
  if (minutesOfDay(input.now) < parseClock(input.triggerTime)) return { open: false, today, reason: 'before_trigger' }
  if (input.lastRunDate === today) return { open: false, today, reason: 'already_ran' }
  return { open: true, today, reason: 'open' }
}

export function decideAutoAction(input: {
  autoMode: 'remind_only' | 'auto_submit'
  requireActivityForAutoSubmit: boolean
  missingSeconds: number
  hasActivityToday: boolean
}): { action: 'skipped_already_full' | 'pending_no_activity' | 'submit' | 'reminder_ready'; submit: boolean } {
  if (input.missingSeconds <= 0) return { action: 'skipped_already_full', submit: false }
  if (input.autoMode === 'auto_submit' && input.requireActivityForAutoSubmit && !input.hasActivityToday) {
    return { action: 'pending_no_activity', submit: false }
  }
  if (input.autoMode === 'auto_submit') return { action: 'submit', submit: true }
  return { action: 'reminder_ready', submit: false }
}

function minutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes()
}

function parseClock(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match) return 17 * 60 + 45
  return Number(match[1]) * 60 + Number(match[2])
}

function atClock(dateStr: string, hm: string): number {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  const clock = /^(\d{2}):(\d{2})$/.exec(hm)
  if (!day || !clock) return Number.NaN
  return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), Number(clock[1]), Number(clock[2]), 0, 0).getTime()
}

function blockIntervals(dateStr: string, blocks: WorkBlock[]): Interval[] {
  return blocks
    .map((block) => ({ startMs: atClock(dateStr, block.start), endMs: atClock(dateStr, block.end) }))
    .filter((block) => Number.isFinite(block.startMs) && block.endMs > block.startMs)
    .sort((left, right) => left.startMs - right.startMs)
}

function occupiedIntervals(existing: ExistingSlot[]): Interval[] {
  const intervals: Interval[] = []
  for (const entry of existing) {
    if (!entry.started || entry.timeSpentSeconds <= 0) continue
    const start = parseJiraStarted(entry.started)
    if (!start) continue
    intervals.push({ startMs: start.getTime(), endMs: start.getTime() + entry.timeSpentSeconds * 1000 })
  }
  return intervals.sort((left, right) => left.startMs - right.startMs)
}

function subtractIntervals(windows: Interval[], occupied: Interval[]): Interval[] {
  let free = windows.map((window) => ({ ...window }))
  for (const block of occupied) {
    const next: Interval[] = []
    for (const window of free) {
      if (block.endMs <= window.startMs || block.startMs >= window.endMs) {
        next.push(window)
        continue
      }
      if (block.startMs > window.startMs) next.push({ startMs: window.startMs, endMs: Math.min(block.startMs, window.endMs) })
      if (block.endMs < window.endMs) next.push({ startMs: Math.max(block.endMs, window.startMs), endMs: window.endMs })
    }
    free = next.filter((window) => window.endMs - window.startMs >= 1000)
  }
  return free.sort((left, right) => left.startMs - right.startMs)
}

export function assignStartedTimes<T extends { timeSpentSeconds: number; warnings?: string[] }>(
  dateStr: string,
  workBlocks: WorkBlock[],
  existing: Array<{ started: string | null; timeSpentSeconds: number }>,
  entries: T[],
): Array<T & { started: string; warnings: string[] }> {
  const free = subtractIntervals(
    blockIntervals(dateStr, workBlocks),
    occupiedIntervals(existing.map((entry) => ({ ...entry, issueKey: '' }))),
  )
  let windowIndex = 0
  const placed: Array<T & { started: string; warnings: string[] }> = []

  const stamp = (entry: T, startMs: number, seconds: number, extra?: string): T & { started: string; warnings: string[] } => {
    const warnings = [...(entry.warnings ?? [])]
    if (extra && !warnings.includes(extra)) warnings.push(extra)
    return { ...entry, timeSpentSeconds: seconds, started: formatJiraDcTimestamp(new Date(startMs)), warnings }
  }

  for (const entry of entries) {
    let remaining = Math.max(0, Math.round(entry.timeSpentSeconds))
    if (remaining <= 0) continue
    const fitIndex = free.findIndex((window, index) => index >= windowIndex && window.endMs - window.startMs >= remaining * 1000)
    if (fitIndex >= 0) {
      const window = free[fitIndex]
      placed.push(stamp(entry, window.startMs, remaining))
      window.startMs += remaining * 1000
      windowIndex = window.endMs - window.startMs < 1000 ? fitIndex + 1 : fitIndex
      continue
    }
    let piece = 0
    while (remaining > 0 && windowIndex < free.length) {
      const window = free[windowIndex]
      const available = Math.floor((window.endMs - window.startMs) / 1000)
      if (available <= 0) {
        windowIndex += 1
        continue
      }
      const take = Math.min(remaining, available)
      placed.push(stamp(entry, window.startMs, take, piece > 0 ? SPLIT_WARNING : undefined))
      piece += 1
      window.startMs += take * 1000
      remaining -= take
      if (window.endMs - window.startMs < 1000) windowIndex += 1
    }
    if (remaining > 0) {
      const blocks = blockIntervals(dateStr, workBlocks)
      const end = blocks.length > 0 ? blocks[blocks.length - 1].endMs : atClock(dateStr, '18:00')
      const startMs = Number.isFinite(end) ? end - remaining * 1000 : Date.now()
      placed.push(stamp(entry, startMs, remaining, 'Hết khung giờ trống'))
    }
  }
  return placed
}

function roomFor(remaining: number | null, used: number, source: DraftSource, respect: boolean): number {
  if (!respect || source === 'fallback' || source === 'manual') return Number.POSITIVE_INFINITY
  if (remaining == null || !Number.isFinite(remaining)) return Number.POSITIVE_INFINITY
  return Math.max(0, Math.floor(remaining) - used)
}

function distribute(pool: number, items: Array<{ key: string; weight: number; room: number }>): Map<string, number> {
  const active = items.filter((item) => item.weight > 0 && item.room > 0)
  if (pool <= 0 || active.length === 0) return new Map()
  const weightSum = active.reduce((sum, item) => sum + item.weight, 0)
  const rows = active.map((item) => {
    const exact = (pool * item.weight) / weightSum
    const floor = Math.floor(exact)
    return { ...item, grant: Math.min(floor, item.room), frac: exact - floor }
  })
  let leftover = pool - rows.reduce((sum, row) => sum + row.grant, 0)
  const order = [...rows].sort((left, right) => right.frac - left.frac || right.weight - left.weight || left.key.localeCompare(right.key))
  while (leftover > 0) {
    let moved = false
    for (const row of order) {
      if (leftover <= 0) break
      if (row.grant >= row.room) continue
      row.grant += 1
      leftover -= 1
      moved = true
    }
    if (!moved) break
  }
  return new Map(rows.map((row) => [row.key, row.grant]))
}

function lookupMeta(key: string, input: AllocateInput): IssueMeta {
  const direct = input.metaByKey[key]
  if (direct) {
    return {
      issueKey: key,
      summary: direct.summary?.trim() || key,
      remainingEstimateSeconds: direct.remainingEstimateSeconds ?? null,
    }
  }
  const progress = input.inProgress.find((item) => canon(item.issueKey) === key)
  if (progress) {
    return {
      issueKey: key,
      summary: progress.summary?.trim() || key,
      remainingEstimateSeconds: progress.remainingEstimateSeconds ?? null,
    }
  }
  return { issueKey: key, summary: key, remainingEstimateSeconds: null }
}

function findBucket(buckets: Bucket[], key: string): Bucket | undefined {
  return buckets.find((bucket) => bucket.issueKey === key)
}

function ensureBucket(buckets: Bucket[], key: string, source: DraftSource, meta: IssueMeta): Bucket {
  const existing = findBucket(buckets, key)
  if (existing) {
    if (source === 'fallback') existing.source = 'fallback'
    if (!existing.summary || existing.summary === key) existing.summary = meta.summary
    if (existing.remainingEstimateSeconds == null) existing.remainingEstimateSeconds = meta.remainingEstimateSeconds
    return existing
  }
  const created: Bucket = {
    issueKey: key,
    source,
    seconds: 0,
    summary: meta.summary,
    remainingEstimateSeconds: meta.remainingEstimateSeconds,
    fixedComment: '',
    gitComment: '',
  }
  buckets.push(created)
  return created
}

function takeSeconds(buckets: Bucket[], key: string, source: DraftSource, desired: number, pool: number, meta: IssueMeta, respect: boolean): number {
  if (desired <= 0 || pool <= 0) return 0
  const used = findBucket(buckets, key)?.seconds ?? 0
  const room = roomFor(meta.remainingEstimateSeconds, used, source, respect)
  const take = Math.min(pool, desired, room)
  if (take <= 0) return 0
  const bucket = ensureBucket(buckets, key, source, meta)
  bucket.seconds += take
  return take
}

function commentOf(bucket: Bucket): string {
  return bucket.fixedComment.trim() || bucket.gitComment.trim() || shortSummary(bucket.summary, bucket.issueKey)
}

function applyRounding(buckets: Bucket[], missing: number, respect: boolean): Bucket[] {
  if (missing <= 0) return []
  const rounded: Bucket[] = []
  for (const bucket of buckets) {
    if (bucket.seconds <= 0) continue
    let seconds = roundToQuarter(bucket.seconds)
    if (respect && bucket.source !== 'fallback' && bucket.source !== 'manual' && bucket.remainingEstimateSeconds != null) {
      if (seconds > bucket.remainingEstimateSeconds) {
        const floored = Math.floor(bucket.remainingEstimateSeconds / QUARTER_SECONDS) * QUARTER_SECONDS
        seconds = floored >= QUARTER_SECONDS ? floored : 0
      }
    }
    if (seconds > 0) rounded.push({ ...bucket, seconds })
  }
  if (rounded.length === 0) {
    const host = [...buckets].sort((left, right) => right.seconds - left.seconds)[0]
    return host ? [{ ...host, seconds: missing }] : []
  }
  const sum = rounded.reduce((total, row) => total + row.seconds, 0)
  const drift = missing - sum
  if (drift !== 0) {
    let largest = rounded[0]
    for (const row of rounded) {
      if (row.seconds > largest.seconds) largest = row
    }
    largest.seconds += drift
  }
  const positive = rounded.filter((row) => row.seconds > 0)
  const positiveSum = positive.reduce((total, row) => total + row.seconds, 0)
  if (positive.length === 0 || positiveSum !== missing) {
    const host = [...buckets].sort((left, right) => right.seconds - left.seconds)[0] ?? rounded[0]
    return [{ ...host, seconds: missing }]
  }
  return positive
}

export function buildDraftPlan(input: AllocateInput): DailyPlanCore {
  const targetSeconds = Math.round(input.targetSeconds)
  const sameDay = input.existing.filter((entry) => {
    if (!entry.started) return true
    const day = jiraStartedLocalDate(entry.started)
    return day == null || day === input.dateStr
  })
  const alreadyLoggedSeconds = sameDay.reduce((total, entry) => total + Math.max(0, Math.round(entry.timeSpentSeconds)), 0)
  const missingSeconds = Math.max(0, targetSeconds - alreadyLoggedSeconds)
  const loggedKeys = new Set(sameDay.map((entry) => canon(entry.issueKey)))
  const warnings = [...(input.warnings ?? [])]
  const commitCount = input.gitTasks.reduce((total, task) => total + Math.max(0, task.commitCount), 0)
  const timerSeconds = input.timers.reduce((total, timer) => total + Math.max(0, timer.seconds), 0)
  const hasActivityToday = computeHasActivity({
    commitCount,
    timerSeconds,
    manualLogCount: sameDay.length,
  })

  if (missingSeconds <= 0) {
    return {
      date: input.dateStr,
      targetSeconds,
      alreadyLoggedSeconds,
      missingSeconds: 0,
      existingWorklogs: sameDay,
      draftEntries: [],
      hasActivityToday,
      warnings,
    }
  }

  const buckets: Bucket[] = []
  let pool = missingSeconds
  const respect = input.respectRemainingEstimate

  const fixedSeen = new Set<string>()
  for (const task of input.fixedTasks) {
    const key = canon(task.issueKey)
    if (!key || fixedSeen.has(key) || loggedKeys.has(key)) continue
    fixedSeen.add(key)
    const meta = lookupMeta(key, input)
    const took = takeSeconds(buckets, key, 'fixed', Math.round(task.minutes * 60), pool, meta, respect)
    if (took <= 0) continue
    const bucket = findBucket(buckets, key)
    if (bucket && task.comment.trim()) bucket.fixedComment = task.comment.trim()
    pool -= took
  }

  const timerMap = new Map<string, number>()
  for (const timer of input.timers) {
    const key = canon(timer.issueKey)
    if (!key || timer.seconds <= 0) continue
    timerMap.set(key, (timerMap.get(key) ?? 0) + Math.round(timer.seconds))
  }
  const timerKeys = [...timerMap.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
  for (const [key, seconds] of timerKeys) {
    if (pool <= 0) break
    const meta = lookupMeta(key, input)
    pool -= takeSeconds(buckets, key, 'timer', seconds, pool, meta, respect)
  }

  const gitMap = new Map<string, GitTaskInput>()
  for (const task of input.gitTasks) {
    const key = canon(task.issueKey)
    if (!key) continue
    const current = gitMap.get(key)
    if (!current) {
      gitMap.set(key, { ...task, issueKey: key })
      continue
    }
    current.commitCount += task.commitCount
    current.changedLines += task.changedLines
    if (!current.suggestedComment && task.suggestedComment) current.suggestedComment = task.suggestedComment
  }
  const gitItems = [...gitMap.values()].map((task) => {
    const meta = lookupMeta(task.issueKey, input)
    const used = findBucket(buckets, task.issueKey)?.seconds ?? 0
    return {
      key: task.issueKey,
      weight: Math.max(0, task.commitCount) * 100 + Math.max(0, task.changedLines),
      room: roomFor(meta.remainingEstimateSeconds, used, 'git', respect),
      comment: task.suggestedComment.trim(),
      meta,
    }
  })
  const grants = distribute(pool, gitItems)
  for (const item of gitItems) {
    const grant = grants.get(item.key) ?? 0
    if (grant <= 0) continue
    const bucket = ensureBucket(buckets, item.key, 'git', item.meta)
    bucket.seconds += grant
    if (item.comment) bucket.gitComment = item.comment
    pool -= grant
  }

  const seenProgress = new Set<string>()
  for (const issue of input.inProgress) {
    if (pool <= 0) break
    const key = canon(issue.issueKey)
    if (!key || seenProgress.has(key)) continue
    seenProgress.add(key)
    const meta = lookupMeta(key, input)
    pool -= takeSeconds(buckets, key, 'in_progress', pool, pool, meta, respect)
  }

  const fallbackKey = canon(input.fallbackTaskKey)
  if (pool > 0 && fallbackKey) {
    const meta = lookupMeta(fallbackKey, input)
    const bucket = ensureBucket(buckets, fallbackKey, 'fallback', meta)
    bucket.seconds += pool
    bucket.source = 'fallback'
    pool = 0
  } else if (pool > 0 && buckets.length > 0) {
    let largest = buckets[0]
    for (const bucket of buckets) {
      if (bucket.seconds > largest.seconds) largest = bucket
    }
    largest.seconds += pool
    pool = 0
  }

  const rounded = applyRounding(buckets, missingSeconds, respect)
  const drafts = rounded.map((bucket) => ({
    issueKey: bucket.issueKey,
    summary: bucket.summary,
    source: bucket.source,
    remainingEstimateSeconds: bucket.remainingEstimateSeconds,
    timeSpentSeconds: bucket.seconds,
    started: '',
    comment: commentOf(bucket),
    adjustEstimate: input.adjustEstimate,
    warnings: [] as string[],
  }))
  const placed = assignStartedTimes(input.dateStr, input.workBlocks, sameDay, drafts)
  const totals = new Map<string, number>()
  for (const row of placed) totals.set(row.issueKey, (totals.get(row.issueKey) ?? 0) + row.timeSpentSeconds)
  for (const row of placed) {
    row.warnings = row.warnings.filter((warning) => warning !== OVER_ESTIMATE_WARNING)
    if (row.source === 'fallback' || row.source === 'manual') continue
    if (row.remainingEstimateSeconds == null) continue
    if ((totals.get(row.issueKey) ?? 0) > row.remainingEstimateSeconds) row.warnings.push(OVER_ESTIMATE_WARNING)
  }

  return {
    date: input.dateStr,
    targetSeconds,
    alreadyLoggedSeconds,
    missingSeconds,
    existingWorklogs: sameDay,
    draftEntries: placed,
    hasActivityToday,
    warnings,
  }
}

export function rebalanceDraftSeconds(input: {
  targetSeconds: number
  alreadyLoggedSeconds: number
  rows: Array<{ seconds: number; enabled: boolean }>
}): number[] {
  const missing = Math.max(0, Math.round(input.targetSeconds) - Math.round(input.alreadyLoggedSeconds))
  const result = input.rows.map((row) => Math.max(0, Math.round(row.seconds)))
  const enabled = input.rows
    .map((row, index) => ({ index, seconds: Math.max(0, Math.round(row.seconds)), enabled: row.enabled }))
    .filter((row) => row.enabled)
  if (missing <= 0 || enabled.length === 0) return result
  const rawSum = enabled.reduce((total, row) => total + row.seconds, 0)
  const next = enabled.map((row) => {
    const raw = rawSum > 0 ? (row.seconds / rawSum) * missing : missing / enabled.length
    return { index: row.index, seconds: roundToQuarter(raw) }
  })
  const drift = missing - next.reduce((total, row) => total + row.seconds, 0)
  let largest = next[0]
  for (const row of next) {
    if (row.seconds > largest.seconds) largest = row
  }
  largest.seconds += drift
  if (largest.seconds <= 0) {
    for (const row of next) row.seconds = 0
    largest.seconds = missing
  }
  for (const row of next) result[row.index] = Math.max(0, row.seconds)
  const enabledSum = next.reduce((total, row) => total + Math.max(0, row.seconds), 0)
  if (enabledSum !== missing && next.length > 0) {
    for (const row of next) result[row.index] = 0
    result[largest.index] = missing
  }
  return result
}
