import { nextWorkDayIso } from '../utils/jira-sprint'
import { localDateString } from '../utils/jira-time'
import { readDailyConfig, type DailyConfig } from './daily-config.service'
import { targetSecondsFromHours } from './daily-allocate'
import { getLastConflictByRepoId, inspectRepos, type RepoInspection } from './git.service'
import type { RepoConflictCheckResult } from '../utils/git-conflict'
import { getMyWorklogsByDate, type MyDatedWorklog } from './jira.service'
import {
  applyNoteTimer,
  createCheckpointNote,
  deferPendingRemindersToNextMorning,
  isNoteReminderPendingToday,
  listNotes,
  type DeferRemindersResult,
  type NoteView,
} from './notes.service'
import { applyTimerAction, listTimers, type TimerView } from './timer.service'

export type ShutdownRunningTimer = {
  kind: 'task' | 'note'
  id: string
  label: string
}

export type ShutdownPendingReminder = {
  id: string
  title: string
  remindAt: string
  linkedIssueKey: string | null
}

export type ShutdownRepoStatus = RepoInspection & {
  lastConflict: RepoConflictCheckResult | null
}

export type ShutdownStatus = {
  date: string
  nextWorkDay: string
  allClear: boolean
  repos: ShutdownRepoStatus[]
  dirtyRepoCount: number
  unpushedRepoCount: number
  logwork: {
    ok: boolean
    loggedSeconds: number
    targetSeconds: number
    missingSeconds: number
    complete: boolean
    error: string | null
  }
  runningTimers: ShutdownRunningTimer[]
  pendingReminders: ShutdownPendingReminder[]
  existingCheckpoint: {
    id: string
    title: string
    body: string
    targetDate: string
    linkedIssueKey: string | null
  } | null
}

export type ShutdownCompleteInput = {
  nextMorningTitle?: string
  nextMorningBody?: string
  linkedIssueKey?: string | null
  stopRunningTimers?: boolean
}

export type ShutdownCompleteResult = {
  ok: boolean
  date: string
  nextWorkDay: string
  stoppedCount: number
  checkpointNote: NoteView | null
}

export type ShutdownSources = {
  now?: Date
  readDailyConfig?: () => Promise<DailyConfig>
  inspectRepos?: () => Promise<RepoInspection[]>
  getLastConflictByRepoId?: (repoId: string) => RepoConflictCheckResult | null
  getMyWorklogsByDate?: (dateStr: string) => Promise<{
    date: string
    worklogs: MyDatedWorklog[]
    alreadyLoggedSeconds: number
  }>
  listTimers?: () => Promise<TimerView[]>
  applyTimerAction?: (key: string, action: 'start' | 'pause' | 'reset') => Promise<TimerView>
  listNotes?: () => Promise<{ notes: NoteView[]; today: string }>
  applyNoteTimer?: (id: string, action: 'start' | 'pause' | 'reset', now?: Date) => Promise<NoteView>
  createCheckpointNote?: (
    input: { title: string; body?: string; linkedIssueKey?: string | null },
    configOverride?: { workDays: number[]; skipDates: string[] },
    now?: Date,
  ) => Promise<NoteView>
  deferPendingReminders?: (
    configOverride?: { workDays: number[]; skipDates: string[] },
    now?: Date,
  ) => Promise<DeferRemindersResult>
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : 'Lỗi không xác định'
}

export async function getShutdownStatus(io: ShutdownSources = {}): Promise<ShutdownStatus> {
  const now = io.now ?? new Date()
  const date = localDateString(now)
  const loadConfig = io.readDailyConfig ?? readDailyConfig
  const loadRepos = io.inspectRepos ?? inspectRepos
  const loadLastConflict = io.getLastConflictByRepoId ?? getLastConflictByRepoId
  const loadWorklogs = io.getMyWorklogsByDate ?? getMyWorklogsByDate
  const loadTimers = io.listTimers ?? listTimers
  const loadNotes = io.listNotes ?? (() => listNotes({ includeClosed: false }, now))

  const config = await loadConfig()
  const nextWorkDay = nextWorkDayIso(date, config.workDays, config.skipDates)
  const targetSeconds = targetSecondsFromHours(config.dailyTargetHours)

  const [repos, worklogResult, timers, notesResult] = await Promise.all([
    loadRepos().catch(() => [] as RepoInspection[]),
    loadWorklogs(date)
      .then((data) => ({ ok: true as const, data }))
      .catch((error: unknown) => ({ ok: false as const, error: errMsg(error) })),
    loadTimers().catch(() => [] as TimerView[]),
    loadNotes().catch(() => ({ notes: [] as NoteView[], today: date })),
  ])

  const dirtyRepoCount = repos.filter((repo) => repo.exists && repo.dirty).length
  const unpushedRepoCount = repos.filter((repo) => repo.exists && repo.aheadCount > 0).length

  const loggedSeconds = worklogResult.ok ? Math.max(0, worklogResult.data.alreadyLoggedSeconds) : 0
  const missingSeconds = Math.max(0, targetSeconds - loggedSeconds)
  const logworkComplete = worklogResult.ok && missingSeconds === 0

  const runningTimers: ShutdownRunningTimer[] = []
  for (const timer of timers) {
    if (timer.running) {
      runningTimers.push({ kind: 'task', id: timer.key, label: `Task ${timer.key}` })
    }
  }
  for (const note of notesResult.notes) {
    if (note.running) {
      runningTimers.push({ kind: 'note', id: note.id, label: note.title })
    }
  }

  const pendingReminders: ShutdownPendingReminder[] = notesResult.notes
    .filter((note) => isNoteReminderPendingToday(note, date))
    .map((note) => ({
      id: note.id,
      title: note.title,
      remindAt: note.remindAt ?? '',
      linkedIssueKey: note.linkedIssueKey,
    }))

  const nextDayPinned = notesResult.notes
    .filter((note) => !note.archived && note.status !== 'done' && note.status !== 'skipped' && note.pinned && note.targetDate === nextWorkDay)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]

  const existingCheckpoint = nextDayPinned
    ? {
        id: nextDayPinned.id,
        title: nextDayPinned.title,
        body: nextDayPinned.body,
        targetDate: nextDayPinned.targetDate,
        linkedIssueKey: nextDayPinned.linkedIssueKey,
      }
    : null

  const allClear =
    dirtyRepoCount === 0 &&
    unpushedRepoCount === 0 &&
    logworkComplete &&
    runningTimers.length === 0 &&
    pendingReminders.length === 0 &&
    Boolean(existingCheckpoint)

  const enrichedRepos: ShutdownRepoStatus[] = repos.map((repo) => ({
    ...repo,
    lastConflict: loadLastConflict(repo.id),
  }))

  return {
    date,
    nextWorkDay,
    allClear,
    repos: enrichedRepos,
    dirtyRepoCount,
    unpushedRepoCount,
    logwork: {
      ok: worklogResult.ok,
      loggedSeconds,
      targetSeconds,
      missingSeconds,
      complete: logworkComplete,
      error: worklogResult.ok ? null : worklogResult.error,
    },
    runningTimers,
    pendingReminders,
    existingCheckpoint,
  }
}

export async function stopAllRunningTimers(
  io: ShutdownSources = {},
): Promise<{ ok: true; stoppedCount: number; stoppedTimers: ShutdownRunningTimer[] }> {
  const now = io.now ?? new Date()
  const date = localDateString(now)
  const loadTimers = io.listTimers ?? listTimers
  const pauseTaskTimer = io.applyTimerAction ?? applyTimerAction
  const loadNotes = io.listNotes ?? (() => listNotes({ includeClosed: false }, now))
  const pauseNoteTimer = io.applyNoteTimer ?? applyNoteTimer

  const [timers, notesResult] = await Promise.all([
    loadTimers().catch(() => [] as TimerView[]),
    loadNotes().catch(() => ({ notes: [] as NoteView[], today: date })),
  ])

  const stoppedTimers: ShutdownRunningTimer[] = []
  for (const timer of timers) {
    if (!timer.running) continue
    await pauseTaskTimer(timer.key, 'pause').catch(() => null)
    stoppedTimers.push({ kind: 'task', id: timer.key, label: `Task ${timer.key}` })
  }
  for (const note of notesResult.notes) {
    if (!note.running) continue
    await pauseNoteTimer(note.id, 'pause', now).catch(() => null)
    stoppedTimers.push({ kind: 'note', id: note.id, label: note.title })
  }

  return {
    ok: true,
    stoppedCount: stoppedTimers.length,
    stoppedTimers,
  }
}

export async function deferShutdownReminders(io: ShutdownSources = {}): Promise<DeferRemindersResult> {
  const now = io.now ?? new Date()
  const loadConfig = io.readDailyConfig ?? readDailyConfig
  const deferFn = io.deferPendingReminders ?? deferPendingRemindersToNextMorning
  const config = await loadConfig()
  return deferFn({ workDays: config.workDays, skipDates: config.skipDates }, now)
}

export async function completeShutdown(
  input: ShutdownCompleteInput = {},
  io: ShutdownSources = {},
): Promise<ShutdownCompleteResult> {
  const now = io.now ?? new Date()
  const date = localDateString(now)
  const loadConfig = io.readDailyConfig ?? readDailyConfig
  const loadTimers = io.listTimers ?? listTimers
  const pauseTaskTimer = io.applyTimerAction ?? applyTimerAction
  const loadNotes = io.listNotes ?? (() => listNotes({ includeClosed: false }, now))
  const pauseNoteTimer = io.applyNoteTimer ?? applyNoteTimer
  const saveCheckpoint = io.createCheckpointNote ?? createCheckpointNote

  const config = await loadConfig()
  const nextWorkDay = nextWorkDayIso(date, config.workDays, config.skipDates)

  let stoppedCount = 0
  if (input.stopRunningTimers !== false) {
    const [timers, notesResult] = await Promise.all([
      loadTimers().catch(() => [] as TimerView[]),
      loadNotes().catch(() => ({ notes: [] as NoteView[], today: date })),
    ])
    for (const timer of timers) {
      if (!timer.running) continue
      await pauseTaskTimer(timer.key, 'pause').catch(() => null)
      stoppedCount += 1
    }
    for (const note of notesResult.notes) {
      if (!note.running) continue
      await pauseNoteTimer(note.id, 'pause', now).catch(() => null)
      stoppedCount += 1
    }
  }

  let checkpointNote: NoteView | null = null
  const title = input.nextMorningTitle?.trim() ?? ''
  if (title) {
    checkpointNote = await saveCheckpoint(
      {
        title,
        body: input.nextMorningBody?.trim() || '',
        linkedIssueKey: input.linkedIssueKey ?? null,
      },
      { workDays: config.workDays, skipDates: config.skipDates },
      now,
    )
  }

  return {
    ok: true,
    date,
    nextWorkDay,
    stoppedCount,
    checkpointNote,
  }
}
