import path from 'node:path'
import { z } from 'zod'
import { CURRENT_SCHEMA_VERSION, getConfig, ISSUE_KEY_RE, normalizeIssueKey } from '../config'
import { ApiError } from '../utils/http'
import { addIsoDays, isIsoDate } from '../utils/jira-sprint'
import { localDateString } from '../utils/jira-time'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'
import { getPreviousWorkDay } from '../utils/workday'
import { readDailyConfig, type DailyConfig } from './daily-config.service'
import {
  getDailyCommitsByTask,
  getDailyRepoCommits,
  type DailyCommitScan,
  type DailyRepoCommit,
  type DailyRepoCommitScan,
} from './git.service'
import {
  getMyWorklogsByDate,
  getOpenIssuesForTriage,
  getReportIssuesByKeys,
  getTransitions,
  getYesterdayJiraIssues,
  transitionIssue,
  type JiraTransition,
  type MyDatedWorklog,
  type ReportJiraIssue,
} from './jira.service'
import { localDateOfIso } from './notes-logic'
import { listNotes, type NoteView } from './notes.service'

export const DEFAULT_CONFLUENCE_REPORT_URL =
  'https://confluence.example.com/spaces/TEAM/pages/daily-report'

export const dailyReportConfigSchema = z.object({
  schemaVersion: z.number().int().positive().optional().default(CURRENT_SCHEMA_VERSION),
  reporterPrefix: z.string().trim().min(1, 'Thiếu tiền tố tên người báo cáo').max(60).default('Dev'),
  teamName: z.string().trim().min(1).max(60).default('DEV'),
  moduleName: z.string().trim().min(1).max(120).default('Core Module'),
  confluenceReportUrl: z
    .string()
    .trim()
    .url('URL Confluence không hợp lệ')
    .refine((value) => /^https?:\/\//i.test(value), 'URL Confluence phải bắt đầu bằng http:// hoặc https://')
    .default(DEFAULT_CONFLUENCE_REPORT_URL),
  includeCommitBullets: z.boolean().default(false),
})

export type DailyReportConfig = z.infer<typeof dailyReportConfigSchema>

export const dailyReportDraftSchema = z.object({
  reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'reportDate phải là YYYY-MM-DD'),
  previousDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  yesterdayKeys: z.array(z.string().trim().min(1).max(40)).max(200).default([]),
  yesterdayCustomLines: z.array(z.string().trim().min(1).max(500)).max(100).default([]),
  todayKeys: z.array(z.string().trim().min(1).max(40)).max(200).default([]),
  todayCustomLines: z.array(z.string().trim().min(1).max(500)).max(100).default([]),
  blockerText: z.string().max(4000).default(''),
  updatedAt: z.string().optional(),
})

export type DailyReportDraft = z.infer<typeof dailyReportDraftSchema>

export type YesterdayReportSource = 'jira_done' | 'git_commit' | 'worklog'

export type YesterdayReportItem = {
  issueKey: string
  summary: string
  statusName: string
  statusCategory: string
  issueType: string
  priority: string | null
  jiraUrl: string
  sources: YesterdayReportSource[]
  commitCount: number
  commits: DailyRepoCommit[]
  worklogSeconds: number
  defaultIncluded: boolean
}

export type TriageReportItem = {
  issueKey: string
  summary: string
  statusName: string
  statusCategory: string
  issueType: string
  priority: string | null
  parentKey: string | null
  parentSummary: string | null
  originalEstimateSeconds: number
  remainingEstimateSeconds: number
  inActiveSprint: boolean
  jiraUrl: string
  defaultSelectedForToday: boolean
}

export type TriageGroups = {
  inProgress: TriageReportItem[]
  bugsAndReopen: TriageReportItem[]
  todoSprint: TriageReportItem[]
}

export type MorningReportResponse = {
  reportDate: string
  previousDate: string
  config: DailyReportConfig
  yesterdayItems: YesterdayReportItem[]
  yesterdayNotes: NoteView[]
  triage: TriageGroups
  waitingNotes: NoteView[]
  savedDraft: DailyReportDraft | null
  warnings: string[]
}

export type PickAndStartResult = {
  ok: boolean
  key: string
  transitioned: boolean
  transition: JiraTransition | null
  availableTransitions: JiraTransition[]
  issue: TriageReportItem | null
  message: string
}

export type DailyReportSources = {
  now?: Date
  jiraBaseUrl?: string
  readDailyConfig?: () => Promise<DailyConfig>
  getDailyCommitsByTask?: (dateStr: string, authorOverride?: string) => Promise<DailyCommitScan>
  getDailyRepoCommits?: (dateStr: string, authorOverride?: string) => Promise<DailyRepoCommitScan>
  getYesterdayJiraIssues?: (dateStr: string) => Promise<ReportJiraIssue[]>
  getMyWorklogsByDate?: (dateStr: string) => Promise<{
    date: string
    worklogs: MyDatedWorklog[]
    alreadyLoggedSeconds: number
  }>
  getReportIssuesByKeys?: (keys: readonly string[]) => Promise<ReportJiraIssue[]>
  getOpenIssuesForTriage?: () => Promise<ReportJiraIssue[]>
  listNotes?: () => Promise<{ notes: NoteView[]; today: string }>
  getTransitions?: (key: string) => Promise<JiraTransition[]>
  transitionIssue?: (key: string, transitionId: string) => Promise<void>
}

type DraftStoreFile = {
  schemaVersion: number
  version?: number
  drafts: Record<string, DailyReportDraft>
}

let testDataDir: string | null = null

export function setDailyReportDataDirForTests(dir: string | null): void {
  testDataDir = dir
}

function resolveDataDir(): string {
  if (testDataDir) return testDataDir
  return getConfig().dataDir
}

function reportConfigPath(): string {
  return path.join(resolveDataDir(), 'daily-report.config.json')
}

function reportDraftsPath(): string {
  return path.join(resolveDataDir(), 'daily-report-drafts.json')
}

function resolveJiraBaseUrl(override?: string): string {
  if (override?.trim()) return override.trim().replace(/\/+$/, '')
  try {
    return getConfig().jiraBaseUrl
  } catch {
    return 'https://jira.example.com'
  }
}

function fallbackJiraUrl(key: string, baseUrl: string): string {
  return `${baseUrl}/browse/${key}`
}

function errorMessageOf(error: unknown): string {
  if (error instanceof ApiError) return error.detail ? `${error.message}: ${error.detail}` : error.message
  if (error instanceof Error) return error.message
  return 'Lỗi không xác định'
}

function assertReportDate(value: string, label: string): string {
  const trimmed = value.trim()
  if (!isIsoDate(trimmed)) {
    throw new ApiError(400, `${label} không hợp lệ (YYYY-MM-DD)`)
  }
  return trimmed
}

export function defaultDailyReportConfig(): DailyReportConfig {
  return dailyReportConfigSchema.parse({})
}

export async function readDailyReportConfig(): Promise<DailyReportConfig> {
  const raw = await readJsonFile(reportConfigPath())
  if (raw == null) return defaultDailyReportConfig()
  const parsed = dailyReportConfigSchema.safeParse(raw)
  if (!parsed.success) {
    return defaultDailyReportConfig()
  }
  return parsed.data
}

export async function writeDailyReportConfig(input: unknown): Promise<DailyReportConfig> {
  const parsed = dailyReportConfigSchema.safeParse(input)
  if (!parsed.success) {
    throw new ApiError(400, 'Cấu hình Daily Report không hợp lệ', parsed.error.flatten())
  }
  const config = parsed.data
  await withFileLock('daily-report-config', async () => {
    await writeJsonAtomic(reportConfigPath(), config)
  })
  return config
}

function pruneOldDrafts(drafts: Record<string, DailyReportDraft>, todayStr: string): Record<string, DailyReportDraft> {
  const cutoff = addIsoDays(todayStr, -14) ?? todayStr
  const kept: Record<string, DailyReportDraft> = {}
  for (const [dateKey, draft] of Object.entries(drafts)) {
    if (!isIsoDate(dateKey)) continue
    if (dateKey < cutoff) continue
    kept[dateKey] = draft
  }
  return kept
}

async function readDraftStore(todayStr: string): Promise<Record<string, DailyReportDraft>> {
  const raw = await readJsonFile(reportDraftsPath())
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = raw as { drafts?: unknown }
  const draftsRaw = record.drafts && typeof record.drafts === 'object' && !Array.isArray(record.drafts)
    ? (record.drafts as Record<string, unknown>)
    : {}
  const parsedMap: Record<string, DailyReportDraft> = {}
  for (const [key, item] of Object.entries(draftsRaw)) {
    const parsed = dailyReportDraftSchema.safeParse(item)
    if (parsed.success) {
      parsedMap[key] = parsed.data
    }
  }
  return pruneOldDrafts(parsedMap, todayStr)
}

export async function readDailyReportDraft(reportDate: string, now = new Date()): Promise<DailyReportDraft | null> {
  const cleanDate = assertReportDate(reportDate, 'Ngày báo cáo')
  const drafts = await readDraftStore(localDateString(now))
  return drafts[cleanDate] ?? null
}

export async function writeDailyReportDraft(input: unknown, now = new Date()): Promise<DailyReportDraft> {
  const parsed = dailyReportDraftSchema.safeParse(input)
  if (!parsed.success) {
    throw new ApiError(400, 'Bản nháp Daily Report không hợp lệ', parsed.error.flatten())
  }
  const normalized: DailyReportDraft = {
    ...parsed.data,
    yesterdayKeys: [...new Set(parsed.data.yesterdayKeys.map((k) => k.trim().toUpperCase()).filter(Boolean))],
    todayKeys: [...new Set(parsed.data.todayKeys.map((k) => k.trim().toUpperCase()).filter(Boolean))],
    yesterdayCustomLines: parsed.data.yesterdayCustomLines.map((line) => line.trim()).filter(Boolean),
    todayCustomLines: parsed.data.todayCustomLines.map((line) => line.trim()).filter(Boolean),
    updatedAt: now.toISOString(),
  }
  await withFileLock('daily-report-drafts', async () => {
    const todayStr = localDateString(now)
    const current = await readDraftStore(todayStr)
    current[normalized.reportDate] = normalized
    const nextStore: DraftStoreFile = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      drafts: pruneOldDrafts(current, todayStr),
    }
    await writeJsonAtomic(reportDraftsPath(), nextStore)
  })
  return normalized
}

export function isReopenStatus(statusName: string): boolean {
  return /re[\s_-]*open|tái\s*mở/i.test(statusName)
}

export function isWaitingQaStatus(statusName: string): boolean {
  return /chờ\s*kiểm|đang\s*kiểm|kiểm\s*thử|in\s*review|ready\s*for\s*(qa|test)|chờ\s*test|\bqa\b|\btesting\b|\buat\b/i.test(
    statusName,
  )
}

export function isBugIssueType(issueType: string): boolean {
  return /\bbug\b|defect|\blỗi\b/i.test(issueType)
}

function priorityWeight(priority: string | null): number {
  const p = (priority ?? '').trim().toLowerCase()
  if (/highest|blocker|critical|urgent|khẩn/.test(p)) return 5
  if (/high|cao/.test(p)) return 4
  if (/medium|normal|trung\s*bình/.test(p)) return 3
  if (/low|thấp/.test(p)) return 2
  if (/lowest/.test(p)) return 1
  return 0
}

function toTriageItem(issue: ReportJiraIssue, defaultSelectedForToday: boolean): TriageReportItem {
  return {
    issueKey: issue.key,
    summary: issue.summary,
    statusName: issue.statusName,
    statusCategory: issue.statusCategory,
    issueType: issue.issueType,
    priority: issue.priority,
    parentKey: issue.parentKey,
    parentSummary: issue.parentSummary,
    originalEstimateSeconds: issue.originalEstimateSeconds,
    remainingEstimateSeconds: issue.remainingEstimateSeconds,
    inActiveSprint: issue.inActiveSprint,
    jiraUrl: issue.jiraUrl,
    defaultSelectedForToday,
  }
}

function compareTriageItems(left: TriageReportItem, right: TriageReportItem, reopenFirst = false): number {
  if (reopenFirst) {
    const leftReopen = isReopenStatus(left.statusName) ? 1 : 0
    const rightReopen = isReopenStatus(right.statusName) ? 1 : 0
    if (leftReopen !== rightReopen) return rightReopen - leftReopen
  }
  const sprintDiff = (right.inActiveSprint ? 1 : 0) - (left.inActiveSprint ? 1 : 0)
  if (sprintDiff !== 0) return sprintDiff
  const priorityDiff = priorityWeight(right.priority) - priorityWeight(left.priority)
  if (priorityDiff !== 0) return priorityDiff
  return left.issueKey.localeCompare(right.issueKey)
}

export function classifyTriageIssues(issues: readonly ReportJiraIssue[]): TriageGroups {
  const inProgress: TriageReportItem[] = []
  const bugsAndReopen: TriageReportItem[] = []
  const todoSprint: TriageReportItem[] = []
  const seen = new Set<string>()

  for (const issue of issues) {
    const key = issue.key.trim().toUpperCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const statusCategory = (issue.statusCategory ?? '').trim().toLowerCase()
    if (statusCategory === 'done') continue

    if (isReopenStatus(issue.statusName)) {
      bugsAndReopen.push(toTriageItem(issue, false))
      continue
    }
    if (isWaitingQaStatus(issue.statusName)) {
      continue
    }
    if (statusCategory === 'indeterminate') {
      inProgress.push(toTriageItem(issue, true))
      continue
    }
    if (isBugIssueType(issue.issueType)) {
      bugsAndReopen.push(toTriageItem(issue, false))
      continue
    }
    todoSprint.push(toTriageItem(issue, false))
  }

  inProgress.sort((a, b) => compareTriageItems(a, b, false))
  bugsAndReopen.sort((a, b) => compareTriageItems(a, b, true))
  todoSprint.sort((a, b) => compareTriageItems(a, b, false))

  return { inProgress, bugsAndReopen, todoSprint }
}

const SOURCE_ORDER: Record<YesterdayReportSource, number> = {
  jira_done: 0,
  git_commit: 1,
  worklog: 2,
}

export async function getMorningReport(
  options: { reportDate?: string; previousDate?: string } = {},
  io: DailyReportSources = {},
): Promise<MorningReportResponse> {
  const now = io.now ?? new Date()
  const reportDate = assertReportDate(options.reportDate || localDateString(now), 'Ngày báo cáo')
  const loadDailyConfig = io.readDailyConfig ?? readDailyConfig
  const dailyConfig = await loadDailyConfig()
  const previousDate = options.previousDate
    ? assertReportDate(options.previousDate, 'Ngày đối chiếu')
    : getPreviousWorkDay(reportDate, dailyConfig.workDays, dailyConfig.skipDates)

  const reportConfig = await readDailyReportConfig()
  const jiraBaseUrl = resolveJiraBaseUrl(io.jiraBaseUrl)
  const warnings: string[] = []

  const loadGitTasks = io.getDailyCommitsByTask ?? getDailyCommitsByTask
  const loadGitRepoCommits = io.getDailyRepoCommits ?? (io.getDailyCommitsByTask ? null : getDailyRepoCommits)
  const loadYesterdayJira = io.getYesterdayJiraIssues ?? getYesterdayJiraIssues
  const loadWorklogs = io.getMyWorklogsByDate ?? getMyWorklogsByDate
  const loadIssuesByKeys = io.getReportIssuesByKeys ?? getReportIssuesByKeys
  const loadTriage = io.getOpenIssuesForTriage ?? getOpenIssuesForTriage
  const loadNotes = io.listNotes ?? (() => listNotes({ includeClosed: true }, now))

  const [gitResult, repoCommitsResult, jiraYesterdayResult, worklogResult, triageResult, notesResult, savedDraft] =
    await Promise.all([
      loadGitTasks(previousDate, dailyConfig.gitAuthor).catch((error: unknown): DailyCommitScan => {
        warnings.push(`Không quét được git commit ngày ${previousDate}: ${errorMessageOf(error)}`)
        return { author: '', tasks: [], errors: [] }
      }),
      loadGitRepoCommits
        ? loadGitRepoCommits(previousDate, dailyConfig.gitAuthor).catch((error: unknown): DailyRepoCommitScan => {
            warnings.push(`Không đọc chi tiết hash commit: ${errorMessageOf(error)}`)
            return { author: '', byKey: {}, errors: [] }
          })
        : Promise.resolve<DailyRepoCommitScan>({ author: '', byKey: {}, errors: [] }),
      loadYesterdayJira(previousDate).catch((error: unknown): ReportJiraIssue[] => {
        warnings.push(`Không tải được issue Jira hôm qua: ${errorMessageOf(error)}`)
        return []
      }),
      loadWorklogs(previousDate).catch((error: unknown) => {
        warnings.push(`Không tải được worklog ngày ${previousDate}: ${errorMessageOf(error)}`)
        return { date: previousDate, worklogs: [] as MyDatedWorklog[], alreadyLoggedSeconds: 0 }
      }),
      loadTriage().catch((error: unknown): ReportJiraIssue[] => {
        warnings.push(`Không tải được danh sách task/bug mở trên Jira: ${errorMessageOf(error)}`)
        return []
      }),
      loadNotes().catch((error: unknown) => {
        warnings.push(`Không đọc được Dev Notes: ${errorMessageOf(error)}`)
        return { notes: [] as NoteView[], today: reportDate }
      }),
      readDailyReportDraft(reportDate, now).catch(() => null),
    ])

  for (const gitErr of gitResult.errors) {
    if (gitErr && !warnings.includes(gitErr)) warnings.push(gitErr)
  }

  type Acc = {
    issueKey: string
    sources: Set<YesterdayReportSource>
    commitCount: number
    commits: DailyRepoCommit[]
    worklogSeconds: number
    meta: ReportJiraIssue | null
    fallbackSummary: string
  }

  const yesterdayMap = new Map<string, Acc>()
  const ensureAcc = (rawKey: string): Acc | null => {
    const key = rawKey.trim().toUpperCase()
    if (!ISSUE_KEY_RE.test(key)) return null
    const existing = yesterdayMap.get(key)
    if (existing) return existing
    const created: Acc = {
      issueKey: key,
      sources: new Set(),
      commitCount: 0,
      commits: [],
      worklogSeconds: 0,
      meta: null,
      fallbackSummary: '',
    }
    yesterdayMap.set(key, created)
    return created
  }

  for (const task of gitResult.tasks) {
    const acc = ensureAcc(task.issueKey)
    if (!acc) continue
    acc.sources.add('git_commit')
    const detailed = repoCommitsResult.byKey[acc.issueKey]
    if (detailed && detailed.length > 0) {
      acc.commits = detailed
      acc.commitCount = Math.max(task.commitCount, detailed.length)
    } else {
      acc.commitCount = task.commitCount
      acc.commits = task.subjects.map((subject) => ({ repo: 'git', hash: '', subject }))
    }
    if (!acc.fallbackSummary && acc.commits[0]?.subject) {
      acc.fallbackSummary = acc.commits[0].subject
    }
  }

  for (const issue of jiraYesterdayResult) {
    const acc = ensureAcc(issue.key)
    if (!acc) continue
    acc.sources.add('jira_done')
    acc.meta = issue
  }

  for (const wl of worklogResult.worklogs) {
    const acc = ensureAcc(wl.issueKey)
    if (!acc) continue
    acc.sources.add('worklog')
    acc.worklogSeconds += Math.max(0, wl.timeSpentSeconds)
    if (!acc.fallbackSummary && wl.summary) acc.fallbackSummary = wl.summary
  }

  const missingMetaKeys = [...yesterdayMap.values()]
    .filter((entry) => entry.meta == null)
    .map((entry) => entry.issueKey)
  if (missingMetaKeys.length > 0) {
    try {
      const fetched = await loadIssuesByKeys(missingMetaKeys)
      for (const issue of fetched) {
        const acc = yesterdayMap.get(issue.key.trim().toUpperCase())
        if (acc) acc.meta = issue
      }
    } catch (error) {
      warnings.push(`Không lấy đủ metadata từ Jira cho một số task commit: ${errorMessageOf(error)}`)
    }
  }

  const yesterdayItems: YesterdayReportItem[] = [...yesterdayMap.values()]
    .map((acc) => {
      const sources = [...acc.sources].sort((a, b) => SOURCE_ORDER[a] - SOURCE_ORDER[b])
      const meta = acc.meta
      const defaultIncluded = sources.includes('jira_done') || sources.includes('git_commit')
      return {
        issueKey: acc.issueKey,
        summary: meta?.summary || acc.fallbackSummary || acc.issueKey,
        statusName: meta?.statusName || (sources.includes('git_commit') ? 'Commit Git' : 'Worklog'),
        statusCategory: meta?.statusCategory || 'indeterminate',
        issueType: meta?.issueType || 'Task',
        priority: meta?.priority ?? null,
        jiraUrl: meta?.jiraUrl || fallbackJiraUrl(acc.issueKey, jiraBaseUrl),
        sources,
        commitCount: acc.commitCount,
        commits: acc.commits,
        worklogSeconds: acc.worklogSeconds,
        defaultIncluded,
      }
    })
    .sort((left, right) => {
      const incDiff = (right.defaultIncluded ? 1 : 0) - (left.defaultIncluded ? 1 : 0)
      if (incDiff !== 0) return incDiff
      const jiraDiff = (right.sources.includes('jira_done') ? 1 : 0) - (left.sources.includes('jira_done') ? 1 : 0)
      if (jiraDiff !== 0) return jiraDiff
      const commitDiff = right.commitCount - left.commitCount
      if (commitDiff !== 0) return commitDiff
      return left.issueKey.localeCompare(right.issueKey)
    })

  const triage = classifyTriageIssues(triageResult)
  const allNotes = notesResult.notes
  const yesterdayNotes = allNotes.filter(
    (note) => !note.archived && note.status === 'done' && localDateOfIso(note.completedAt) === previousDate,
  )
  const waitingNotes = allNotes.filter(
    (note) => !note.archived && note.category === 'waiting' && note.status !== 'done' && note.status !== 'skipped',
  )

  return {
    reportDate,
    previousDate,
    config: reportConfig,
    yesterdayItems,
    yesterdayNotes,
    triage,
    waitingNotes,
    savedDraft,
    warnings,
  }
}

function isExcludedTransitionTarget(name: string): boolean {
  return /\b(done|closed|resolved|cancel|reject|chờ\s*kiểm|review|re[\s_-]*open)\b/i.test(name)
}

export function pickInProgressTransition(transitions: readonly JiraTransition[]): JiraTransition | null {
  const exactTargets = new Set(['in progress', 'đang thực hiện', 'đang làm', 'in dev', 'doing'])
  const exactNames = new Set(['start progress', 'in progress', 'đang thực hiện', 'đang làm', 'bắt đầu làm'])

  for (const tr of transitions) {
    const to = (tr.toName ?? '').trim().toLowerCase()
    if (to && exactTargets.has(to)) return tr
  }
  for (const tr of transitions) {
    const name = tr.name.trim().toLowerCase()
    if (exactNames.has(name)) return tr
  }
  const fuzzyRe = /\bin\s*progress\b|start\s*progress|đang\s*thực\s*hiện|đang\s*làm|tiếp\s*nhận/i
  for (const tr of transitions) {
    const to = (tr.toName ?? '').trim()
    if (to && fuzzyRe.test(to) && !isExcludedTransitionTarget(to)) return tr
  }
  for (const tr of transitions) {
    const name = tr.name.trim()
    const target = (tr.toName ?? '').trim()
    if (fuzzyRe.test(name) && (!target || !isExcludedTransitionTarget(target))) return tr
  }
  return null
}

export async function pickAndStartIssue(
  rawKey: string,
  transitionId?: string,
  io: DailyReportSources = {},
): Promise<PickAndStartResult> {
  const key = normalizeIssueKey(rawKey)
  const loadTransitions = io.getTransitions ?? getTransitions
  const applyTransition = io.transitionIssue ?? transitionIssue
  const loadIssuesByKeys = io.getReportIssuesByKeys ?? getReportIssuesByKeys

  const availableTransitions = await loadTransitions(key)
  let chosen: JiraTransition | null = null

  if (transitionId?.trim()) {
    const targetId = transitionId.trim()
    chosen = availableTransitions.find((item) => item.id === targetId) ?? null
    if (!chosen) {
      throw new ApiError(400, `Transition #${targetId} không khả dụng trên ${key}`)
    }
  } else {
    chosen = pickInProgressTransition(availableTransitions)
    if (!chosen) {
      return {
        ok: false,
        key,
        transitioned: false,
        transition: null,
        availableTransitions,
        issue: null,
        message: 'Không tìm thấy transition tự động sang In Progress — chọn transition bên dưới.',
      }
    }
  }

  await applyTransition(key, chosen.id)
  const fetched = await loadIssuesByKeys([key]).catch(() => [] as ReportJiraIssue[])
  const updatedIssue = fetched[0] ? toTriageItem(fetched[0], true) : null

  return {
    ok: true,
    key,
    transitioned: true,
    transition: chosen,
    availableTransitions,
    issue: updatedIssue,
    message: `Đã chuyển ${key} sang ${updatedIssue?.statusName || chosen.toName || chosen.name}`,
  }
}
