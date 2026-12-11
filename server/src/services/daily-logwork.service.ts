import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { CURRENT_SCHEMA_VERSION, getConfig, ISSUE_KEY_RE, normalizeIssueKey } from '../config'
import { ApiError } from '../utils/http'
import { getActiveSubmissionsCount, withActiveSubmission } from '../utils/active-submissions'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'
import { ensureJiraDcTimestamp, jiraStartedLocalDate, tryParseDuration } from '../utils/jira-time'
import { readDailyConfig, type DailyConfig } from './daily-config.service'
import {
  assertWithinTarget,
  assignStartedTimes,
  buildDraftPlan,
  targetSecondsFromHours,
  timerSecondsOnDate,
  type AdjustEstimate,
  type DailyPlanCore,
  type DraftEntry,
  type ExistingSlot,
  type IssueMeta,
} from './daily-allocate'
import { getDailyCommitsByTask } from './git.service'
import {
  addWorklog,
  applyPostWorklogHandoff,
  deleteWorklog,
  getIssueBriefs,
  getIssueHandoffMeta,
  getMyInProgressIssues,
  getMyWorklogsByDate,
  prepareAutoEstimate,
  type IssueHandoffMeta,
  type WorklogEntry,
} from './jira.service'
import { isAlreadyAtHandoffStatus, resolvePostWorklogRule, sameJiraUser } from '../utils/handoff-rules'
import { listTimers, type TimerView } from './timer.service'
import { listAdhocPlanNotes, markNoteLogged, type AdhocPlanNote } from './notes.service'
import type { DailyCommitScan } from './git.service'
import type { IssueBrief } from './jira.service'

export type DailyPlanSources = {
  getMyWorklogsByDate?: typeof getMyWorklogsByDate
  getMyInProgressIssues?: () => Promise<IssueBrief[]>
  listTimers?: () => Promise<TimerView[]>
  getDailyCommitsByTask?: (dateStr: string, authorOverride?: string) => Promise<DailyCommitScan>
  getIssueBriefs?: (keys: string[]) => Promise<IssueBrief[]>
  getIssueHandoffMeta?: (key: string) => Promise<IssueHandoffMeta>
}

export type BatchLogworkIo = {
  getMyWorklogsByDate?: typeof getMyWorklogsByDate
  addWorklog?: (issueKey: string, payload: Parameters<typeof addWorklog>[1]) => Promise<WorklogEntry>
  prepareAutoEstimate?: typeof prepareAutoEstimate
  applyPostWorklogHandoff?: typeof applyPostWorklogHandoff
  recordHistory?: (run: HistoryRun) => Promise<void>
}

export type RecommendedHandoffSummary = {
  kind: 'done' | 'review'
  targetLabel: string
  assignToReporter: boolean
}

export type EnrichedExistingSlot = ExistingSlot & {
  issueType?: string | null
  subtask?: boolean
  statusName?: string | null
  statusCategory?: 'todo' | 'inprogress' | 'done' | 'unknown'
  assigneeName?: string | null
  reporterName?: string | null
  recommendedHandoff?: RecommendedHandoffSummary | null
  needsTransition?: boolean
  needsAssignToReporter?: boolean
}

export type EnrichedDraftEntry = DraftEntry & {
  url: string
  issueType?: string | null
  subtask?: boolean
  originalEstimateSeconds?: number | null
  reporterName?: string | null
  recommendedHandoff?: RecommendedHandoffSummary | null
  autoHandoffDefault?: boolean
}

export type DailyPlan = Omit<DailyPlanCore, 'draftEntries' | 'existingWorklogs'> & {
  existingWorklogs: EnrichedExistingSlot[]
  draftEntries: EnrichedDraftEntry[]
  adhocNotes: AdhocPlanNote[]
  config: Pick<DailyConfig, 'dailyTargetHours' | 'respectRemainingEstimate' | 'defaultAdjustEstimate' | 'autoEnabled' | 'autoMode' | 'fallbackTaskKey'>
}

export type HistoryEntry = {
  issueKey: string
  worklogId: string | null
  timeSpentSeconds: number
  started: string
  comment: string
  ok: boolean
  error: string | null
  reverted?: boolean
}

export type DailyRunStatus = 'submitted' | 'partial' | 'failed' | 'reverted' | 'pending_no_activity'

export type HistoryRun = {
  runId: string
  date: string
  mode: 'manual' | 'auto_submit' | 'remind_only'
  executedAt: string
  status: DailyRunStatus
  warning: string | null
  entries: HistoryEntry[]
}

export type BatchEntryInput = {
  issueKey: string
  timeSpentSeconds: number
  started: string
  comment?: string
  adjustEstimate?: AdjustEstimate
  newEstimate?: string
  sourceNoteId?: string
  autoEstimateIfMissing?: boolean
  autoHandoff?: boolean
}

const HISTORY_LIMIT = 100

function historyPath(): string {
  return path.join(getConfig().dataDir, 'daily-logwork-history.json')
}

function issueUrl(key: string): string {
  return `${getConfig().jiraBaseUrl}/browse/${key}`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Lỗi không xác định'
}

export function assertIsoDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ApiError(400, 'Ngày không hợp lệ')
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new ApiError(400, 'Ngày không hợp lệ')
  }
  return value
}

function asIssueKey(raw: string): string {
  try {
    return normalizeIssueKey(raw)
  } catch (error) {
    throw new ApiError(400, messageOf(error))
  }
}

function asStarted(input: string, dateStr: string, issueKey: string): string {
  let started: string
  try {
    started = ensureJiraDcTimestamp(input)
  } catch (error) {
    throw new ApiError(400, messageOf(error))
  }
  if (jiraStartedLocalDate(started) !== dateStr) {
    throw new ApiError(400, `${issueKey}: started phải nằm trong ngày ${dateStr}`)
  }
  return started
}

async function readRuns(): Promise<HistoryRun[]> {
  const raw = await readJsonFile(historyPath())
  if (raw == null) return []
  const runs = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && Array.isArray((raw as { runs?: unknown }).runs)
      ? (raw as { runs: unknown[] }).runs
      : []
  return runs.filter((item): item is HistoryRun => Boolean(item && typeof item === 'object' && typeof (item as HistoryRun).runId === 'string'))
}

async function writeRuns(runs: HistoryRun[]): Promise<void> {
  await writeJsonAtomic(historyPath(), {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    runs: runs.slice(-HISTORY_LIMIT),
  })
}

export async function listHistory(): Promise<HistoryRun[]> {
  const runs = await readRuns()
  return [...runs].reverse()
}

export async function appendHistory(run: HistoryRun): Promise<void> {
  await withFileLock('daily-history', async () => {
    const runs = await readRuns()
    runs.push(run)
    await writeRuns(runs)
  })
}

function newRunId(): string {
  return `dlw_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
}

export async function buildDailyPlan(dateStr: string, now = new Date(), io: DailyPlanSources = {}): Promise<DailyPlan> {
  const date = assertIsoDate(dateStr)
  const config = await readDailyConfig()
  const warnings: string[] = []
  const loadWorklogs = io.getMyWorklogsByDate ?? getMyWorklogsByDate
  const loadInProgress = io.getMyInProgressIssues ?? getMyInProgressIssues
  const loadTimers = io.listTimers ?? listTimers
  const loadCommits = io.getDailyCommitsByTask ?? getDailyCommitsByTask
  const loadBriefs = io.getIssueBriefs ?? getIssueBriefs
  const logged = await loadWorklogs(date)

  let inProgress: IssueMeta[] = []
  try {
    inProgress = (await loadInProgress()).map((issue) => ({
      issueKey: issue.issueKey,
      summary: issue.summary,
      remainingEstimateSeconds: issue.remainingEstimateSeconds,
    }))
  } catch (error) {
    warnings.push(`Không tải được issue In Progress: ${messageOf(error)}`)
  }

  const timers: Array<{ issueKey: string; seconds: number }> = []
  try {
    for (const timer of await loadTimers()) {
      const seconds = timerSecondsOnDate(timer, date, now)
      if (seconds > 0) timers.push({ issueKey: timer.key, seconds })
    }
  } catch (error) {
    warnings.push(`Không đọc được timer: ${messageOf(error)}`)
  }

  let gitTasks: Array<{ issueKey: string; commitCount: number; changedLines: number; suggestedComment: string }> = []
  try {
    const scan = await loadCommits(date, config.gitAuthor)
    gitTasks = scan.tasks.map((task) => ({
      issueKey: task.issueKey,
      commitCount: task.commitCount,
      changedLines: task.changedLines,
      suggestedComment: task.suggestedComment,
    }))
    warnings.push(...scan.errors)
  } catch (error) {
    warnings.push(`Không đọc được git: ${messageOf(error)}`)
  }

  const meta = new Map<string, IssueMeta>()
  const remember = (key: string, summary: string, remainingEstimateSeconds: number | null) => {
    const id = key.trim().toUpperCase()
    if (!id) return
    const current = meta.get(id)
    if (!current) {
      meta.set(id, { issueKey: id, summary: summary || id, remainingEstimateSeconds })
      return
    }
    if ((!current.summary || current.summary === id) && summary) current.summary = summary
    if (current.remainingEstimateSeconds == null && remainingEstimateSeconds != null) {
      current.remainingEstimateSeconds = remainingEstimateSeconds
    }
  }
  for (const issue of inProgress) remember(issue.issueKey, issue.summary, issue.remainingEstimateSeconds)
  for (const entry of logged.worklogs) remember(entry.issueKey, entry.summary, entry.remainingEstimateSeconds)

  const needed = new Set<string>()
  for (const task of config.fixedTasks) needed.add(task.issueKey.toUpperCase())
  for (const timer of timers) needed.add(timer.issueKey.toUpperCase())
  for (const task of gitTasks) needed.add(task.issueKey.toUpperCase())
  for (const issue of inProgress) needed.add(issue.issueKey.toUpperCase())
  if (config.fallbackTaskKey) needed.add(config.fallbackTaskKey.toUpperCase())
  const missingKeys = [...needed].filter((key) => ISSUE_KEY_RE.test(key) && !meta.has(key))
  if (missingKeys.length > 0) {
    try {
      const briefs = await loadBriefs(missingKeys)
      const found = new Set<string>()
      for (const brief of briefs) {
        found.add(brief.issueKey)
        remember(brief.issueKey, brief.summary, brief.remainingEstimateSeconds)
      }
      for (const key of missingKeys) {
        if (!found.has(key.toUpperCase())) warnings.push(`Không thấy ${key} trên Jira`)
      }
    } catch (error) {
      warnings.push(`Không đọc được remaining estimate: ${messageOf(error)}`)
    }
  }

  const existing: ExistingSlot[] = logged.worklogs.map((entry) => ({
    issueKey: entry.issueKey,
    id: entry.id,
    summary: entry.summary,
    started: entry.started,
    timeSpentSeconds: entry.timeSpentSeconds,
    timeSpent: entry.timeSpent,
    comment: entry.comment,
    authorDisplayName: entry.author.displayName,
    remainingEstimateSeconds: entry.remainingEstimateSeconds,
    url: issueUrl(entry.issueKey),
    author: entry.author,
  }))

  let adhocNotes: AdhocPlanNote[] = []
  try {
    adhocNotes = await listAdhocPlanNotes(date, config.fallbackTaskKey, now)
  } catch (error) {
    warnings.push(`Không đọc được ghi chú: ${messageOf(error)}`)
  }

  const plan = buildDraftPlan({
    dateStr: date,
    targetSeconds: targetSecondsFromHours(config.dailyTargetHours),
    existing,
    fixedTasks: config.fixedTasks,
    timers,
    gitTasks,
    inProgress,
    metaByKey: Object.fromEntries(meta),
    fallbackTaskKey: config.fallbackTaskKey,
    respectRemainingEstimate: config.respectRemainingEstimate,
    workBlocks: config.workBlocks,
    adjustEstimate: config.defaultAdjustEstimate,
    warnings,
  })

  const queuedNotes = adhocNotes.filter((note) => note.queuedForWorklog && ISSUE_KEY_RE.test(note.suggestedIssueKey.trim().toUpperCase()))
  const pendingAdhoc = adhocNotes.filter((note) => !queuedNotes.includes(note))

  let combinedDrafts: DraftEntry[] = plan.draftEntries
  if (queuedNotes.length > 0) {
    const queuedSum = queuedNotes.reduce((sum, note) => sum + note.suggestedSeconds, 0)
    const draftSum = combinedDrafts.reduce((sum, entry) => sum + entry.timeSpentSeconds, 0)
    let excess = Math.max(0, plan.alreadyLoggedSeconds + draftSum + queuedSum - plan.targetSeconds)

    if (excess > 0) {
      const shrinkSource = (src: DraftEntry['source']) => {
        for (let i = combinedDrafts.length - 1; i >= 0 && excess > 0; i -= 1) {
          const item = combinedDrafts[i]!
          if (item.source !== src || item.timeSpentSeconds <= 0) continue
          const cut = Math.min(item.timeSpentSeconds, excess)
          item.timeSpentSeconds -= cut
          excess -= cut
        }
      }
      shrinkSource('fallback')
      shrinkSource('in_progress')
      combinedDrafts = combinedDrafts.filter((item) => item.timeSpentSeconds > 0)
    }

    const placedQueued = assignStartedTimes(
      date,
      config.workBlocks,
      [
        ...existing,
        ...combinedDrafts.map((item) => ({ started: item.started, timeSpentSeconds: item.timeSpentSeconds })),
      ],
      queuedNotes.map((note) => ({
        issueKey: note.suggestedIssueKey.trim().toUpperCase(),
        summary: note.title,
        source: 'manual' as const,
        remainingEstimateSeconds: null,
        timeSpentSeconds: note.suggestedSeconds,
        comment: note.suggestedComment,
        adjustEstimate: config.defaultAdjustEstimate,
        warnings: [] as string[],
        sourceNoteId: note.id,
      })),
    )
    combinedDrafts = [...combinedDrafts, ...placedQueued]
  }

  const handoffByKey = new Map<string, IssueHandoffMeta>()
  const fetchMeta = io.getIssueHandoffMeta ?? (Object.keys(io).length === 0 ? getIssueHandoffMeta : null)
  if (fetchMeta) {
    const keysToInspect = Array.from(
      new Set(
        [
          ...combinedDrafts.map((entry) => entry.issueKey.trim().toUpperCase()),
          ...plan.existingWorklogs.map((entry) => entry.issueKey.trim().toUpperCase()),
        ].filter(Boolean),
      ),
    )
    const settled = await Promise.allSettled(keysToInspect.map(async (key) => [key, await fetchMeta(key)] as const))
    for (const item of settled) {
      if (item.status === 'fulfilled') {
        handoffByKey.set(item.value[0], item.value[1])
      }
    }
  }

  return {
    ...plan,
    existingWorklogs: plan.existingWorklogs.map((entry) => {
      const meta = handoffByKey.get(entry.issueKey.trim().toUpperCase())
      if (!meta) return entry
      const rule = resolvePostWorklogRule({ issueType: meta.issueType, subtask: meta.subtask })
      const atTargetStatus = isAlreadyAtHandoffStatus({
        statusName: meta.statusName,
        statusCategory: meta.statusCategory,
        kind: rule.kind,
      })
      const hasReporter = Boolean(meta.reporter && (meta.reporter.name || meta.reporter.accountId))
      const alreadyAssignedReporter = hasReporter && sameJiraUser(meta.assignee, meta.reporter)
      const needsTransition = !atTargetStatus
      const needsAssignToReporter = Boolean(rule.assignToReporter && hasReporter && !alreadyAssignedReporter)
      return {
        ...entry,
        issueType: meta.issueType,
        subtask: meta.subtask,
        statusName: meta.statusName,
        statusCategory: meta.statusCategory ?? 'unknown',
        assigneeName: meta.assignee?.displayName || meta.assignee?.name || null,
        reporterName: meta.reporter?.displayName || meta.reporter?.name || null,
        recommendedHandoff: {
          kind: rule.kind,
          targetLabel: rule.targetLabel,
          assignToReporter: rule.assignToReporter,
        },
        needsTransition,
        needsAssignToReporter,
      }
    }),
    draftEntries: combinedDrafts.map((entry) => {
      const meta = handoffByKey.get(entry.issueKey.trim().toUpperCase())
      const rule = meta
        ? resolvePostWorklogRule({ issueType: meta.issueType, subtask: meta.subtask })
        : null
      return {
        ...entry,
        url: issueUrl(entry.issueKey),
        issueType: meta?.issueType ?? null,
        subtask: meta?.subtask ?? false,
        originalEstimateSeconds: meta?.originalEstimateSeconds ?? null,
        reporterName: meta?.reporter?.displayName || meta?.reporter?.name || null,
        recommendedHandoff: rule
          ? {
              kind: rule.kind,
              targetLabel: rule.targetLabel,
              assignToReporter: rule.assignToReporter,
            }
          : null,
        autoHandoffDefault: entry.source === 'git',
      }
    }),
    adhocNotes: pendingAdhoc,
    config: {
      dailyTargetHours: config.dailyTargetHours,
      respectRemainingEstimate: config.respectRemainingEstimate,
      defaultAdjustEstimate: config.defaultAdjustEstimate,
      autoEnabled: config.autoEnabled,
      autoMode: config.autoMode,
      fallbackTaskKey: config.fallbackTaskKey,
    },
  }
}

export function getActiveLogworkSubmissions(): number {
  return getActiveSubmissionsCount()
}

export async function executeBatchLogwork(
  dateStr: string,
  entries: BatchEntryInput[],
  options: { allowOverTarget?: boolean; mode?: HistoryRun['mode'] } = {},
  io: BatchLogworkIo = {},
): Promise<HistoryRun> {
  return withActiveSubmission(async () => {
    const date = assertIsoDate(dateStr)
  const config = await readDailyConfig()
  const targetSeconds = targetSecondsFromHours(config.dailyTargetHours)
  if (entries.length === 0) throw new ApiError(400, 'Không có dòng để ghi')

  const normalized: Array<BatchEntryInput & { issueKey: string; started: string; adjustEstimate: AdjustEstimate }> = []
  for (const entry of entries) {
    const issueKey = asIssueKey(entry.issueKey)
    if (!Number.isFinite(entry.timeSpentSeconds) || entry.timeSpentSeconds <= 0) {
      throw new ApiError(400, `${issueKey}: thời gian phải lớn hơn 0`)
    }
    const adjustEstimate = entry.adjustEstimate ?? config.defaultAdjustEstimate
    if (adjustEstimate === 'new') {
      const parsed = tryParseDuration(entry.newEstimate ?? '')
      if (!parsed.ok) throw new ApiError(400, parsed.error)
    }
    normalized.push({
      ...entry,
      issueKey,
      timeSpentSeconds: Math.round(entry.timeSpentSeconds),
      started: asStarted(entry.started, date, issueKey),
      comment: entry.comment ?? '',
      adjustEstimate,
    })
  }

  const loadWorklogs = io.getMyWorklogsByDate ?? getMyWorklogsByDate
  const writeWorklog = io.addWorklog ?? addWorklog
  const fresh = await loadWorklogs(date)
  const check = assertWithinTarget({
    alreadyLoggedSeconds: fresh.alreadyLoggedSeconds,
    entrySeconds: normalized.map((entry) => entry.timeSpentSeconds),
    targetSeconds,
    allowOverTarget: options.allowOverTarget === true,
  })
  if (!check.ok) throw new ApiError(409, check.message)

  const runAutoEstimate = io.prepareAutoEstimate ?? prepareAutoEstimate
  const runAutoHandoff = io.applyPostWorklogHandoff ?? applyPostWorklogHandoff
  const totalSecondsByKey = new Map<string, number>()
  for (const entry of normalized) {
    totalSecondsByKey.set(entry.issueKey, (totalSecondsByKey.get(entry.issueKey) ?? 0) + entry.timeSpentSeconds)
  }
  const preparedEstimateKeys = new Set<string>()
  const handoffKeys = new Set<string>()
  const postWarnings: string[] = []

  const results: HistoryEntry[] = []
  for (const entry of normalized) {
    try {
      if (entry.autoEstimateIfMissing && !preparedEstimateKeys.has(entry.issueKey)) {
        preparedEstimateKeys.add(entry.issueKey)
        const est = await runAutoEstimate(
          entry.issueKey,
          totalSecondsByKey.get(entry.issueKey) ?? entry.timeSpentSeconds,
        )
        if (est.warning) postWarnings.push(`${entry.issueKey}: ${est.warning}`)
      }
      // Always timeSpentSeconds. Never send 1d — Jira may treat 1d as 8h.
      const worklog = await writeWorklog(entry.issueKey, {
        timeSpentSeconds: entry.timeSpentSeconds,
        started: entry.started,
        comment: entry.comment,
        adjustEstimate: entry.adjustEstimate,
        newEstimate: entry.adjustEstimate === 'new' ? entry.newEstimate?.trim() : undefined,
      })
      if (entry.autoHandoff) {
        handoffKeys.add(entry.issueKey)
      }
      if (entry.sourceNoteId) {
        try {
          await markNoteLogged(entry.sourceNoteId)
        } catch {
          // Worklog đã lên Jira; lỗi file ghi chú không hoàn tác dòng này.
        }
      }
      results.push({
        issueKey: entry.issueKey,
        worklogId: worklog.id || null,
        timeSpentSeconds: entry.timeSpentSeconds,
        started: entry.started,
        comment: entry.comment ?? '',
        ok: true,
        error: null,
      })
    } catch (error) {
      results.push({
        issueKey: entry.issueKey,
        worklogId: null,
        timeSpentSeconds: entry.timeSpentSeconds,
        started: entry.started,
        comment: entry.comment ?? '',
        ok: false,
        error: messageOf(error),
      })
    }
  }

  for (const issueKey of handoffKeys) {
    const handoff = await runAutoHandoff(issueKey, {
      autoTransition: true,
      assignToReporter: true,
    })
    for (const msg of handoff.warnings) {
      postWarnings.push(`${issueKey}: ${msg}`)
    }
  }

  const okCount = results.filter((entry) => entry.ok).length
  const status: DailyRunStatus = okCount === results.length ? 'submitted' : okCount === 0 ? 'failed' : 'partial'
  const baseWarning = status === 'submitted' ? null : 'Một số dòng không ghi được lên Jira'
  const combinedWarning = [baseWarning, ...postWarnings].filter(Boolean).join(' · ') || null
  const run: HistoryRun = {
    runId: newRunId(),
    date,
    mode: options.mode ?? 'manual',
    executedAt: new Date().toISOString(),
    status,
    warning: combinedWarning,
    entries: results,
  }
    if (io.recordHistory) await io.recordHistory(run)
    else await appendHistory(run)
    return run
  })
}

export async function undoBatch(runId: string): Promise<HistoryRun> {
  if (!/^[\w-]+$/.test(runId)) throw new ApiError(400, 'runId không hợp lệ')
  return withActiveSubmission(() =>
    withFileLock('daily-history', async () => {
      const runs = await readRuns()
      const run = runs.find((item) => item.runId === runId)
      if (!run) throw new ApiError(404, 'Không thấy batch')
      for (const entry of run.entries) {
        if (!entry.ok || !entry.worklogId || entry.reverted) continue
        try {
          await deleteWorklog(entry.issueKey, entry.worklogId)
          entry.reverted = true
          entry.error = null
        } catch (error) {
          entry.error = messageOf(error)
        }
      }
      const stuck = run.entries.some((entry) => entry.ok && entry.worklogId && !entry.reverted)
      run.status = stuck ? 'partial' : 'reverted'
      if (!stuck) run.warning = null
      await writeRuns(runs)
      return run
    }),
  )
}

export async function savePendingNoActivity(dateStr: string, drafts: DraftEntry[], warning: string): Promise<HistoryRun> {
  const run: HistoryRun = {
    runId: newRunId(),
    date: dateStr,
    mode: 'auto_submit',
    executedAt: new Date().toISOString(),
    status: 'pending_no_activity',
    warning,
    entries: drafts.map((entry) => ({
      issueKey: entry.issueKey,
      worklogId: null,
      timeSpentSeconds: entry.timeSpentSeconds,
      started: entry.started,
      comment: entry.comment,
      ok: false,
      error: 'Chưa gửi',
    })),
  }
  await appendHistory(run)
  return run
}
