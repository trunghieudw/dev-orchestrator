import type { LeaderBaUserConfig, LeaderMemberConfig, LeaderThresholdsConfig } from '../config'
import type { JiraNotificationInput } from '../services/jira-notifications.service'
import { isReviewStatusName } from './handoff-rules'
import { addIsoDays, parseSprintValue, pickActiveSprint, type ParsedSprint } from './jira-sprint'
import {
  DEFAULT_LOCAL_OFFSET_MINUTES,
  dateInTimezoneOffset,
  parseJiraStarted,
  parseTimestampInTimezoneOffset,
} from './jira-time'
import { escapeJqlString } from './jql'

export type LeaderStatusBucket = 'todo' | 'in_progress' | 'waiting_qa' | 'done'
export type CapacityLoadLevel = 'normal' | 'warning' | 'overloaded'
export type LeaderBoardFilter = 'all' | 'action' | 'stale' | 'overdue'

export type LeaderJiraUser = {
  username: string
  displayName: string
  emailAddress?: string | null
}

export type RawLeaderIssue = {
  key?: string
  fields?: Record<string, unknown>
}

export type LeaderTaskCard = {
  key: string
  summary: string
  issueType: string
  statusName: string
  statusCategory: string
  statusBucket: LeaderStatusBucket
  priority: string | null
  assigneeUsername: string | null
  assigneeDisplayName: string | null
  reporterUsername: string | null
  reporterDisplayName: string | null
  dueDate: string | null
  originalEstimateSeconds: number
  remainingEstimateSeconds: number
  timeSpentSeconds: number
  created: string | null
  updated: string | null
  inActiveSprint: boolean
  inOpenSprint: boolean
  sprintName?: string
  isScopeCreep: boolean
  isStale: boolean
  isStaleInProgress: boolean
  isStaleReview: boolean
  staleDays: number
  staleReason: string | null
  isOverdue: boolean
  overdueDays: number
  isDueSoon: boolean
  missingEstimate: boolean
  missingDueDate: boolean
  isMissingInput: boolean
  needsLeaderAction: boolean
  leaderActionReasons: string[]
  jiraUrl: string
}

export type LeaderHandedOffQaIssue = LeaderTaskCard & {
  currentHolderUsername: string | null
  currentHolderDisplayName: string | null
  waitingDays: number
}

export type LeaderMemberCapacity = {
  username: string
  displayName: string
  role: string
  dailyTargetHours: number
  isConfigured: boolean
  totalOpenCount: number
  inProgressCount: number
  todoCount: number
  waitingQaCount: number
  doneCount: number
  remainingSeconds: number
  spentSeconds: number
  overdueCount: number
  staleCount: number
  loadLevel: CapacityLoadLevel
  loadRatio: number
  tasks: LeaderTaskCard[]
}

export type LeaderTriageItem = LeaderTaskCard & {
  waitingHours: number
  dedupeKey: string
}

export type LeaderSprintHealth = {
  sprint: {
    id: number | null
    name: string
    state: string | null
    startDate: string | null
    endDate: string | null
    goal: string | null
  } | null
  sprintName: string | null
  sprintStartDate: string | null
  sprintEndDate: string | null
  totalTasks: number
  counts: {
    done: number
    waitingQa: number
    inProgress: number
    todo: number
  }
  scopeCreepCount: number
  scopeCreepPercent: number
  staleCount: number
  overdueCount: number
  totalRemainingSeconds: number
}

export type LeaderBottleneckSummary = {
  staleInProgressCount: number
  staleReviewCount: number
  overdueCount: number
  dueSoonCount: number
  missingInputCount: number
}

export type LeaderTodayLogworkProgress = {
  loggedMembers: number
  completeMembers: number
  totalMembers: number
  targetHours: number
  available: boolean
}

export type LeaderRhythmHighlights = {
  flowHealthPercent: number
  qaBlockedCount: number
  activeSprintCompletionPercent: number
  todayLogworkProgress: LeaderTodayLogworkProgress
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asSeconds(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
}

function mapJiraUser(raw: unknown): LeaderJiraUser | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const username = asText(rec.name) || asText(rec.key) || asText(rec.emailAddress) || asText(rec.accountId)
  const displayName = asText(rec.displayName) || username
  if (!username) return null
  return {
    username,
    displayName,
    emailAddress: asText(rec.emailAddress) || null,
  }
}

export function formatJqlUsernameList(usernames: readonly string[]): string {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const raw of usernames) {
    const clean = raw.trim()
    if (!clean) continue
    const lower = clean.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    unique.push(`"${escapeJqlString(clean)}"`)
  }
  return unique.join(', ')
}

export function buildTeamWorkloadJql(
  projectKey: string,
  memberUsernames: readonly string[],
  options?: { includeWasIn?: boolean },
): string {
  const safeProject = escapeJqlString(projectKey.trim().toUpperCase())
  const memberList = formatJqlUsernameList(memberUsernames)
  if (!memberList) {
    return `project = "${safeProject}" AND sprint in openSprints() ORDER BY priority DESC, updated DESC`
  }
  const includeWasIn = options?.includeWasIn ?? true
  if (!includeWasIn) {
    return `project = "${safeProject}" AND assignee in (${memberList}) AND (sprint in openSprints() OR statusCategory != Done) ORDER BY priority DESC, updated DESC`
  }
  return `project = "${safeProject}" AND ((assignee in (${memberList}) AND (sprint in openSprints() OR statusCategory != Done)) OR (sprint in openSprints() AND assignee WAS IN (${memberList}))) ORDER BY priority DESC, updated DESC`
}

export function buildBaTriageJql(
  projectKey: string,
  baUsernames: readonly string[],
  triageJqlOverride?: string,
): string | null {
  const override = (triageJqlOverride ?? '').trim()
  if (override) return override
  const baList = formatJqlUsernameList(baUsernames)
  if (!baList) return null
  const safeProject = escapeJqlString(projectKey.trim().toUpperCase())
  return `project = "${safeProject}" AND reporter in (${baList}) AND (assignee is EMPTY OR assignee = currentUser()) AND statusCategory != Done ORDER BY created DESC`
}

export function classifyLeaderStatus(statusName: string, statusCategory?: string | null): LeaderStatusBucket {
  const cat = (statusCategory ?? '').trim().toLowerCase()
  const normalized = statusName.trim().toLowerCase()
  if (isReviewStatusName(statusName)) {
    return 'waiting_qa'
  }
  if (cat === 'done' || /\b(done|closed|resolved|complete|completed)\b|hoàn\s*thành|đã\s*xong|đã\s*đóng/i.test(normalized)) {
    return 'done'
  }
  if (cat === 'indeterminate' || /in\s*progress|đang\s*làm|đang\s*thực\s*hiện|re-?open|blocked/i.test(normalized)) {
    return 'in_progress'
  }
  if (cat === 'new' || cat === 'todo') {
    return 'todo'
  }
  return 'todo'
}

function daysBetween(olderMs: number, newerMs: number): number {
  if (!Number.isFinite(olderMs) || !Number.isFinite(newerMs) || newerMs <= olderMs) return 0
  return Math.floor((newerMs - olderMs) / (24 * 3600_000))
}

function extractSprints(raw: unknown): ParsedSprint[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => parseSprintValue(item)).filter((item): item is ParsedSprint => item != null)
  }
  const single = parseSprintValue(raw)
  return single ? [single] : []
}

function dueDateOverdueDays(dueDate: string | null, todayIso: string, statusBucket: LeaderStatusBucket): number {
  if (!dueDate || statusBucket === 'done') return 0
  if (dueDate >= todayIso) return 0
  const dueParsed = parseJiraStarted(`${dueDate}T00:00:00`)
  const todayParsed = parseJiraStarted(`${todayIso}T00:00:00`)
  if (!dueParsed || !todayParsed) return 1
  return Math.max(1, daysBetween(dueParsed.getTime(), todayParsed.getTime()))
}

export function mapRawLeaderIssue(input: {
  raw: RawLeaderIssue
  jiraBaseUrl: string
  sprintFieldId: string | null
  activeSprintStartMs: number | null
  thresholds: LeaderThresholdsConfig
  nowMs: number
  todayIso: string
}): LeaderTaskCard | null {
  const key = asText(input.raw.key).toUpperCase()
  if (!key) return null
  const fields = input.raw.fields ?? {}
  const statusObj = asRecord(fields.status)
  const statusName = asText(statusObj?.name) || 'Unknown'
  const statusCategory = asText(asRecord(statusObj?.statusCategory)?.key).toLowerCase() || 'unknown'
  const statusBucket = classifyLeaderStatus(statusName, statusCategory)

  const assignee = mapJiraUser(fields.assignee)
  const reporter = mapJiraUser(fields.reporter)
  const dueRaw = asText(fields.duedate)
  const dueDate = /^\d{4}-\d{2}-\d{2}/.test(dueRaw) ? dueRaw.slice(0, 10) : null
  const created = asText(fields.created) || null
  const updated = asText(fields.updated) || null

  const tracking = asRecord(fields.timetracking)
  const originalEstimateSeconds =
    asSeconds(fields.timeoriginalestimate) || asSeconds(tracking?.originalEstimateSeconds)
  const remainingEstimateSeconds =
    asSeconds(fields.timeestimate) || asSeconds(tracking?.remainingEstimateSeconds)
  const timeSpentSeconds =
    asSeconds(fields.timespent) || asSeconds(tracking?.timeSpentSeconds)

  const sprints = input.sprintFieldId ? extractSprints(fields[input.sprintFieldId]) : []
  const activeSprintObj = sprints.find((sprint) => (sprint.state ?? '').toUpperCase() === 'ACTIVE') ?? null
  const inOpenSprint = Boolean(activeSprintObj)
  const sprintName = (activeSprintObj?.name || sprints[0]?.name || '').trim() || undefined

  const createdMs = parseTimestampInTimezoneOffset(created)
  const isScopeCreep = Boolean(
    inOpenSprint &&
      input.activeSprintStartMs != null &&
      createdMs != null &&
      createdMs > input.activeSprintStartMs,
  )

  const updatedMs = parseTimestampInTimezoneOffset(updated)
  const idleDays = updatedMs != null ? daysBetween(updatedMs, input.nowMs) : 0
  const isStaleInProgress = statusBucket === 'in_progress' && idleDays >= input.thresholds.staleInProgressDays
  const isStaleReview = statusBucket === 'waiting_qa' && idleDays >= input.thresholds.staleReviewDays
  const isStale = isStaleInProgress || isStaleReview
  const staleReason = isStaleInProgress
    ? `In Progress quá ${idleDays} ngày`
    : isStaleReview
      ? `Chờ kiểm quá ${idleDays} ngày`
      : null

  const overdueDays = dueDateOverdueDays(dueDate, input.todayIso, statusBucket)
  const isOverdue = overdueDays > 0
  const tomorrowIso = addIsoDays(input.todayIso, 1) ?? input.todayIso
  const isDueSoon = Boolean(
    !isOverdue && statusBucket !== 'done' && dueDate != null && (dueDate === input.todayIso || dueDate === tomorrowIso),
  )
  const missingEstimate = originalEstimateSeconds <= 0 && remainingEstimateSeconds <= 0
  const missingDueDate = !dueDate
  const isMissingInput = statusBucket !== 'done' && (missingEstimate || missingDueDate)

  const leaderActionReasons = evaluateLeaderTaskActionReasons({
    statusBucket,
    inActiveSprint: inOpenSprint,
    isStaleReview,
    staleDays: isStale ? idleDays : 0,
    isOverdue,
    overdueDays,
    missingEstimate,
    missingDueDate,
  })
  const base = input.jiraBaseUrl.replace(/\/+$/, '')

  return {
    key,
    summary: asText(fields.summary),
    issueType: asText(asRecord(fields.issuetype)?.name) || 'Task',
    statusName,
    statusCategory,
    statusBucket,
    priority: asText(asRecord(fields.priority)?.name) || null,
    assigneeUsername: assignee?.username ?? null,
    assigneeDisplayName: assignee?.displayName ?? null,
    reporterUsername: reporter?.username ?? null,
    reporterDisplayName: reporter?.displayName ?? null,
    dueDate,
    originalEstimateSeconds,
    remainingEstimateSeconds,
    timeSpentSeconds,
    created,
    updated,
    inActiveSprint: inOpenSprint,
    inOpenSprint,
    ...(sprintName ? { sprintName } : {}),
    isScopeCreep,
    isStale,
    isStaleInProgress,
    isStaleReview,
    staleDays: isStale ? idleDays : 0,
    staleReason,
    isOverdue,
    overdueDays,
    isDueSoon,
    missingEstimate,
    missingDueDate,
    isMissingInput,
    needsLeaderAction: leaderActionReasons.length > 0,
    leaderActionReasons,
    jiraUrl: `${base}/browse/${key}`,
  }
}

export function evaluateLeaderTaskActionReasons(input: {
  statusBucket: LeaderStatusBucket
  inActiveSprint: boolean
  isStaleReview: boolean
  staleDays: number
  isOverdue: boolean
  overdueDays: number
  missingEstimate: boolean
  missingDueDate: boolean
  isTriage?: boolean
}): string[] {
  const reasons: string[] = []
  if (input.isTriage) {
    reasons.push('Task mới từ BA chưa phân bổ')
  }
  if (input.statusBucket !== 'done') {
    if (input.isStaleReview) {
      reasons.push(`Kẹt Chờ kiểm quá ${input.staleDays} ngày`)
    }
    if (input.isOverdue) {
      reasons.push(`Quá hạn ${input.overdueDays} ngày`)
    }
    if (input.inActiveSprint || input.isTriage) {
      if (input.missingEstimate) reasons.push('Thiếu Estimate')
      if (input.missingDueDate) reasons.push('Chưa có Due Date')
    }
  }
  return reasons
}

export function buildBottleneckSummary(tasks: readonly LeaderTaskCard[]): LeaderBottleneckSummary {
  let staleInProgressCount = 0
  let staleReviewCount = 0
  let overdueCount = 0
  let dueSoonCount = 0
  let missingInputCount = 0

  for (const task of tasks) {
    if (task.statusBucket === 'done') continue
    if (task.isStaleInProgress) staleInProgressCount += 1
    if (task.isStaleReview) staleReviewCount += 1
    if (task.isOverdue) overdueCount += 1
    if (task.isDueSoon) dueSoonCount += 1
    if (task.isMissingInput) missingInputCount += 1
  }

  return {
    staleInProgressCount,
    staleReviewCount,
    overdueCount,
    dueSoonCount,
    missingInputCount,
  }
}

export function buildRhythmHighlights(input: {
  tasks: readonly LeaderTaskCard[]
  sprintHealth: LeaderSprintHealth
  bottlenecks: LeaderBottleneckSummary
  todayLogworkProgress?: LeaderTodayLogworkProgress
}): LeaderRhythmHighlights {
  const openTasks = input.tasks.filter((task) => task.statusBucket !== 'done')
  const blockedOpen = openTasks.filter((task) => task.isStale || task.isOverdue).length
  const flowHealthPercent =
    openTasks.length > 0 ? Math.max(0, Math.round(((openTasks.length - blockedOpen) / openTasks.length) * 100)) : 100
  const activeSprintCompletionPercent =
    input.sprintHealth.totalTasks > 0
      ? Math.round((input.sprintHealth.counts.done / input.sprintHealth.totalTasks) * 100)
      : 0

  return {
    flowHealthPercent,
    qaBlockedCount: input.bottlenecks.staleReviewCount,
    activeSprintCompletionPercent,
    todayLogworkProgress: input.todayLogworkProgress ?? {
      loggedMembers: 0,
      completeMembers: 0,
      totalMembers: 0,
      targetHours: 9,
      available: false,
    },
  }
}

export function countNeedsLeaderAction(
  triageQueue: readonly LeaderTriageItem[],
  tasks: readonly LeaderTaskCard[],
): number {
  const keys = new Set<string>()
  for (const item of triageQueue) {
    keys.add(item.key.toUpperCase())
  }
  for (const task of tasks) {
    if (task.needsLeaderAction) {
      keys.add(task.key.toUpperCase())
    }
  }
  return keys.size
}

export function applyLeaderBoardFilter(
  tasks: readonly LeaderTaskCard[],
  filter: LeaderBoardFilter,
): LeaderTaskCard[] {
  if (filter === 'all') return [...tasks]
  if (filter === 'action') return tasks.filter((t) => t.needsLeaderAction)
  if (filter === 'stale') return tasks.filter((t) => t.isStale)
  if (filter === 'overdue') return tasks.filter((t) => t.isOverdue || t.isDueSoon)
  return [...tasks]
}

export function extractSprintSnapshot(
  issues: readonly RawLeaderIssue[],
  sprintFieldId: string | null,
): ParsedSprint | null {
  if (!sprintFieldId) return null
  const sprints: ParsedSprint[] = []
  for (const issue of issues) {
    const raw = issue.fields?.[sprintFieldId]
    if (raw != null) sprints.push(...extractSprints(raw))
  }
  return pickActiveSprint(sprints)
}

export function computeCapacityLoad(input: {
  inProgressCount: number
  remainingSeconds: number
  overdueCount: number
  staleCount: number
  thresholds: LeaderThresholdsConfig
}): { level: CapacityLoadLevel; ratio: number } {
  const maxTasks = Math.max(1, input.thresholds.overloadTaskCount)
  const maxRemainingSec = Math.max(3600, input.thresholds.overloadRemainingHours * 3600)
  const taskRatio = input.inProgressCount / maxTasks
  const hoursRatio = input.remainingSeconds / maxRemainingSec
  const ratio = Math.max(taskRatio, hoursRatio)

  if (
    input.inProgressCount >= maxTasks ||
    input.remainingSeconds >= maxRemainingSec ||
    input.overdueCount >= 2
  ) {
    return { level: 'overloaded', ratio: Number(ratio.toFixed(2)) }
  }
  if (
    input.inProgressCount >= Math.max(2, maxTasks - 1) ||
    hoursRatio >= 0.75 ||
    input.overdueCount >= 1 ||
    input.staleCount >= 2
  ) {
    return { level: 'warning', ratio: Number(ratio.toFixed(2)) }
  }
  return { level: 'normal', ratio: Number(ratio.toFixed(2)) }
}

export function buildMemberCapacities(input: {
  configuredMembers: readonly LeaderMemberConfig[]
  tasks: readonly LeaderTaskCard[]
  thresholds: LeaderThresholdsConfig
  includeUnconfigured?: boolean
}): LeaderMemberCapacity[] {
  const includeUnconfigured = input.includeUnconfigured ?? true
  const byUsername = new Map<string, LeaderMemberCapacity>()

  for (const member of input.configuredMembers) {
    const uname = member.username.trim()
    if (!uname) continue
    byUsername.set(uname.toLowerCase(), {
      username: uname,
      displayName: member.displayName.trim() || uname,
      role: member.role?.trim() ?? '',
      dailyTargetHours: member.dailyTargetHours ?? input.thresholds.dailyLogworkTargetHours,
      isConfigured: true,
      totalOpenCount: 0,
      inProgressCount: 0,
      todoCount: 0,
      waitingQaCount: 0,
      doneCount: 0,
      remainingSeconds: 0,
      spentSeconds: 0,
      overdueCount: 0,
      staleCount: 0,
      loadLevel: 'normal',
      loadRatio: 0,
      tasks: [],
    })
  }

  for (const task of input.tasks) {
    const key = (task.assigneeUsername || '__unassigned__').toLowerCase()
    let lane = byUsername.get(key)
    if (!lane) {
      if (!includeUnconfigured && byUsername.size > 0) continue
      lane = {
        username: task.assigneeUsername || '__unassigned__',
        displayName: task.assigneeDisplayName || (task.assigneeUsername ? task.assigneeUsername : 'Chưa giao'),
        role: task.assigneeUsername ? 'Sprint member' : 'Unassigned',
        dailyTargetHours: input.thresholds.dailyLogworkTargetHours,
        isConfigured: false,
        totalOpenCount: 0,
        inProgressCount: 0,
        todoCount: 0,
        waitingQaCount: 0,
        doneCount: 0,
        remainingSeconds: 0,
        spentSeconds: 0,
        overdueCount: 0,
        staleCount: 0,
        loadLevel: 'normal',
        loadRatio: 0,
        tasks: [],
      }
      byUsername.set(key, lane)
    }

    lane.tasks.push(task)
    lane.spentSeconds += task.timeSpentSeconds
    if (task.statusBucket === 'done') {
      lane.doneCount += 1
    } else {
      lane.totalOpenCount += 1
      lane.remainingSeconds += task.remainingEstimateSeconds
      if (task.statusBucket === 'in_progress') lane.inProgressCount += 1
      else if (task.statusBucket === 'waiting_qa') lane.waitingQaCount += 1
      else lane.todoCount += 1
      if (task.isOverdue) lane.overdueCount += 1
      if (task.isStale) lane.staleCount += 1
    }
  }

  const lanes = [...byUsername.values()]
  for (const lane of lanes) {
    const load = computeCapacityLoad({
      inProgressCount: lane.inProgressCount,
      remainingSeconds: lane.remainingSeconds,
      overdueCount: lane.overdueCount,
      staleCount: lane.staleCount,
      thresholds: input.thresholds,
    })
    lane.loadLevel = load.level
    lane.loadRatio = load.ratio
  }

  return lanes
}

export function partitionLeaderBoardIssues(input: {
  mappedIssues: readonly LeaderTaskCard[]
  configuredMembers: readonly LeaderMemberConfig[]
  nowMs?: number
}): {
  tasks: LeaderTaskCard[]
  handedOffToQaIssues: LeaderHandedOffQaIssue[]
  outsideSprintCount: number
} {
  const nowMs = input.nowMs ?? Date.now()
  const configuredSet = new Set(
    input.configuredMembers.map((m) => m.username.trim().toLowerCase()).filter(Boolean),
  )
  const restrictToConfigured = configuredSet.size > 0
  const tasks: LeaderTaskCard[] = []
  const handedOffToQaIssues: LeaderHandedOffQaIssue[] = []
  const seen = new Set<string>()

  for (const card of input.mappedIssues) {
    if (seen.has(card.key)) continue
    seen.add(card.key)
    if (!restrictToConfigured) {
      tasks.push(card)
      continue
    }
    const assigneeLower = (card.assigneeUsername ?? '').trim().toLowerCase()
    if (assigneeLower && configuredSet.has(assigneeLower)) {
      tasks.push(card)
      continue
    }
    if (card.inOpenSprint && assigneeLower) {
      const updatedMs = parseTimestampInTimezoneOffset(card.updated)
      const waitingDays = updatedMs != null ? daysBetween(updatedMs, nowMs) : 0
      handedOffToQaIssues.push({
        ...card,
        currentHolderUsername: card.assigneeUsername,
        currentHolderDisplayName: card.assigneeDisplayName,
        waitingDays,
      })
    }
  }

  const outsideSprintCount = tasks.filter((t) => !t.inOpenSprint && t.statusBucket !== 'done').length
  return { tasks, handedOffToQaIssues, outsideSprintCount }
}

export function buildSprintHealth(
  sprint: ParsedSprint | null,
  tasks: readonly LeaderTaskCard[],
  handedOffToQaIssues: readonly LeaderHandedOffQaIssue[] = [],
): LeaderSprintHealth {
  const combined = handedOffToQaIssues.length > 0 ? [...tasks, ...handedOffToQaIssues] : [...tasks]
  const openSprintTasks = sprint ? combined.filter((t) => t.inOpenSprint) : []
  const scopeTasks = sprint && openSprintTasks.length > 0 ? openSprintTasks : combined
  const hasSprintStart = Boolean(sprint?.startDate && parseTimestampInTimezoneOffset(sprint.startDate) != null)

  let done = 0
  let waitingQa = 0
  let inProgress = 0
  let todo = 0
  let scopeCreepCount = 0
  let staleCount = 0
  let overdueCount = 0
  let totalRemainingSeconds = 0

  for (const task of scopeTasks) {
    if (task.statusBucket === 'done') done += 1
    else if (task.statusBucket === 'waiting_qa') waitingQa += 1
    else if (task.statusBucket === 'in_progress') inProgress += 1
    else todo += 1

    if (hasSprintStart && task.isScopeCreep) scopeCreepCount += 1
    if (task.statusBucket !== 'done') {
      totalRemainingSeconds += task.remainingEstimateSeconds
      if (task.isStale) staleCount += 1
      if (task.isOverdue) overdueCount += 1
    }
  }

  const totalTasks = scopeTasks.length
  const scopeCreepPercent = totalTasks > 0 && hasSprintStart ? Math.round((scopeCreepCount / totalTasks) * 100) : 0

  return {
    sprint: sprint
      ? {
          id: sprint.id,
          name: sprint.name,
          state: sprint.state,
          startDate: sprint.startDate,
          endDate: sprint.endDate,
          goal: sprint.goal,
        }
      : null,
    sprintName: sprint?.name ?? null,
    sprintStartDate: sprint?.startDate ?? null,
    sprintEndDate: sprint?.endDate ?? null,
    totalTasks,
    counts: { done, waitingQa, inProgress, todo },
    scopeCreepCount,
    scopeCreepPercent,
    staleCount,
    overdueCount,
    totalRemainingSeconds,
  }
}

export function buildTriageQueue(input: {
  rawIssues: readonly RawLeaderIssue[]
  jiraBaseUrl: string
  sprintFieldId: string | null
  thresholds: LeaderThresholdsConfig
  baUsers: readonly LeaderBaUserConfig[]
  nowMs?: number
}): LeaderTriageItem[] {
  const nowMs = input.nowMs ?? Date.now()
  const todayIso = dateInTimezoneOffset(nowMs, DEFAULT_LOCAL_OFFSET_MINUTES) ?? '1970-01-01'
  const seen = new Set<string>()
  const baNameByUser = new Map<string, string>()
  for (const ba of input.baUsers) {
    baNameByUser.set(ba.username.trim().toLowerCase(), ba.displayName.trim() || ba.username.trim())
  }

  const items: LeaderTriageItem[] = []
  for (const raw of input.rawIssues) {
    const card = mapRawLeaderIssue({
      raw,
      jiraBaseUrl: input.jiraBaseUrl,
      sprintFieldId: input.sprintFieldId,
      activeSprintStartMs: null,
      thresholds: input.thresholds,
      nowMs,
      todayIso,
    })
    if (!card || seen.has(card.key)) continue
    seen.add(card.key)
    const createdMs = card.created ? parseJiraStarted(card.created)?.getTime() ?? null : null
    const waitingHours = createdMs != null && nowMs > createdMs ? Math.floor((nowMs - createdMs) / 3600_000) : 0
    const reporterDisplayName =
      (card.reporterUsername ? baNameByUser.get(card.reporterUsername.toLowerCase()) : null) ??
      card.reporterDisplayName
    const leaderActionReasons = evaluateLeaderTaskActionReasons({
      statusBucket: card.statusBucket,
      inActiveSprint: card.inActiveSprint,
      isStaleReview: card.isStaleReview,
      staleDays: card.staleDays,
      isOverdue: card.isOverdue,
      overdueDays: card.overdueDays,
      missingEstimate: card.missingEstimate,
      missingDueDate: card.missingDueDate,
      isTriage: true,
    })
    items.push({
      ...card,
      reporterDisplayName,
      needsLeaderAction: true,
      leaderActionReasons,
      waitingHours,
      dedupeKey: `leader:triage:${card.key}:${card.created || 'unknown'}`,
    })
  }
  return items
}

export function buildTriageNotificationEvents(items: readonly LeaderTriageItem[]): JiraNotificationInput[] {
  return items.map((item) => ({
    type: 'issue_updated',
    issueKey: item.key,
    issueSummary: item.summary,
    dedupeKey: item.dedupeKey,
    message: item.reporterDisplayName
      ? `BA ${item.reporterDisplayName} gửi task mới cần điều phối`
      : 'Task mới từ BA đang chờ điều phối',
    notify: true,
  }))
}
