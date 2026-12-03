import path from 'node:path'
import { CURRENT_SCHEMA_VERSION, getConfig, ISSUE_KEY_RE, normalizeIssueKey } from '../config'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'

export type TimerState = {
  elapsedSeconds: number
  runningSince?: number
  updatedAt: string
}

export type TimerView = TimerState & {
  key: string
  running: boolean
  displaySeconds: number
}

type Store = Record<string, TimerState>

const TIMERS_LOCK = 'timers'

function filePath(): string {
  return path.join(getConfig().dataDir, 'timers.json')
}

function sanitize(value: unknown): TimerState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as { elapsedSeconds?: unknown; runningSince?: unknown; updatedAt?: unknown }
  const elapsedSeconds =
    typeof record.elapsedSeconds === 'number' && Number.isFinite(record.elapsedSeconds)
      ? Math.max(0, record.elapsedSeconds)
      : 0
  const runningSince =
    typeof record.runningSince === 'number' && Number.isFinite(record.runningSince)
      ? record.runningSince
      : undefined
  const updatedAt = typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : new Date().toISOString()
  return runningSince ? { elapsedSeconds, runningSince, updatedAt } : { elapsedSeconds, updatedAt }
}

async function readStore(): Promise<Store> {
  const parsed = await readJsonFile(filePath())
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const source =
    'timers' in parsed &&
    (parsed as { timers?: unknown }).timers &&
    typeof (parsed as { timers?: unknown }).timers === 'object'
      ? (parsed as { timers: Record<string, unknown> }).timers
      : (parsed as Record<string, unknown>)
  const store: Store = {}
  for (const [key, value] of Object.entries(source)) {
    if (!ISSUE_KEY_RE.test(key)) continue
    const state = sanitize(value)
    if (state) store[key] = state
  }
  return store
}

async function writeStore(store: Store): Promise<void> {
  await writeJsonAtomic(filePath(), { schemaVersion: CURRENT_SCHEMA_VERSION, timers: store })
}

export function displaySeconds(state: TimerState, now = Date.now()): number {
  const base = Number.isFinite(state.elapsedSeconds) ? Math.max(0, state.elapsedSeconds) : 0
  if (!state.runningSince) return base
  return Math.max(0, base + (now - state.runningSince) / 1000)
}

function toView(key: string, state: TimerState, now = Date.now()): TimerView {
  return {
    key,
    elapsedSeconds: state.elapsedSeconds,
    runningSince: state.runningSince,
    updatedAt: state.updatedAt,
    running: Boolean(state.runningSince),
    displaySeconds: displaySeconds(state, now),
  }
}

export async function listTimers(): Promise<TimerView[]> {
  const store = await readStore()
  const now = Date.now()
  return Object.entries(store).map(([key, state]) => toView(key, state, now))
}

export async function applyTimerAction(rawKey: string, action: 'start' | 'pause' | 'reset'): Promise<TimerView> {
  const key = normalizeIssueKey(rawKey)
  return withFileLock(TIMERS_LOCK, async () => {
    const store = await readStore()
    const now = Date.now()
    const current = store[key] ?? { elapsedSeconds: 0, updatedAt: new Date(now).toISOString() }
    let next: TimerState
    if (action === 'reset') {
      next = { elapsedSeconds: 0, updatedAt: new Date(now).toISOString() }
    } else if (action === 'pause') {
      next = { elapsedSeconds: displaySeconds(current, now), updatedAt: new Date(now).toISOString() }
    } else if (current.runningSince) {
      next = { ...current, updatedAt: new Date(now).toISOString() }
    } else {
      next = { elapsedSeconds: current.elapsedSeconds, runningSince: now, updatedAt: new Date(now).toISOString() }
    }
    store[key] = next
    await writeStore(store)
    return toView(key, next, now)
  })
}
