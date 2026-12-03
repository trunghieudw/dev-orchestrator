import type { BranchResult, DailyHistoryRun, DailySource, NoteCategory } from './types'

export type BadgeTone = 'neutral' | 'info' | 'review' | 'success' | 'warning' | 'danger'

export type EstimateBarTone = 'info' | 'warning' | 'danger' | 'neutral'

export type DailyBarSegments = {
  scaleMax: number
  loggedPct: number
  draftPct: number
  otPct: number
  loggedTone: 'ok' | 'progress'
  isComplete: boolean
  isOt: boolean
}

/** Map Jira status name/category to the 2-tier semantic badge tone. */
export function jiraStatusTone(statusName: string, statusCategory?: string | null): BadgeTone {
  const name = statusName.trim()
  const cat = (statusCategory ?? '').trim().toLowerCase()

  if (/block|chặn|tắc|reject|fail|error|lỗi/i.test(name)) return 'danger'
  if (/review|qa|test|staging|uat|verif|duyệt|kiểm thử|chờ test|ready for qa|ready for test/i.test(name)) return 'review'
  if (/wait|pending|hold|chờ|feedback|phản hồi|tạm dừng|reopen/i.test(name)) return 'warning'
  if (cat === 'done' || /done|closed|resolved|complete|hoàn thành|đã xong|đã đóng|pass/i.test(name)) return 'success'
  if (
    cat === 'indeterminate' ||
    cat === 'in progress' ||
    cat === 'in-progress' ||
    /in progress|doing|in dev|đang làm|đang thực hiện|active/i.test(name)
  ) {
    return 'info'
  }
  return 'neutral'
}

/** Map Jira priority label to a Tier 2 semantic dot tone. */
export function priorityTone(priority: string | null | undefined): BadgeTone {
  const value = (priority ?? '').trim().toLowerCase()
  if (!value) return 'neutral'
  if (/highest|blocker|critical|urgent|khẩn/.test(value)) return 'danger'
  if (/high|cao/.test(value)) return 'warning'
  if (/medium|normal|trung bình/.test(value)) return 'info'
  return 'neutral'
}

/** Map Daily Logwork draft source to its Tier 2 dot tone. */
export function dailySourceTone(source: DailySource): BadgeTone {
  switch (source) {
    case 'git':
      return 'info'
    case 'timer':
      return 'success'
    case 'fixed':
      return 'review'
    case 'in_progress':
      return 'info'
    case 'fallback':
    case 'manual':
      return 'neutral'
  }
}

/** Map Dev Note category to badge tone and tier (only urgent/waiting use tinted pills). */
export function noteCategoryMeta(category: NoteCategory): { tone: BadgeTone; tier: 'tinted' | 'neutral' } {
  switch (category) {
    case 'urgent':
      return { tone: 'danger', tier: 'tinted' }
    case 'waiting':
      return { tone: 'warning', tier: 'tinted' }
    case 'tech':
      return { tone: 'review', tier: 'neutral' }
    case 'todo':
      return { tone: 'neutral', tier: 'neutral' }
  }
}

/** Map logged vs original estimate ratio to Section 3B bar color tone. */
export function estimateBarTone(
  timeSpentSeconds: number,
  originalEstimateSeconds: number,
  isOverEstimate: boolean,
): EstimateBarTone {
  if (isOverEstimate || (originalEstimateSeconds > 0 && timeSpentSeconds > originalEstimateSeconds)) {
    return 'danger'
  }
  if (originalEstimateSeconds > 0 && (timeSpentSeconds / originalEstimateSeconds) * 100 > 85) {
    return 'warning'
  }
  if (timeSpentSeconds > 0) {
    return 'info'
  }
  return 'neutral'
}

/** Map daily batch execution status to a semantic badge tone. */
export function dailyBatchStatusTone(status: DailyHistoryRun['status']): BadgeTone {
  switch (status) {
    case 'submitted':
      return 'success'
    case 'partial':
    case 'pending_no_activity':
      return 'warning'
    case 'failed':
      return 'danger'
    case 'reverted':
      return 'neutral'
  }
}

/** Map sprint lifecycle state to a semantic badge tone. */
export function sprintStateTone(state: string | null): BadgeTone {
  const key = (state ?? '').trim().toUpperCase()
  if (key === 'ACTIVE') return 'info'
  if (key === 'CLOSED') return 'success'
  return 'neutral'
}

/** Map git branch checkout result status to a semantic badge tone. */
export function gitBranchStatusTone(status: BranchResult['status']): BadgeTone {
  switch (status) {
    case 'created':
    case 'switched_existing':
      return 'success'
    case 'blocked_dirty':
    case 'invalid_branch':
      return 'warning'
    case 'error':
      return 'danger'
  }
}

/** Compute percentage widths and completion state for the 9h multi-segment progress bar. */
export function dailyBarSegments(
  alreadySeconds: number,
  draftSeconds: number,
  targetSeconds: number,
): DailyBarSegments {
  const safeTarget = Number.isFinite(targetSeconds) ? Math.max(0, targetSeconds) : 0
  const safeAlready = Number.isFinite(alreadySeconds) ? Math.max(0, alreadySeconds) : 0
  const safeDraft = Number.isFinite(draftSeconds) ? Math.max(0, draftSeconds) : 0

  const total = safeAlready + safeDraft
  const scaleMax = Math.max(safeTarget, total, 1)
  const baseLogged = safeTarget > 0 ? Math.min(safeAlready, safeTarget) : safeAlready
  const baseDraft = safeTarget > 0 ? Math.min(safeDraft, Math.max(0, safeTarget - safeAlready)) : safeDraft
  const otSeconds = safeTarget > 0 ? Math.max(0, total - safeTarget) : 0

  const isComplete = safeTarget > 0 && safeAlready >= safeTarget
  const isOt = otSeconds > 0

  return {
    scaleMax,
    loggedPct: (baseLogged / scaleMax) * 100,
    draftPct: (baseDraft / scaleMax) * 100,
    otPct: (otSeconds / scaleMax) * 100,
    loggedTone: isComplete ? 'ok' : 'progress',
    isComplete,
    isOt,
  }
}
