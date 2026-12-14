import { getConfig, normalizeIssueKey, type LeaderModeConfig } from '../config'
import { withActiveSubmission } from '../utils/active-submissions'
import { ApiError, axiosFailure, createPatClient } from '../utils/http'
import { localDateString, parseJiraStarted } from '../utils/jira-time'
import {
  buildBaTriageJql,
  buildMemberCapacities,
  buildSprintHealth,
  buildTeamWorkloadJql,
  buildTriageNotificationEvents,
  buildTriageQueue,
  extractSprintSnapshot,
  mapRawLeaderIssue,
  type LeaderJiraUser,
  type LeaderMemberCapacity,
  type LeaderSprintHealth,
  type LeaderTaskCard,
  type LeaderTriageItem,
  type RawLeaderIssue,
} from '../utils/leader-board'
import {
  buildMyPermissionsParams,
  evaluateLeaderCapabilities,
  type LeaderCapabilities,
  type RawJiraPermissionItem,
} from '../utils/leader-permissions'
import { invalidateActivityCache } from './activity.service'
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
const LEADER_MAX_SEARCH_PAGES = 4
const LEADER_PAGE_SIZE = 100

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
  members: LeaderMemberCapacity[]
  triageQueue: LeaderTriageItem[]
  tasks: LeaderTaskCard[]
  cache: {
    cached: boolean
    fetchedAt: string
    ttlSeconds: number
  }
  warnings: string[]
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

eventHub.subscribe((event) => {
  if (event === 'jira:sync-events') {
    boardCache = null
  }
})

export function invalidateLeaderCapabilitiesCache(): void {
  capabilitiesCache = null
}

export function invalidateLeaderBoardCache(): void {
  boardCache = null
}

export function invalidateLeaderCaches(): void {
  capabilitiesCache = null
  boardCache = null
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

export async function getLeaderBoard(
  options?: { projectKey?: string; refresh?: boolean },
  io: LeaderBoardIo = {},
): Promise<LeaderBoardResponse> {
  const useSharedCache = Object.keys(io).length === 0
  const nowMs = (io.now ?? Date.now)()
  const leaderCfg = (io.getLeaderConfig ?? (() => getConfig().leaderMode))()
  const capabilities = await getLeaderCapabilities({ projectKey: options?.projectKey, refresh: options?.refresh }, io)
  const projectKey = capabilities.projectKey

  if (!projectKey) {
    throw new ApiError(400, 'Chưa cấu hình Project Key cho Leader Mode trong Cài đặt.')
  }

  const cacheKey = buildBoardCacheKey(projectKey, leaderCfg)
  if (useSharedCache && !options?.refresh && boardCache && boardCache.key === cacheKey && boardCache.expiresAt > nowMs) {
    return {
      ...boardCache.value,
      capabilities,
      cache: {
        ...boardCache.value.cache,
        cached: true,
      },
    }
  }

  const warnings: string[] = []
  const sprintFieldId = await (io.getSprintFieldId ?? getSprintFieldId)().catch(() => null)
  const fields = sprintFieldId ? [...BASE_LEADER_FIELDS, sprintFieldId].join(',') : BASE_LEADER_FIELDS.join(',')
  const runSearch = io.searchIssues ?? defaultSearchLeaderIssues
  const jiraBaseUrl = (io.getJiraBaseUrl ?? (() => getConfig().jiraBaseUrl))()

  const teamJql = buildTeamWorkloadJql(
    projectKey,
    leaderCfg.members.map((m) => m.username),
  )
  const triageJql = buildBaTriageJql(
    projectKey,
    leaderCfg.baUsers.map((b) => b.username),
    leaderCfg.triageJqlOverride,
  )

  if (!triageJql) {
    warnings.push('Chưa cấu hình danh sách BA (baUsers) hoặc Triage JQL — hàng đợi BA Triage đang để trống.')
  }

  // Strictly at most 2 batched JQL queries (zero N+1 per-member calls).
  const [teamRaw, triageRaw] = await Promise.all([
    runSearch(teamJql, fields),
    triageJql
      ? runSearch(triageJql, fields).catch((err) => {
          warnings.push(`Không đọc được hàng đợi BA Triage: ${err instanceof Error ? err.message : String(err)}`)
          return [] as RawLeaderIssue[]
        })
      : Promise.resolve([] as RawLeaderIssue[]),
  ])

  const activeSprint = extractSprintSnapshot(teamRaw, sprintFieldId)
  const activeSprintStartMs = activeSprint?.startDate ? parseJiraStarted(activeSprint.startDate)?.getTime() ?? null : null
  const todayIso = localDateString(new Date(nowMs))

  const seenTeam = new Set<string>()
  const tasks: LeaderTaskCard[] = []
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
    if (!mapped || seenTeam.has(mapped.key)) continue
    seenTeam.add(mapped.key)
    tasks.push(mapped)
  }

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
  })

  const sprintHealth = buildSprintHealth(activeSprint, tasks)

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

  const response: LeaderBoardResponse = {
    projectKey,
    capabilities,
    sprintHealth,
    members,
    triageQueue,
    tasks,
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
      value: response,
    }
  }

  return response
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
  const query = rawQuery.trim()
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
