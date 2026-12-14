import type { LeaderMemberConfig, LeaderThresholdsConfig } from '../config'
import { addIsoDays, isIsoDate } from './jira-sprint'
import { DEFAULT_LOCAL_OFFSET_MINUTES, dateInTimezoneOffset } from './jira-time'
import { escapeJqlString } from './jql'
import { formatJqlUsernameList } from './leader-board'

export const MAX_COMPLIANCE_RANGE_DAYS = 31
export const WORKLOG_FETCH_CONCURRENCY = 3

export type LeaderComplianceStatus = 'complete' | 'partial' | 'missing' | 'weekend' | 'future'

export type LeaderComplianceDayColumn = {
  date: string
  weekday: number
  label: string
  isWeekend: boolean
  isToday: boolean
  isFuture: boolean
}

export type LeaderComplianceCell = {
  date: string
  loggedSeconds: number
  targetSeconds: number
  status: LeaderComplianceStatus
}

export type LeaderComplianceMemberRow = {
  username: string
  displayName: string
  role: string
  dailyTargetHours: number
  dailyTargetSeconds: number
  cells: LeaderComplianceCell[]
  totalLoggedSeconds: number
  totalTargetSeconds: number
  complianceRate: number
  completeDaysCount: number
  partialDaysCount: number
  missingDaysCount: number
  streakDays: number
}

export type LeaderOverEstimateIssue = {
  issueKey: string
  summary: string
  statusName: string
  issueType: string
  assigneeUsername: string | null
  assigneeDisplayName: string | null
  originalEstimateSeconds: number
  spentSeconds: number
  overrunSeconds: number
  overrunPercent: number
  jiraUrl: string
}

export type LeaderComplianceSummary = {
  totalLoggedSeconds: number
  totalTargetSeconds: number
  complianceRate: number
  elapsedWorkdaysCount: number
  completeCells: number
  partialCells: number
  missingCells: number
  fullyCompliantMembersCount: number
  bestStreakDays: number
  todayLoggedMembersCount: number
  todayCompleteMembersCount: number
  totalMembersCount: number
}

export type LeaderLogworkComplianceResponse = {
  projectKey: string
  from: string
  to: string
  today: string
  days: LeaderComplianceDayColumn[]
  members: LeaderComplianceMemberRow[]
  overEstimateIssues: LeaderOverEstimateIssue[]
  summary: LeaderComplianceSummary
  cache: {
    cached: boolean
    fetchedAt: string
    ttlSeconds: number
  }
  warnings: string[]
}

export type RawJiraWorklogAuthor = {
  name?: string
  key?: string
  emailAddress?: string
  displayName?: string
  accountId?: string
}

export type RawJiraWorklogEntry = {
  id?: string
  started?: string
  timeSpentSeconds?: number
  author?: RawJiraWorklogAuthor
  updateAuthor?: RawJiraWorklogAuthor
}

export type RawComplianceIssue = {
  key?: string
  fields?: {
    summary?: string
    status?: { name?: string }
    issuetype?: { name?: string }
    assignee?: RawJiraWorklogAuthor | null
    timeoriginalestimate?: number | null
    timeestimate?: number | null
    timespent?: number | null
    timetracking?: {
      originalEstimateSeconds?: number | null
      remainingEstimateSeconds?: number | null
      timeSpentSeconds?: number | null
    }
    worklog?: {
      startAt?: number
      maxResults?: number
      total?: number
      worklogs?: RawJiraWorklogEntry[]
    }
  }
}

const WEEKDAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const

function isoWeekday(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay()
}

function diffIsoDaysInclusive(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number)
  const [ty, tm, td] = to.split('-').map(Number)
  const start = Date.UTC(fy!, fm! - 1, fd!)
  const end = Date.UTC(ty!, tm! - 1, td!)
  return Math.floor((end - start) / (24 * 3600_000)) + 1
}

/** Tính tuần làm việc mặc định (Thứ 2 -> Thứ 6) của `todayIso` (+0700). */
export function getWorkWeekRange(todayIso: string): { from: string; to: string } {
  const dow = isoWeekday(todayIso) // 0=CN, 1=T2 ... 6=T7
  const diffToMonday = dow === 0 ? -6 : 1 - dow
  const monday = addIsoDays(todayIso, diffToMonday) ?? todayIso
  const friday = addIsoDays(monday, 4) ?? monday
  return { from: monday, to: friday }
}

export function resolveComplianceDateRange(input: {
  from?: string | null
  to?: string | null
  nowMs?: number
  offsetMinutes?: number
}): { from: string; to: string; today: string } {
  const nowMs = input.nowMs ?? Date.now()
  const offsetMinutes = input.offsetMinutes ?? DEFAULT_LOCAL_OFFSET_MINUTES
  const today = dateInTimezoneOffset(nowMs, offsetMinutes) ?? '1970-01-01'
  const rawFrom = (input.from ?? '').trim()
  const rawTo = (input.to ?? '').trim()

  if (!rawFrom && !rawTo) {
    const week = getWorkWeekRange(today)
    return { from: week.from, to: week.to, today }
  }

  const from = rawFrom || rawTo
  const to = rawTo || rawFrom

  if (!isIsoDate(from) || !isIsoDate(to)) {
    throw new Error('Khoảng ngày không hợp lệ (định dạng bắt buộc YYYY-MM-DD)')
  }
  if (from > to) {
    throw new Error('Ngày bắt đầu (from) không được lớn hơn ngày kết thúc (to)')
  }
  const span = diffIsoDaysInclusive(from, to)
  if (span > MAX_COMPLIANCE_RANGE_DAYS) {
    throw new Error(`Khoảng ngày tối đa là ${MAX_COMPLIANCE_RANGE_DAYS} ngày để tránh tải quá mức Jira DC`)
  }
  return { from, to, today }
}

export function buildComplianceDays(from: string, to: string, todayIso: string): LeaderComplianceDayColumn[] {
  const span = diffIsoDaysInclusive(from, to)
  const days: LeaderComplianceDayColumn[] = []
  for (let i = 0; i < span; i += 1) {
    const date = addIsoDays(from, i)
    if (!date) break
    const weekday = isoWeekday(date)
    const parts = date.split('-')
    const label = `${WEEKDAY_SHORT[weekday]} ${parts[2]}/${parts[1]}`
    days.push({
      date,
      weekday,
      label,
      isWeekend: weekday === 0 || weekday === 6,
      isToday: date === todayIso,
      isFuture: date > todayIso,
    })
  }
  return days
}

/**
 * Sinh câu JQL 3 gộp cho Team Logwork Compliance.
 * Trả về `null` khi `memberUsernames` rỗng để tuyệt đối không sinh `worklogAuthor in ()`.
 */
export function buildTeamLogworkComplianceJql(
  projectKey: string,
  from: string,
  to: string,
  memberUsernames: readonly string[],
): string | null {
  const authorList = formatJqlUsernameList(memberUsernames)
  if (!authorList) return null
  const safeProject = escapeJqlString(projectKey.trim().toUpperCase())
  return `project = "${safeProject}" AND worklogDate >= "${from}" AND worklogDate <= "${to}" AND worklogAuthor in (${authorList})`
}

export function extractIssueWorklogState(raw: RawComplianceIssue): {
  issueKey: string
  inlineWorklogs: RawJiraWorklogEntry[]
  total: number
  maxResults: number
  needsPagination: boolean
} | null {
  const issueKey = (raw.key ?? '').trim().toUpperCase()
  if (!issueKey) return null
  const wl = raw.fields?.worklog
  const inlineWorklogs = Array.isArray(wl?.worklogs) ? wl.worklogs : []
  const total = typeof wl?.total === 'number' && Number.isFinite(wl.total) ? wl.total : inlineWorklogs.length
  const maxResults =
    typeof wl?.maxResults === 'number' && Number.isFinite(wl.maxResults) ? wl.maxResults : inlineWorklogs.length
  const needsPagination = total > maxResults || total > inlineWorklogs.length
  return { issueKey, inlineWorklogs, total, maxResults, needsPagination }
}

/** Chạy song song có giới hạn concurrency (mặc định 3) giữ nguyên thứ tự kết quả. */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const capped = Math.max(1, Math.min(4, Math.floor(limit || WORKLOG_FETCH_CONCURRENCY)))
  const results = new Array<R>(items.length)
  let nextIndex = 0

  async function runWorker(): Promise<void> {
    while (true) {
      const idx = nextIndex
      if (idx >= items.length) return
      nextIndex += 1
      results[idx] = await worker(items[idx]!, idx)
    }
  }

  const workerCount = Math.min(capped, items.length)
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  return results
}

function asSeconds(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
}

function resolveMemberMatch(
  author: RawJiraWorklogAuthor | undefined,
  memberLookup: ReadonlyMap<string, string>,
): string | null {
  if (!author) return null
  const candidates = [author.name, author.key, author.emailAddress, author.accountId]
  for (const raw of candidates) {
    const clean = (raw ?? '').trim().toLowerCase()
    if (!clean) continue
    const matched = memberLookup.get(clean)
    if (matched) return matched
  }
  return null
}

export function buildLogworkComplianceMatrix(input: {
  configuredMembers: readonly LeaderMemberConfig[]
  thresholds: LeaderThresholdsConfig
  issues: readonly RawComplianceIssue[]
  worklogsByIssue: ReadonlyMap<string, readonly RawJiraWorklogEntry[]>
  from: string
  to: string
  today: string
  jiraBaseUrl: string
  offsetMinutes?: number
}): {
  days: LeaderComplianceDayColumn[]
  members: LeaderComplianceMemberRow[]
  overEstimateIssues: LeaderOverEstimateIssue[]
  summary: LeaderComplianceSummary
} {
  const offsetMinutes = input.offsetMinutes ?? DEFAULT_LOCAL_OFFSET_MINUTES
  const days = buildComplianceDays(input.from, input.to, input.today)
  const daySet = new Set(days.map((d) => d.date))

  const uniqueMembers: LeaderMemberConfig[] = []
  const memberLookup = new Map<string, string>() // lower -> canonical lower username
  for (const m of input.configuredMembers) {
    const uname = m.username.trim()
    if (!uname) continue
    const lower = uname.toLowerCase()
    if (memberLookup.has(lower)) continue
    memberLookup.set(lower, lower)
    uniqueMembers.push({
      username: uname,
      displayName: m.displayName.trim() || uname,
      role: m.role?.trim() ?? '',
      dailyTargetHours: m.dailyTargetHours ?? input.thresholds.dailyLogworkTargetHours,
    })
  }

  // memberLower -> (isoDate -> totalSeconds)
  const loggedByMemberDay = new Map<string, Map<string, number>>()
  for (const m of uniqueMembers) {
    loggedByMemberDay.set(m.username.toLowerCase(), new Map<string, number>())
  }

  const seenIssues = new Set<string>()
  const overEstimateIssues: LeaderOverEstimateIssue[] = []
  const baseUrl = input.jiraBaseUrl.replace(/\/+$/, '')

  for (const issue of input.issues) {
    const issueKey = (issue.key ?? '').trim().toUpperCase()
    if (!issueKey || seenIssues.has(issueKey)) continue
    seenIssues.add(issueKey)

    const fields = issue.fields ?? {}
    const origSec =
      asSeconds(fields.timeoriginalestimate) || asSeconds(fields.timetracking?.originalEstimateSeconds)
    const spentSec = asSeconds(fields.timespent) || asSeconds(fields.timetracking?.timeSpentSeconds)

    if (origSec > 0 && spentSec > origSec) {
      const overrunSeconds = spentSec - origSec
      const overrunPercent = Math.round((overrunSeconds / origSec) * 100)
      const assigneeUser = fields.assignee
      const assigneeUsername =
        (assigneeUser?.name || assigneeUser?.key || assigneeUser?.emailAddress || assigneeUser?.accountId || '').trim() ||
        null
      const assigneeDisplayName = (assigneeUser?.displayName || assigneeUsername || '').trim() || null
      overEstimateIssues.push({
        issueKey,
        summary: (fields.summary ?? '').trim(),
        statusName: (fields.status?.name ?? 'Unknown').trim(),
        issueType: (fields.issuetype?.name ?? 'Task').trim(),
        assigneeUsername,
        assigneeDisplayName,
        originalEstimateSeconds: origSec,
        spentSeconds: spentSec,
        overrunSeconds,
        overrunPercent,
        jiraUrl: `${baseUrl}/browse/${issueKey}`,
      })
    }

    const entries = input.worklogsByIssue.get(issueKey) ?? (Array.isArray(fields.worklog?.worklogs) ? fields.worklog.worklogs : [])
    const seenWorklogIds = new Set<string>()
    for (const entry of entries) {
      const wid = (entry.id ?? '').trim()
      if (wid) {
        if (seenWorklogIds.has(wid)) continue
        seenWorklogIds.add(wid)
      }
      const seconds = asSeconds(entry.timeSpentSeconds)
      if (seconds <= 0) continue
      const memberLower = resolveMemberMatch(entry.author ?? entry.updateAuthor, memberLookup)
      if (!memberLower) continue
      const isoDate = dateInTimezoneOffset(entry.started, offsetMinutes)
      if (!isoDate || !daySet.has(isoDate)) continue

      const dayMap = loggedByMemberDay.get(memberLower)!
      dayMap.set(isoDate, (dayMap.get(isoDate) ?? 0) + seconds)
    }
  }

  overEstimateIssues.sort((a, b) => b.overrunSeconds - a.overrunSeconds || b.overrunPercent - a.overrunPercent)

  const elapsedWorkdaysCount = days.filter((d) => !d.isWeekend && !d.isFuture).length
  const hasTodayInRange = days.some((d) => d.isToday)

  let teamLoggedSeconds = 0
  let teamTargetSeconds = 0
  let completeCells = 0
  let partialCells = 0
  let missingCells = 0
  let fullyCompliantMembersCount = 0
  let bestStreakDays = 0
  let todayLoggedMembersCount = 0
  let todayCompleteMembersCount = 0

  const members: LeaderComplianceMemberRow[] = uniqueMembers.map((member) => {
    const dailyTargetHours = member.dailyTargetHours || input.thresholds.dailyLogworkTargetHours || 9
    const dailyTargetSeconds = Math.round(dailyTargetHours * 3600)
    const dayMap = loggedByMemberDay.get(member.username.toLowerCase()) ?? new Map<string, number>()

    let totalLoggedSeconds = 0
    let completeDaysCount = 0
    let partialDaysCount = 0
    let missingDaysCount = 0
    let currentStreak = 0

    const cells: LeaderComplianceCell[] = days.map((day) => {
      const loggedSeconds = dayMap.get(day.date) ?? 0
      totalLoggedSeconds += loggedSeconds

      let status: LeaderComplianceStatus
      if (day.isWeekend) {
        status = 'weekend'
      } else if (day.isFuture) {
        status = 'future'
      } else if (loggedSeconds >= dailyTargetSeconds) {
        status = 'complete'
        completeDaysCount += 1
        completeCells += 1
        currentStreak += 1
      } else if (loggedSeconds > 0) {
        status = 'partial'
        partialDaysCount += 1
        partialCells += 1
        currentStreak = 0
      } else {
        status = 'missing'
        missingDaysCount += 1
        missingCells += 1
        currentStreak = 0
      }

      if (day.isToday) {
        if (loggedSeconds > 0) todayLoggedMembersCount += 1
        if (loggedSeconds >= dailyTargetSeconds) todayCompleteMembersCount += 1
      }

      return {
        date: day.date,
        loggedSeconds,
        targetSeconds: day.isWeekend ? 0 : dailyTargetSeconds,
        status,
      }
    })

    const totalTargetSeconds = elapsedWorkdaysCount * dailyTargetSeconds
    const complianceRate =
      totalTargetSeconds > 0 ? Math.min(100, Math.round((totalLoggedSeconds / totalTargetSeconds) * 100)) : 100

    if (elapsedWorkdaysCount > 0 && missingDaysCount === 0 && partialDaysCount === 0) {
      fullyCompliantMembersCount += 1
    }
    if (currentStreak > bestStreakDays) {
      bestStreakDays = currentStreak
    }

    teamLoggedSeconds += totalLoggedSeconds
    teamTargetSeconds += totalTargetSeconds

    return {
      username: member.username,
      displayName: member.displayName,
      role: member.role,
      dailyTargetHours,
      dailyTargetSeconds,
      cells,
      totalLoggedSeconds,
      totalTargetSeconds,
      complianceRate,
      completeDaysCount,
      partialDaysCount,
      missingDaysCount,
      streakDays: currentStreak,
    }
  })

  const complianceRate =
    teamTargetSeconds > 0 ? Math.min(100, Math.round((teamLoggedSeconds / teamTargetSeconds) * 100)) : 100

  return {
    days,
    members,
    overEstimateIssues,
    summary: {
      totalLoggedSeconds: teamLoggedSeconds,
      totalTargetSeconds: teamTargetSeconds,
      complianceRate,
      elapsedWorkdaysCount,
      completeCells,
      partialCells,
      missingCells,
      fullyCompliantMembersCount,
      bestStreakDays,
      todayLoggedMembersCount: hasTodayInRange ? todayLoggedMembersCount : 0,
      todayCompleteMembersCount: hasTodayInRange ? todayCompleteMembersCount : 0,
      totalMembersCount: members.length,
    },
  }
}
