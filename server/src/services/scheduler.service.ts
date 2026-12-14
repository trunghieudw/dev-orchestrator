import path from 'node:path'
import { CURRENT_SCHEMA_VERSION, getConfig } from '../config'
import { ApiError } from '../utils/http'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'
import { localDateString } from '../utils/jira-time'
import { readDailyConfig } from './daily-config.service'
import { formatHoursMinutes, decideAutoAction, evaluateSchedulerGate } from './daily-allocate'
import { invalidateActivityCache } from './activity.service'
import { invalidateLeaderBoardCache, invalidateLeaderComplianceCache } from './leader-board.service'
import { buildDailyPlan, executeBatchLogwork, getActiveLogworkSubmissions, savePendingNoActivity, type HistoryRun } from './daily-logwork.service'
import { peekDueReminders, type DueNote } from './notes.service'

export type SchedulerStatusName = 'idle' | 'skipped_already_full' | 'pending_no_activity' | 'reminder_ready' | 'submitted' | 'error'

export type SchedulerState = {
  lastRunDate: string | null
  lastAttemptAt: string | null
  status: SchedulerStatusName
  message: string | null
  alreadyLoggedSeconds: number | null
  targetSeconds: number | null
  missingSeconds: number | null
  updatedAt: string | null
  runId: string | null
}

const TICK_MS = 30_000
const RETRY_MS = 5 * 60_000

let started = false
let running = false
let latestDueNotes: DueNote[] = []

async function refreshDueNotes(now: Date): Promise<DueNote[]> {
  try {
    latestDueNotes = await peekDueReminders(now)
  } catch {
    // Giữ snapshot nhắc việc gần nhất nếu file ghi chú chưa đọc được.
  }
  return latestDueNotes
}

function statePath(): string {
  return path.join(getConfig().dataDir, 'scheduler-state.json')
}

function emptyState(): SchedulerState {
  return {
    lastRunDate: null,
    lastAttemptAt: null,
    status: 'idle',
    message: null,
    alreadyLoggedSeconds: null,
    targetSeconds: null,
    missingSeconds: null,
    updatedAt: null,
    runId: null,
  }
}

function isState(value: unknown): value is SchedulerState {
  return Boolean(value && typeof value === 'object' && 'status' in value)
}

async function readState(): Promise<SchedulerState> {
  const raw = await readJsonFile(statePath())
  if (!isState(raw)) return emptyState()
  return { ...emptyState(), ...raw }
}

async function writeState(state: SchedulerState): Promise<void> {
  await withFileLock('scheduler-state', async () => {
    await writeJsonAtomic(statePath(), { schemaVersion: CURRENT_SCHEMA_VERSION, ...state })
  })
}

export async function getSchedulerStatus(now = new Date()): Promise<
  SchedulerState & {
    autoEnabled: boolean
    autoMode: 'remind_only' | 'auto_submit'
    triggerTime: string
    reminder: boolean
    today: string
    dueNotes: DueNote[]
    activeSubmissions: number
  }
> {
  const [config, state, dueNotes] = await Promise.all([readDailyConfig(), readState(), refreshDueNotes(now)])
  const today = localDateString(now)
  const fresh = state.lastRunDate === today
  return {
    ...state,
    status: fresh ? state.status : 'idle',
    message: fresh ? state.message : null,
    autoEnabled: config.autoEnabled,
    autoMode: config.autoMode,
    triggerTime: config.triggerTime,
    reminder: fresh && state.status === 'reminder_ready',
    today,
    dueNotes,
    activeSubmissions: getActiveLogworkSubmissions(),
  }
}

function backoff(state: SchedulerState, now: Date): boolean {
  if (state.status !== 'error' || !state.lastAttemptAt || state.lastRunDate === localDateString(now)) return false
  const elapsed = now.getTime() - Date.parse(state.lastAttemptAt)
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed < RETRY_MS
}

export async function runSchedulerTick(now = new Date()): Promise<void> {
  if (running) return
  running = true
  try {
    await refreshDueNotes(now)
    const config = await readDailyConfig()
    const state = await readState()
    const gate = evaluateSchedulerGate({
      autoEnabled: config.autoEnabled,
      workDays: config.workDays,
      skipDates: config.skipDates,
      now,
      triggerTime: config.triggerTime,
      lastRunDate: state.lastRunDate,
    })
    if (!gate.open || backoff(state, now)) return

    let plan: Awaited<ReturnType<typeof buildDailyPlan>>
    try {
      plan = await buildDailyPlan(gate.today, now)
    } catch (error) {
      await writeState({
        ...state,
        status: 'error',
        message: error instanceof Error ? error.message : 'Không lập được kế hoạch',
        lastAttemptAt: now.toISOString(),
        updatedAt: now.toISOString(),
      })
      return
    }

    const decision = decideAutoAction({
      autoMode: config.autoMode,
      requireActivityForAutoSubmit: config.requireActivityForAutoSubmit,
      missingSeconds: plan.missingSeconds,
      hasActivityToday: plan.hasActivityToday,
    })
    const base = {
      lastRunDate: gate.today,
      lastAttemptAt: now.toISOString(),
      alreadyLoggedSeconds: plan.alreadyLoggedSeconds,
      targetSeconds: plan.targetSeconds,
      missingSeconds: plan.missingSeconds,
      updatedAt: now.toISOString(),
      runId: null as string | null,
    }

    if (decision.action === 'skipped_already_full') {
      await writeState({ ...state, ...base, status: 'skipped_already_full', message: 'Đã đủ giờ trong ngày' })
      return
    }
    if (decision.action === 'pending_no_activity') {
      const warning = 'Không tự ghi vì hôm nay chưa có commit, timer hoặc worklog thủ công'
      const run = await savePendingNoActivity(gate.today, plan.draftEntries, warning)
      await writeState({ ...state, ...base, status: 'pending_no_activity', message: warning, runId: run.runId })
      return
    }
    if (decision.action === 'submit' && plan.draftEntries.length === 0) {
      await writeState({
        ...state,
        ...base,
        status: 'error',
        message: 'Còn thiếu giờ nhưng không có task để ghi. Hãy đặt fallbackTaskKey.',
      })
      return
    }
    if (decision.action === 'reminder_ready') {
      const message =
        plan.missingSeconds > 0
          ? `Đã đến giờ logwork. Còn thiếu ${formatHoursMinutes(plan.missingSeconds)}.`
          : 'Đã đến giờ logwork.'
      await writeState({ ...state, ...base, status: 'reminder_ready', message })
      return
    }

    try {
      const run: HistoryRun = await executeBatchLogwork(
        gate.today,
        plan.draftEntries.map((entry) => ({
          issueKey: entry.issueKey,
          timeSpentSeconds: entry.timeSpentSeconds,
          started: entry.started,
          comment: entry.comment,
          adjustEstimate: entry.adjustEstimate,
          sourceNoteId: entry.sourceNoteId,
        })),
        { allowOverTarget: false, mode: 'auto_submit' },
      )
      if (run.entries.some((item) => item.ok)) {
        invalidateActivityCache()
        invalidateLeaderBoardCache()
        invalidateLeaderComplianceCache()
      }
      await writeState({
        ...state,
        ...base,
        status: run.status === 'submitted' ? 'submitted' : 'error',
        message: run.status === 'submitted' ? 'Đã tự ghi logwork' : run.warning,
        runId: run.runId,
      })
    } catch (error) {
      const terminal = error instanceof ApiError && (error.status === 400 || error.status === 409)
      await writeState({
        ...state,
        ...base,
        lastRunDate: terminal ? gate.today : state.lastRunDate,
        status: 'error',
        message: error instanceof Error ? error.message : 'Tự ghi thất bại',
        lastAttemptAt: now.toISOString(),
      })
    }
  } finally {
    running = false
  }
}

export function startScheduler(): void {
  if (started) return
  started = true
  const handle = setInterval(() => {
    void runSchedulerTick().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'scheduler lỗi'
      console.error(`Daily logwork scheduler: ${message}`)
    })
  }, TICK_MS)
  if (typeof handle.unref === 'function') handle.unref()
  void runSchedulerTick().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'scheduler lỗi'
    console.error(`Daily logwork scheduler: ${message}`)
  })
}
