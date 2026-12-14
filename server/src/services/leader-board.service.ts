import { getConfig, normalizeIssueKey, type LeaderModeConfig } from '../config'
import { withActiveSubmission } from '../utils/active-submissions'
import { ApiError, axiosFailure, createPatClient } from '../utils/http'
import {
  DEFAULT_LOCAL_OFFSET_MINUTES,
  dateInTimezoneOffset,
  parseTimestampInTimezoneOffset,
} from '../utils/jira-time'
import { isIsoDate } from '../utils/jira-sprint'
import {
  applyLeaderBoardFilter,
  buildBaTriageJql,
  buildBottleneckSummary,
  buildMemberCapacities,
  buildRhythmHighlights,
  buildSprintHealth,
  buildTeamWorkloadJql,
  buildTriageNotificationEvents,
  buildTriageQueue,
  countNeedsLeaderAction,
  extractSprintSnapshot,
  mapRawLeaderIssue,
  partitionLeaderBoardIssues,
  type LeaderBoardFilter,
  type LeaderBottleneckSummary,
  type LeaderHandedOffQaIssue,
  type LeaderJiraUser,
  type LeaderMemberCapacity,
  type LeaderRhythmHighlights,
  type LeaderSprintHealth,
  type LeaderTaskCard,
  type LeaderTodayLogworkProgress,
  type LeaderTriageItem,
  type RawLeaderIssue,
} from '../utils/leader-board'
import {
  buildLeaderStandupDigest,
  type LeaderStandupDigestMode,
  type LeaderStandupDigestResponse,
} from '../utils/leader-standup-digest'
import { getPreviousWorkDay } from '../utils/workday'
import {
  WORKLOG_FETCH_CONCURRENCY,
  buildLogworkComplianceMatrix,
  buildTeamLogworkComplianceJql,
  extractIssueWorklogState,
  resolveComplianceDateRange,
  runWithConcurrency,
  type LeaderLogworkComplianceResponse,
  type RawComplianceIssue,
  type RawJiraWorklogEntry,
} from '../utils/leader-logwork-compliance'
import {
  buildMyPermissionsParams,
  evaluateLeaderCapabilities,
  type LeaderCapabilities,
  type RawJiraPermissionItem,
} from '../utils/leader-permissions'
import { invalidateActivityCache } from './activity.service'
import { readDailyConfig } from './daily-config.service'
import { eventHub } from './event-hub'
import { appendJiraNotifications, dismissTriageNotificationsForIssue } from './jira-notifications.service'
import { recordLocalMutation } from './jira-sync.service'
import {
  addComment,
  assignIssueToUser,
  getSprintFieldId,
  transitionIssue,
} from './jira.service'
import { resolveEffectiveProjectKey } from './leader-config.service'

export const LEADER_CAPABILITIES_CACHE_TTL_MS = 90_000
export const LEADER_BOARD_CACHE_TTL_MS = 90_000
export const LEADER_COMPLIANCE_CACHE_TTL_MS = 90_000
const LEADER_MAX_SEARCH_PAGES = 4
const LEADER_PAGE_SIZE = 100

const COMPLIANCE_WORKLOG_FIELDS = [
  'summary',
  'assignee',
  'status',
  'issuetype',
  'timeoriginalestimate',
  'timeestimate',
  'timespent',
  'worklog',
].join(',')

const BASE_LEADER_FIELDS = [
  'summary',
  'status',
  'assignee',
  'reporter',
  'priority',
  'duedate',
  'timeoriginalestimate',
  'timeestimate',
  'timespent',
  'updated',
  'created',
  'issuetype',
] as const

export type LeaderBoardResponse = {
  projectKey: string
  capabilities: LeaderCapabilities
  sprintHealth: LeaderSprintHealth
  bottlenecks: LeaderBottleneckSummary
  rhythmHighlights: LeaderRhythmHighlights
  needsLeaderActionCount: number
  outsideSprintCount: number
  activeFilter: LeaderBoardFilter
  members: LeaderMemberCapacity[]
  triageQueue: LeaderTriageItem[]
  tasks: LeaderTaskCard[]
  handedOffToQaIssues: LeaderHandedOffQaIssue[]
  cache: {
    cached: boolean
    fetchedAt: string
    ttlSeconds: number
  }
  warnings: string[]
}

export type LeaderComplianceIo = {
  now?: () => number
  getLeaderConfig?: () => LeaderModeConfig
  resolveProjectKey?: (explicit?: string | null) => Promise<string>
  getJiraBaseUrl?: () => string
  searchIssues?: (jql: string, fields: string) => Promise<RawComplianceIssue[]>
  fetchIssueWorklogs?: (issueKey: string) => Promise<RawJiraWorklogEntry[]>
  worklogConcurrency?: number
}

export type LeaderStepResult = {
  ok: boolean
  detail?: string
  error?: string
}

export type LeaderActionResult = {
  ok: boolean
  partial: boolean
  issueKey: string
  steps: {
    assign?: LeaderStepResult
    fields?: LeaderStepResult
    transition?: LeaderStepResult
    comment?: LeaderStepResult
  }
  warnings: string[]
}

export type LeaderCapabilitiesIo = {
  now?: () => number
  getLeaderConfig?: () => LeaderModeConfig
  resolveProjectKey?: (explicit?: string | null) => Promise<string>
  hasJiraPat?: () => boolean
  fetchPermissions?: (projectKey: string, permissionsParam: string) => Promise<Record<string, RawJiraPermissionItem | undefined>>
}

export type LeaderBoardIo = LeaderCapabilitiesIo & {
  getJiraBaseUrl?: () => string
  getSprintFieldId?: () => Promise<string | null>
  searchIssues?: (jql: string, fields: string) => Promise<RawLeaderIssue[]>
  appendNotifications?: typeof appendJiraNotifications
}

export type LeaderStandupDigestIo = LeaderBoardIo &
  LeaderComplianceIo & {
    getWorkCalendar?: () =>
      | { workDays: readonly number[]; skipDates: readonly string[] }
      | Promise<{ workDays: readonly number[]; skipDates: readonly string[] }>
    getBoard?: (opts: { projectKey?: string; refresh?: boolean }) => Promise<LeaderBoardResponse>
    getCompliance?: (opts: {
      projectKey?: string
      from: string
      to: string
      refresh?: boolean
    }) => Promise<LeaderLogworkComplianceResponse>
  }

export type LeaderMutationIo = {
  assignIssue?: (issueKey: string, username: string) => Promise<void>
  updateIssueFields?: (issueKey: string, fields: { priorityName?: string; dueDate?: string | null }) => Promise<void>
  transitionIssue?: (issueKey: string, transitionId: string) => Promise<void>
  addComment?: (issueKey: string, body: string) => Promise<void>
  recordMutation?: typeof recordLocalMutation
  dismissTriageNotifications?: typeof dismissTriageNotificationsForIssue
  invalidateCaches?: () => void
}

type CacheEntry<T> = {
  key: string
  expiresAt: number
  value: T
}

let capabilitiesCache: CacheEntry<LeaderCapabilities> | null = null
let boardCache: CacheEntry<LeaderBoardResponse> | null = null
const complianceCache = new Map<string, CacheEntry<LeaderLogworkComplianceResponse>>()

eventHub.subscribe((event) => {
  if (event === 'jira:sync-events') {
    boardCache = null
    complianceCache.clear()
  }
})

export function invalidateLeaderCapabilitiesCache(): void {
  capabilitiesCache = null
}

export function invalidateLeaderBoardCache(): void {
  boardCache = null
}

export function invalidateLeaderComplianceCache(): void {
  complianceCache.clear()
}

export function invalidateLeaderCaches(): void {
  capabilitiesCache = null
  boardCache = null
  complianceCache.clear()
}

function getJiraPatClient() {
  const cfg = getConfig()
  if (!cfg.jiraPat) {
    throw new ApiError(503, 'Thiếu JIRA_PAT', 'Vui lòng cấu hình JIRA_PAT trước khi sử dụng Leader Board.')
  }
  return createPatClient(cfg.jiraBaseUrl, cfg.jiraPat, cfg.allowSelfSignedSsl)
}

async function defaultFetchMyPermissions(
  projectKey: string,
  permissionsParam: string,
): Promise<Record<string, RawJiraPermissionItem | undefined>> {
  const res = await getJiraPatClient().get<{ permissions?: Record<string, RawJiraPermissionItem | undefined> }>(
    '/rest/api/2/mypermissions',
    {
      params: {
        projectKey,
        permissions: permissionsParam,
      },
    },
  )
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  if (typeof res.data === 'string' && /<html|<!doctype/i.test(res.data)) {
    throw new ApiError(502, 'Jira trả về trang HTML thay vì JSON')
  }
  return res.data?.permissions ?? {}
}

async function defaultSearchLeaderIssues(jql: string, fields: string): Promise<RawLeaderIssue[]> {
  const client = getJiraPatClient()
  const issues: RawLeaderIssue[] = []
  let startAt = 0
  for (let page = 0; page < LEADER_MAX_SEARCH_PAGES; page += 1) {
    const res = await client.get<{ issues?: RawLeaderIssue[]; total?: number }>('/rest/api/2/search', {
      params: { jql, fields, startAt, maxResults: LEADER_PAGE_SIZE },
    })
    if (res.status >= 400) throw axiosFailure(res.status, res.data)
    const batch = Array.isArray(res.data?.issues) ? res.data.issues : []
    issues.push(...batch)
    startAt += batch.length
    const total = typeof res.data?.total === 'number' ? res.data.total : startAt
    if (batch.length === 0 || startAt >= total) break
  }
  return issues
}

async function defaultUpdateLeaderIssueFields(
  issueKey: string,
  input: { priorityName?: string; dueDate?: string | null },
): Promise<void> {
  const key = normalizeIssueKey(issueKey)
  const fields: Record<string, unknown> = {}
  if (input.priorityName?.trim()) {
    fields.priority = { name: input.priorityName.trim() }
  }
  if (input.dueDate !== undefined) {
    fields.duedate = input.dueDate ? input.dueDate.trim() : null
  }
  if (Object.keys(fields).length === 0) return
  const res = await getJiraPatClient().put(`/rest/api/2/issue/${encodeURIComponent(key)}`, { fields })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  recordLocalMutation(key, { touched: true })
}

export async function getLeaderCapabilities(
  options?: { projectKey?: string; refresh?: boolean },
  io: LeaderCapabilitiesIo = {},
): Promise<LeaderCapabilities> {
  const useSharedCache = Object.keys(io).length === 0
  const nowMs = (io.now ?? Date.now)()
  const leaderCfg = (io.getLeaderConfig ?? (() => getConfig().leaderMode))()
  const projectKey = await (io.resolveProjectKey ?? resolveEffectiveProjectKey)(options?.projectKey)
  const cacheKey = `${leaderCfg.mode}|${projectKey}`

  if (useSharedCache && !options?.refresh && capabilitiesCache && capabilitiesCache.key === cacheKey && capabilitiesCache.expiresAt > nowMs) {
    return { ...capabilitiesCache.value, source: 'cache' }
  }

  const checkedAt = new Date(nowMs).toISOString()

  if (!projectKey) {
    const result = evaluateLeaderCapabilities({
      mode: leaderCfg.mode,
      projectKey: '',
      rawPermissions: null,
      source: 'unconfigured',
      checkedAt,
    })
    if (useSharedCache) capabilitiesCache = { key: cacheKey, expiresAt: nowMs + LEADER_CAPABILITIES_CACHE_TTL_MS, value: result }
    return result
  }

  const hasPat = (io.hasJiraPat ?? (() => Boolean(getConfig().jiraPat)))()
  if (!hasPat) {
    const result = evaluateLeaderCapabilities({
      mode: leaderCfg.mode,
      projectKey,
      rawPermissions: null,
      source: 'unconfigured',
      checkedAt,
      error: 'Chưa cấu hình JIRA_PAT',
    })
    if (useSharedCache) capabilitiesCache = { key: cacheKey, expiresAt: nowMs + LEADER_CAPABILITIES_CACHE_TTL_MS, value: result }
    return result
  }

  try {
    const query = buildMyPermissionsParams(projectKey)
    const rawPerms = await (io.fetchPermissions ?? defaultFetchMyPermissions)(query.projectKey, query.permissions)
    const result = evaluateLeaderCapabilities({
      mode: leaderCfg.mode,
      projectKey: query.projectKey,
      rawPermissions: rawPerms,
      source: 'jira',
      checkedAt,
    })
    if (useSharedCache) {
      capabilitiesCache = { key: cacheKey, expiresAt: nowMs + LEADER_CAPABILITIES_CACHE_TTL_MS, value: result }
    }
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Lỗi kiểm tra quyền Jira'
    const result = evaluateLeaderCapabilities({
      mode: leaderCfg.mode,
      projectKey,
      rawPermissions: null,
      source: 'error',
      checkedAt,
      error: message,
    })
    return result
  }
}

function buildBoardCacheKey(projectKey: string, cfg: LeaderModeConfig): string {
  const membersKey = cfg.members.map((m) => m.username.trim().toLowerCase()).join(',')
  const baKey = cfg.baUsers.map((b) => b.username.trim().toLowerCase()).join(',')
  const thresholdKey = JSON.stringify(cfg.thresholds)
  return `${cfg.mode}|${projectKey}|${membersKey}|${baKey}|${cfg.triageJqlOverride}|${thresholdKey}`
}

async function defaultSearchComplianceIssues(jql: string, fields: string): Promise<RawComplianceIssue[]> {
  return (await defaultSearchLeaderIssues(jql, fields)) as unknown as RawComplianceIssue[]
}

async function defaultFetchAllIssueWorklogs(issueKey: string): Promise<RawJiraWorklogEntry[]> {
  const key = normalizeIssueKey(issueKey)
  const client = getJiraPatClient()
  const all: RawJiraWorklogEntry[] = []
  let startAt = 0
  const maxResults = 100
  for (let page = 0; page < 10; page += 1) {
    const res = await client.get<{ worklogs?: RawJiraWorklogEntry[]; total?: number }>(
      `/rest/api/2/issue/${encodeURIComponent(key)}/worklog`,
      { params: { startAt, maxResults } },
    )
    if (res.status >= 400) throw axiosFailure(res.status, res.data)
    const batch = Array.isArray(res.data?.worklogs) ? res.data.worklogs : []
    all.push(...batch)
    startAt += batch.length
    const total = typeof res.data?.total === 'number' ? res.data.total : startAt
    if (batch.length === 0 || startAt >= total) break
  }
  return all
}

function getCachedTodayLogworkProgress(
  projectKey: string,
  todayIso: string,
  nowMs: number,
  leaderCfg: LeaderModeConfig,
): LeaderTodayLogworkProgress {
  for (const entry of complianceCache.values()) {
    if (entry.expiresAt <= nowMs) continue
    if (entry.value.projectKey !== projectKey) continue
    if (entry.value.today !== todayIso) continue
    if (!entry.value.days.some((d) => d.date === todayIso)) continue
    return {
      loggedMembers: entry.value.summary.todayLoggedMembersCount,
      completeMembers: entry.value.summary.todayCompleteMembersCount,
      totalMembers: entry.value.summary.totalMembersCount,
      targetHours: leaderCfg.thresholds.dailyLogworkTargetHours,
      available: true,
    }
  }
  return {
    loggedMembers: 0,
    completeMembers: 0,
    totalMembers: leaderCfg.members.length,
    targetHours: leaderCfg.thresholds.dailyLogworkTargetHours,
    available: false,
  }
}

function projectFilteredBoard(
  full: LeaderBoardResponse,
  filter: LeaderBoardFilter,
  overrides?: { capabilities?: LeaderCapabilities; cached?: boolean; todayLogworkProgress?: LeaderTodayLogworkProgress },
): LeaderBoardResponse {
  const filteredTasks = applyLeaderBoardFilter(full.tasks, filter)
  const filteredHandedOffQa = applyLeaderBoardFilter(full.handedOffToQaIssues, filter) as LeaderHandedOffQaIssue[]
  const filteredMembers =
    filter === 'all'
      ? full.members
      : full.members.map((member) => ({
          ...member,
          tasks: applyLeaderBoardFilter(member.tasks, filter),
        }))

  return {
    ...full,
    capabilities: overrides?.capabilities ?? full.capabilities,
    rhythmHighlights: overrides?.todayLogworkProgress
      ? { ...full.rhythmHighlights, todayLogworkProgress: overrides.todayLogworkProgress }
      : full.rhythmHighlights,
    activeFilter: filter,
    tasks: filteredTasks,
    handedOffToQaIssues: filteredHandedOffQa,
    members: filteredMembers,
    cache: overrides?.cached !== undefined ? { ...full.cache, cached: overrides.cached } : full.cache,
  }
}

function isJiraBadRequestError(error: unknown): boolean {
  if (error instanceof ApiError) return error.status === 400
  if (error && typeof error === 'object') {
    const rec = error as { status?: unknown; response?: { status?: unknown } }
    if (rec.status === 400 || rec.response?.status === 400) return true
  }
  return false
}

export async function getLeaderBoard(
  options?: { projectKey?: string; refresh?: boolean; filter?: LeaderBoardFilter },
  io: LeaderBoardIo = {},
): Promise<LeaderBoardResponse> {
  const useSharedCache = Object.keys(io).length === 0
  const nowMs = (io.now ?? Date.now)()
  const filter: LeaderBoardFilter = options?.filter ?? 'all'
  const leaderCfg = (io.getLeaderConfig ?? (() => getConfig().leaderMode))()
  const capabilities = await getLeaderCapabilities({ projectKey: options?.projectKey, refresh: options?.refresh }, io)
  const projectKey = capabilities.projectKey

  if (!projectKey) {
    throw new ApiError(400, 'Chưa cấu hình Project Key cho Leader Mode trong Cài đặt.')
  }

  const todayIso = dateInTimezoneOffset(nowMs, DEFAULT_LOCAL_OFFSET_MINUTES) ?? '1970-01-01'
  const todayLogworkProgress = useSharedCache
    ? getCachedTodayLogworkProgress(projectKey, todayIso, nowMs, leaderCfg)
    : undefined

  const cacheKey = buildBoardCacheKey(projectKey, leaderCfg)
  if (useSharedCache && !options?.refresh && boardCache && boardCache.key === cacheKey && boardCache.expiresAt > nowMs) {
    return projectFilteredBoard(boardCache.value, filter, {
      capabilities,
      cached: true,
      todayLogworkProgress,
    })
  }

  const warnings: string[] = []
  const sprintFieldId = await (io.getSprintFieldId ?? getSprintFieldId)().catch(() => null)
  const fields = sprintFieldId ? [...BASE_LEADER_FIELDS, sprintFieldId].join(',') : BASE_LEADER_FIELDS.join(',')
  const runSearch = io.searchIssues ?? defaultSearchLeaderIssues
  const jiraBaseUrl = (io.getJiraBaseUrl ?? (() => getConfig().jiraBaseUrl))()

  const memberUsernames = leaderCfg.members.map((m) => m.username)
  const teamJql = buildTeamWorkloadJql(projectKey, memberUsernames, { includeWasIn: true })
  const fallbackTeamJql = buildTeamWorkloadJql(projectKey, memberUsernames, { includeWasIn: false })
  const triageJql = buildBaTriageJql(
    projectKey,
    leaderCfg.baUsers.map((b) => b.username),
    leaderCfg.triageJqlOverride,
  )

  if (!triageJql && leaderCfg.members.length === 0) {
    warnings.push('Chưa cấu hình danh sách thành viên (members) hoặc BA (baUsers) trong Leader Mode.')
  }

  const runTeamSearchWithFallback = async (): Promise<RawLeaderIssue[]> => {
    try {
      return await runSearch(teamJql, fields)
    } catch (error) {
      if (teamJql !== fallbackTeamJql && isJiraBadRequestError(error)) {
        warnings.push(
          'Jira không hỗ trợ JQL "assignee WAS IN" — đã fallback về truy vấn chuẩn (không giữ dấu task bàn giao QA ngoài team).',
        )
        return await runSearch(fallbackTeamJql, fields)
      }
      throw error
    }
  }

  // Strictly at most 2 batched JQL queries (zero N+1 per-member calls).
  const [teamRaw, triageRaw] = await Promise.all([
    runTeamSearchWithFallback(),
    triageJql
      ? runSearch(triageJql, fields).catch((err) => {
          warnings.push(`Không đọc được hàng đợi BA Triage: ${err instanceof Error ? err.message : String(err)}`)
          return [] as RawLeaderIssue[]
        })
      : Promise.resolve([] as RawLeaderIssue[]),
  ])

  const activeSprint = extractSprintSnapshot(teamRaw, sprintFieldId)
  const activeSprintStartMs = parseTimestampInTimezoneOffset(activeSprint?.startDate ?? null)

  const mappedIssues: LeaderTaskCard[] = []
  for (const raw of teamRaw) {
    const mapped = mapRawLeaderIssue({
      raw,
      jiraBaseUrl,
      sprintFieldId,
      activeSprintStartMs,
      thresholds: leaderCfg.thresholds,
      nowMs,
      todayIso,
    })
    if (mapped) mappedIssues.push(mapped)
  }

  const { tasks, handedOffToQaIssues, outsideSprintCount } = partitionLeaderBoardIssues({
    mappedIssues,
    configuredMembers: leaderCfg.members,
    nowMs,
  })

  const triageQueue = buildTriageQueue({
    rawIssues: triageRaw,
    jiraBaseUrl,
    sprintFieldId,
    thresholds: leaderCfg.thresholds,
    baUsers: leaderCfg.baUsers,
    nowMs,
  })

  const members = buildMemberCapacities({
    configuredMembers: leaderCfg.members,
    tasks,
    thresholds: leaderCfg.thresholds,
    includeUnconfigured: leaderCfg.members.length === 0,
  })

  const allTracked = [...tasks, ...handedOffToQaIssues]
  const sprintHealth = buildSprintHealth(activeSprint, tasks, handedOffToQaIssues)
  const bottlenecks = buildBottleneckSummary(allTracked)
  const rhythmHighlights = buildRhythmHighlights({
    tasks: allTracked,
    sprintHealth,
    bottlenecks,
    todayLogworkProgress: todayLogworkProgress ?? {
      loggedMembers: 0,
      completeMembers: 0,
      totalMembers: leaderCfg.members.length,
      targetHours: leaderCfg.thresholds.dailyLogworkTargetHours,
      available: false,
    },
  })
  const needsLeaderActionCount = countNeedsLeaderAction(triageQueue, allTracked)

  if (triageQueue.length > 0) {
    try {
      await (io.appendNotifications ?? appendJiraNotifications)(
        buildTriageNotificationEvents(triageQueue),
        new Date(nowMs).toISOString(),
      )
    } catch {
      // Notification failure never blocks Leader Board loading.
    }
  }

  const fullResponse: LeaderBoardResponse = {
    projectKey,
    capabilities,
    sprintHealth,
    bottlenecks,
    rhythmHighlights,
    needsLeaderActionCount,
    outsideSprintCount,
    activeFilter: 'all',
    members,
    triageQueue,
    tasks,
    handedOffToQaIssues,
    cache: {
      cached: false,
      fetchedAt: new Date(nowMs).toISOString(),
      ttlSeconds: Math.round(LEADER_BOARD_CACHE_TTL_MS / 1000),
    },
    warnings,
  }

  if (useSharedCache) {
    boardCache = {
      key: cacheKey,
      expiresAt: nowMs + LEADER_BOARD_CACHE_TTL_MS,
      value: fullResponse,
    }
  }

  return projectFilteredBoard(fullResponse, filter)
}

export async function getLeaderLogworkCompliance(
  options?: { projectKey?: string; from?: string; to?: string; refresh?: boolean },
  io: LeaderComplianceIo = {},
): Promise<LeaderLogworkComplianceResponse> {
  const useSharedCache = Object.keys(io).length === 0
  const nowMs = (io.now ?? Date.now)()
  const leaderCfg = (io.getLeaderConfig ?? (() => getConfig().leaderMode))()
  const projectKey = await (io.resolveProjectKey ?? resolveEffectiveProjectKey)(options?.projectKey)

  if (!projectKey) {
    throw new ApiError(400, 'Chưa cấu hình Project Key cho Leader Mode trong Cài đặt.')
  }

  const { from, to, today } = resolveComplianceDateRange({
    from: options?.from,
    to: options?.to,
    nowMs,
  })

  const membersKey = leaderCfg.members
    .map((m) => `${m.username.trim().toLowerCase()}:${m.dailyTargetHours ?? leaderCfg.thresholds.dailyLogworkTargetHours}`)
    .join(',')
  const cacheKey = `${projectKey}|${from}|${to}|${membersKey}|${leaderCfg.thresholds.dailyLogworkTargetHours}`

  if (useSharedCache && !options?.refresh) {
    const cached = complianceCache.get(cacheKey)
    if (cached && cached.expiresAt > nowMs) {
      return {
        ...cached.value,
        cache: { ...cached.value.cache, cached: true },
      }
    }
  }

  const jiraBaseUrl = (io.getJiraBaseUrl ?? (() => getConfig().jiraBaseUrl))()
  const jql = buildTeamLogworkComplianceJql(
    projectKey,
    from,
    to,
    leaderCfg.members.map((m) => m.username),
  )

  const warnings: string[] = []
  let issues: RawComplianceIssue[] = []
  const worklogsByIssue = new Map<string, readonly RawJiraWorklogEntry[]>()

  if (!jql) {
    warnings.push('Chưa cấu hình danh sách thành viên (members) trong Leader Mode — bỏ qua truy vấn worklog.')
  } else {
    const runSearch = io.searchIssues ?? defaultSearchComplianceIssues
    issues = await runSearch(jql, COMPLIANCE_WORKLOG_FIELDS)

    const paginatedKeys: string[] = []
    for (const issue of issues) {
      const state = extractIssueWorklogState(issue)
      if (!state) continue
      if (state.needsPagination) {
        paginatedKeys.push(state.issueKey)
      } else {
        worklogsByIssue.set(state.issueKey, state.inlineWorklogs)
      }
    }

    if (paginatedKeys.length > 0) {
      const fetchAll = io.fetchIssueWorklogs ?? defaultFetchAllIssueWorklogs
      const concurrency = io.worklogConcurrency ?? WORKLOG_FETCH_CONCURRENCY
      const fetched = await runWithConcurrency(paginatedKeys, concurrency, async (key) => {
        try {
          const list = await fetchAll(key)
          return { key, list, error: null as string | null }
        } catch (err) {
          return {
            key,
            list: null as RawJiraWorklogEntry[] | null,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      })

      for (const item of fetched) {
        if (item.list) {
          worklogsByIssue.set(item.key, item.list)
        } else {
          warnings.push(`Không tải hết worklog phân trang của ${item.key}: ${item.error ?? 'lỗi kết nối'}`)
        }
      }
    }
  }

  const computed = buildLogworkComplianceMatrix({
    configuredMembers: leaderCfg.members,
    thresholds: leaderCfg.thresholds,
    issues,
    worklogsByIssue,
    from,
    to,
    today,
    jiraBaseUrl,
  })

  const response: LeaderLogworkComplianceResponse = {
    projectKey,
    from,
    to,
    today,
    days: computed.days,
    members: computed.members,
    overEstimateIssues: computed.overEstimateIssues,
    summary: computed.summary,
    cache: {
      cached: false,
      fetchedAt: new Date(nowMs).toISOString(),
      ttlSeconds: Math.round(LEADER_COMPLIANCE_CACHE_TTL_MS / 1000),
    },
    warnings,
  }

  if (useSharedCache) {
    complianceCache.set(cacheKey, {
      key: cacheKey,
      expiresAt: nowMs + LEADER_COMPLIANCE_CACHE_TTL_MS,
      value: response,
    })
  }

  return response
}

export async function getLeaderStandupDigest(
  options?: {
    projectKey?: string
    date?: string
    mode?: LeaderStandupDigestMode
    refresh?: boolean
  },
  io: LeaderStandupDigestIo = {},
): Promise<LeaderStandupDigestResponse> {
  const nowMs = (io.now ?? Date.now)()
  const targetDate = options?.date?.trim() || dateInTimezoneOffset(nowMs, DEFAULT_LOCAL_OFFSET_MINUTES) || '1970-01-01'
  if (!isIsoDate(targetDate)) {
    throw new ApiError(400, 'Tham số date phải có định dạng YYYY-MM-DD')
  }
  const mode: LeaderStandupDigestMode = options?.mode === 'eod' ? 'eod' : 'standup'

  const calendar = await (
    io.getWorkCalendar ??
    (async () => {
      try {
        const cfg = await readDailyConfig()
        return { workDays: cfg.workDays, skipDates: cfg.skipDates }
      } catch {
        return { workDays: [1, 2, 3, 4, 5], skipDates: [] }
      }
    })
  )()
  const previousWorkDate = getPreviousWorkDay(targetDate, calendar.workDays, calendar.skipDates)

  const board = await (io.getBoard ?? ((opts) => getLeaderBoard(opts, io)))({
    projectKey: options?.projectKey,
    refresh: options?.refresh,
  })

  const compliance = await (
    io.getCompliance ?? ((opts) => getLeaderLogworkCompliance(opts, io))
  )({
    projectKey: board.projectKey,
    from: previousWorkDate,
    to: targetDate,
    refresh: options?.refresh,
  })

  return buildLeaderStandupDigest({
    board,
    compliance,
    date: targetDate,
    mode,
    workDays: calendar.workDays,
    skipDates: calendar.skipDates,
    nowMs,
  })
}

export type DispatchTriageInput = {
  assigneeUsername: string
  priorityName?: string
  dueDate?: string
  transitionId?: string
  note?: string
}

export async function dispatchTriageTask(
  rawKey: string,
  input: DispatchTriageInput,
  io: LeaderMutationIo = {},
): Promise<LeaderActionResult> {
  const key = normalizeIssueKey(rawKey)
  const assigneeUsername = input.assigneeUsername.trim()
  if (!assigneeUsername) {
    throw new ApiError(400, 'Cần chọn thành viên nhận việc (assigneeUsername)')
  }

  const doAssign = io.assignIssue ?? ((issueKey, username) => assignIssueToUser(issueKey, { name: username, accountId: null }))
  const doFields = io.updateIssueFields ?? defaultUpdateLeaderIssueFields
  const doTransition = io.transitionIssue ?? transitionIssue
  const doComment = io.addComment ?? addComment
  const doRecordMutation = io.recordMutation ?? recordLocalMutation
  const doDismiss = io.dismissTriageNotifications ?? dismissTriageNotificationsForIssue
  const doInvalidate =
    io.invalidateCaches ??
    (() => {
      invalidateLeaderBoardCache()
      invalidateLeaderComplianceCache()
      invalidateActivityCache()
    })

  return withActiveSubmission(async () => {
    const steps: LeaderActionResult['steps'] = {}
    const warnings: string[] = []

    try {
      await doAssign(key, assigneeUsername)
      doRecordMutation(key, { assignee: true })
      steps.assign = { ok: true, detail: assigneeUsername }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Lỗi giao việc trên Jira'
      steps.assign = { ok: false, error: msg }
      warnings.push(`Giao việc thất bại: ${msg}`)
    }

    const hasFieldsUpdate = Boolean(input.priorityName?.trim() || input.dueDate !== undefined)
    if (steps.assign.ok && hasFieldsUpdate) {
      try {
        await doFields(key, {
          priorityName: input.priorityName?.trim() || undefined,
          dueDate: input.dueDate === undefined ? undefined : input.dueDate.trim() || null,
        })
        doRecordMutation(key, { touched: true })
        steps.fields = { ok: true }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Lỗi cập nhật Priority / Due Date'
        steps.fields = { ok: false, error: msg }
        warnings.push(`Cập nhật Priority/Due Date thất bại: ${msg}`)
      }
    }

    const transitionId = input.transitionId?.trim() || ''
    if (steps.assign.ok && transitionId) {
      try {
        await doTransition(key, transitionId)
        doRecordMutation(key, { status: null })
        steps.transition = { ok: true }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Lỗi chuyển trạng thái'
        steps.transition = { ok: false, error: msg }
        warnings.push(`Chuyển trạng thái thất bại: ${msg}`)
      }
    }

    const note = input.note?.trim() || ''
    if (steps.assign.ok && note) {
      try {
        await doComment(key, note)
        doRecordMutation(key, { commentsAdded: 1 })
        steps.comment = { ok: true }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Lỗi ghi chú bàn giao'
        steps.comment = { ok: false, error: msg }
        warnings.push(`Ghi chú bàn giao thất bại: ${msg}`)
      }
    }

    if (steps.assign.ok) {
      doInvalidate()
      await doDismiss(key).catch(() => undefined)
    }

    return {
      ok: Boolean(steps.assign.ok),
      partial: Boolean(steps.assign.ok && warnings.length > 0),
      issueKey: key,
      steps,
      warnings,
    }
  })
}

export type LeaderQuickActionInput = {
  action: 'reassign' | 'transition'
  assigneeUsername?: string
  transitionId?: string
  note?: string
}

export async function executeLeaderQuickAction(
  rawKey: string,
  input: LeaderQuickActionInput,
  io: LeaderMutationIo = {},
): Promise<LeaderActionResult> {
  const key = normalizeIssueKey(rawKey)
  if (input.action === 'reassign' && !input.assigneeUsername?.trim()) {
    throw new ApiError(400, 'Cần chọn người xử lý mới (assigneeUsername)')
  }
  if (input.action === 'transition' && !/^\d+$/.test(input.transitionId?.trim() ?? '')) {
    throw new ApiError(400, 'Thiếu transitionId hợp lệ')
  }

  const doAssign = io.assignIssue ?? ((issueKey, username) => assignIssueToUser(issueKey, { name: username, accountId: null }))
  const doTransition = io.transitionIssue ?? transitionIssue
  const doComment = io.addComment ?? addComment
  const doRecordMutation = io.recordMutation ?? recordLocalMutation
  const doInvalidate =
    io.invalidateCaches ??
    (() => {
      invalidateLeaderBoardCache()
      invalidateLeaderComplianceCache()
      invalidateActivityCache()
    })

  return withActiveSubmission(async () => {
    const steps: LeaderActionResult['steps'] = {}
    const warnings: string[] = []
    let primaryOk = false

    if (input.action === 'reassign') {
      const targetUser = input.assigneeUsername!.trim()
      try {
        await doAssign(key, targetUser)
        doRecordMutation(key, { assignee: true })
        steps.assign = { ok: true, detail: targetUser }
        primaryOk = true
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Lỗi đổi người xử lý'
        steps.assign = { ok: false, error: msg }
        warnings.push(`Đổi người xử lý thất bại: ${msg}`)
      }
    } else {
      const targetTransition = input.transitionId!.trim()
      try {
        await doTransition(key, targetTransition)
        doRecordMutation(key, { status: null })
        steps.transition = { ok: true }
        primaryOk = true
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Lỗi chuyển trạng thái'
        steps.transition = { ok: false, error: msg }
        warnings.push(`Chuyển trạng thái thất bại: ${msg}`)
      }
    }

    const note = input.note?.trim() || ''
    if (primaryOk && note) {
      try {
        await doComment(key, note)
        doRecordMutation(key, { commentsAdded: 1 })
        steps.comment = { ok: true }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Lỗi thêm ghi chú'
        steps.comment = { ok: false, error: msg }
        warnings.push(`Thêm ghi chú thất bại: ${msg}`)
      }
    }

    if (primaryOk) {
      doInvalidate()
    }

    return {
      ok: primaryOk,
      partial: primaryOk && warnings.length > 0,
      issueKey: key,
      steps,
      warnings,
    }
  })
}

type JiraUserSearchRaw = {
  name?: string
  key?: string
  accountId?: string
  emailAddress?: string
  displayName?: string
}

export async function searchLeaderUsers(rawQuery: string, rawProjectKey?: string): Promise<LeaderJiraUser[]> {
  const client = getJiraPatClient()
  const query = rawQuery.trim().replace(/^@+/, '')
  const projectKey = await resolveEffectiveProjectKey(rawProjectKey)
  let rawUsers: JiraUserSearchRaw[] = []

  if (projectKey) {
    try {
      const res = await client.get<JiraUserSearchRaw[]>('/rest/api/2/user/assignable/search', {
        params: { project: projectKey, username: query, maxResults: 20 },
      })
      if (res.status < 400 && Array.isArray(res.data)) {
        rawUsers = res.data
      }
    } catch {
      rawUsers = []
    }
  }

  if (rawUsers.length === 0) {
    const res = await client.get<JiraUserSearchRaw[]>('/rest/api/2/user/search', {
      params: { username: query || '.', maxResults: 20 },
    })
    if (res.status >= 400) throw axiosFailure(res.status, res.data)
    rawUsers = Array.isArray(res.data) ? res.data : []
  }

  const seen = new Set<string>()
  const users: LeaderJiraUser[] = []
  for (const raw of rawUsers) {
    const username = (raw.name || raw.key || raw.emailAddress || raw.accountId || '').trim()
    if (!username) continue
    const lower = username.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    users.push({
      username,
      displayName: (raw.displayName || username).trim(),
      emailAddress: raw.emailAddress?.trim() || null,
    })
  }
  return users
}

export async function listJiraPriorities(): Promise<Array<{ id: string; name: string }>> {
  try {
    const res = await getJiraPatClient().get<Array<{ id?: string; name?: string }>>('/rest/api/2/priority')
    if (res.status >= 400 || !Array.isArray(res.data)) {
      return [
        { id: '1', name: 'Highest' },
        { id: '2', name: 'High' },
        { id: '3', name: 'Medium' },
        { id: '4', name: 'Low' },
        { id: '5', name: 'Lowest' },
      ]
    }
    return res.data
      .filter((item) => Boolean(item?.name))
      .map((item, idx) => ({ id: String(item.id || idx + 1), name: String(item.name) }))
  } catch {
    return [
      { id: '1', name: 'Highest' },
      { id: '2', name: 'High' },
      { id: '3', name: 'Medium' },
      { id: '4', name: 'Low' },
      { id: '5', name: 'Lowest' },
    ]
  }
}
