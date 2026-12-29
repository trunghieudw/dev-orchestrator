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

export type IssueTypeMeta = {
  /** Full readable label for Workspace header & WorklogPanel (e.g. "US (Story)", "Sub-task"). */
  label: string
  /** Compact label for TaskInbox rows (e.g. "US", "Sub-task", "Bug", "Task"). */
  shortLabel: string
  tone: BadgeTone
  tier: 'tinted' | 'neutral'
  /** True for User Story / Epic where developers normally do NOT implement or log work directly. */
  isParentContainer: boolean
  hint: string
}

/** Classify Jira issueType/subtask so Workspace & WorklogPanel clearly distinguish US/Epic vs Sub-task/Task/Bug. */
export function issueTypeMeta(issueType: string | null | undefined, subtask?: boolean): IssueTypeMeta {
  const raw = (issueType ?? '').trim()
  if (subtask === true || /sub[- ]?task/i.test(raw)) {
    return {
      label: raw && !/^sub[- ]?task$/i.test(raw) ? `Sub-task (${raw})` : 'Sub-task',
      shortLabel: 'Sub-task',
      tone: 'info',
      tier: 'neutral',
      isParentContainer: false,
      hint: 'Sub-task — có thể triển khai & logwork trực tiếp',
    }
  }
  if (/^(?:story|user\s*story|us)$/i.test(raw) || /\buser\s*story\b/i.test(raw)) {
    return {
      label: 'US (Story)',
      shortLabel: 'US',
      tone: 'warning',
      tier: 'tinted',
      isParentContainer: true,
      hint: 'User Story (US) — thông thường chỉ làm & logwork trên Sub-task con',
    }
  }
  if (/\bepic\b/i.test(raw)) {
    return {
      label: 'Epic',
      shortLabel: 'Epic',
      tone: 'warning',
      tier: 'tinted',
      isParentContainer: true,
      hint: 'Epic — nhóm đầu việc lớn, không logwork trực tiếp',
    }
  }
  if (/\bbug\b|defect/i.test(raw)) {
    return {
      label: raw || 'Bug',
      shortLabel: 'Bug',
      tone: 'danger',
      tier: 'neutral',
      isParentContainer: false,
      hint: 'Bug — xử lý & logwork trực tiếp',
    }
  }
  if (/\btask\b/i.test(raw)) {
    return {
      label: raw || 'Task',
      shortLabel: 'Task',
      tone: 'neutral',
      tier: 'neutral',
      isParentContainer: false,
      hint: 'Task — xử lý & logwork trực tiếp',
    }
  }
  return {
    label: raw || 'Issue',
    shortLabel: raw || 'Issue',
    tone: 'neutral',
    tier: 'neutral',
    isParentContainer: false,
    hint: raw || 'Loại issue Jira',
  }
}

/** True for every non-Sub-task issue (Story, Epic, Task, Bug...) so users can break down into Sub-tasks. */
export function canShowSubtaskBreakdownTab(issueType: string | null | undefined, subtask?: boolean): boolean {
  if (subtask === true) return false
  const raw = (issueType ?? '').trim()
  if (/sub[- ]?task/i.test(raw)) return false
  return true
}

/** Context-aware tab label for Alt+5: "Phân rã US" for Story/Epic, "Sub-task" for Task/Bug. */
export function subtaskBreakdownTabLabel(
  issueType: string | null | undefined,
  subtaskCount = 0,
  subtask?: boolean,
): string {
  const meta = issueTypeMeta(issueType, subtask)
  const base = meta.isParentContainer ? 'Phân rã US' : 'Sub-task'
  return subtaskCount > 0 ? `${base} (${subtaskCount})` : base
}

export type InboxTypeFilter = 'all' | 'workable' | 'subtask' | 'task_bug' | 'parent'

/** Filter Jira issues in TaskInbox by type so users can hide US/Epic and focus on Sub-task/Task/Bug. */
export function matchesIssueTypeFilter(
  issueType: string | null | undefined,
  subtask: boolean | undefined,
  filter: InboxTypeFilter,
): boolean {
  if (filter === 'all') return true
  const meta = issueTypeMeta(issueType, subtask)
  if (filter === 'workable') return !meta.isParentContainer
  if (filter === 'parent') return meta.isParentContainer
  if (filter === 'subtask') return meta.shortLabel === 'Sub-task'
  if (filter === 'task_bug') return !meta.isParentContainer && meta.shortLabel !== 'Sub-task'
  return true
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
