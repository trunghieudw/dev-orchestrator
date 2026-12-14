import type { LeaderBaUserConfig, LeaderMemberConfig, LeaderThresholdsConfig } from '../config'
import type { JiraNotificationInput } from '../services/jira-notifications.service'
import { parseJiraStarted, localDateString } from './jira-time'
import { parseSprintValue, pickActiveSprint, type ParsedSprint } from './jira-sprint'
import { escapeJqlString } from './jql'

export type LeaderStatusBucket = 'todo' | 'in_progress' | 'waiting_qa' | 'done'
export type CapacityLoadLevel = 'normal' | 'warning' | 'overloaded'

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
  isScopeCreep: boolean
  isStale: boolean
  staleDays: number
  staleReason: string | null
  isOverdue: boolean
  overdueDays: number
  missingEstimate: boolean
  missingDueDate: boolean
  jiraUrl: string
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
  totalTasks: number
  counts: {
    done: number
    waitingQa: number
    inProgress: number
    todo: number
  }
  scopeCreepCount: number
  staleCount: number
  overdueCount: number
  totalRemainingSeconds: number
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

export function buildTeamWorkloadJql(projectKey: string, memberUsernames: readonly string[]): string {
  const safeProject = escapeJqlString(projectKey.trim().toUpperCase())
  const memberList = formatJqlUsernameList(memberUsernames)
  if (!memberList) {
    return `project = "${safeProject}" AND sprint in openSprints() ORDER BY priority DESC, updated DESC`
  }
  return `project = "${safeProject}" AND (sprint in openSprints() OR (assignee in (${memberList}) AND statusCategory != Done)) ORDER BY priority DESC, updated DESC`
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
  if (
    /chờ\s*kiểm|đang\s*kiểm|kiểm\s*thử|in\s*review|code\s*review|ready\s*for\s*(qa|test)|\bqa\b|\buat\b|\btesting\b/i.test(
      normalized,
    )
  ) {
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
  const inActiveSprint = sprints.some((sprint) => (sprint.state ?? '').toUpperCase() === 'ACTIVE')

  const createdMs = created ? parseJiraStarted(created)?.getTime() ?? null : null
  const isScopeCreep = Boolean(
    inActiveSprint &&
      input.activeSprintStartMs != null &&
      createdMs != null &&
      createdMs > input.activeSprintStartMs,
  )

  const updatedMs = updated ? parseJiraStarted(updated)?.getTime() ?? null : null
  const idleDays = updatedMs != null ? daysBetween(updatedMs, input.nowMs) : 0
  let isStale = false
  let staleReason: string | null = null
  if (statusBucket === 'in_progress' && idleDays >= input.thresholds.staleInProgressDays) {
    isStale = true
    staleReason = `In Progress quá ${idleDays} ngày`
  } else if (statusBucket === 'waiting_qa' && idleDays >= input.thresholds.staleReviewDays) {
    isStale = true
    staleReason = `Chờ kiểm quá ${idleDays} ngày`
  }

  const overdueDays = dueDateOverdueDays(dueDate, input.todayIso, statusBucket)
  const isOverdue = overdueDays > 0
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
    inActiveSprint,
    isScopeCreep,
    isStale,
    staleDays: isStale ? idleDays : 0,
    staleReason,
    isOverdue,
    overdueDays,
    missingEstimate: originalEstimateSeconds <= 0 && remainingEstimateSeconds <= 0,
    missingDueDate: !dueDate,
    jiraUrl: `${base}/browse/${key}`,
  }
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
}): LeaderMemberCapacity[] {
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

export function buildSprintHealth(
  sprint: ParsedSprint | null,
  tasks: readonly LeaderTaskCard[],
): LeaderSprintHealth {
  let done = 0
  let waitingQa = 0
  let inProgress = 0
  let todo = 0
  let scopeCreepCount = 0
  let staleCount = 0
  let overdueCount = 0
  let totalRemainingSeconds = 0

  for (const task of tasks) {
    if (task.statusBucket === 'done') done += 1
    else if (task.statusBucket === 'waiting_qa') waitingQa += 1
    else if (task.statusBucket === 'in_progress') inProgress += 1
    else todo += 1

    if (task.isScopeCreep) scopeCreepCount += 1
    if (task.statusBucket !== 'done') {
      totalRemainingSeconds += task.remainingEstimateSeconds
      if (task.isStale) staleCount += 1
      if (task.isOverdue) overdueCount += 1
    }
  }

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
    totalTasks: tasks.length,
    counts: { done, waitingQa, inProgress, todo },
    scopeCreepCount,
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
  const todayIso = localDateString(new Date(nowMs))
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
    items.push({
      ...card,
      reporterDisplayName,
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
