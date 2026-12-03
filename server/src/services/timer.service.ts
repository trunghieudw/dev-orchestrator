import fs from 'node:fs/promises'
import path from 'node:path'
import { CURRENT_SCHEMA_VERSION, getConfig, ISSUE_KEY_RE, normalizeIssueKey } from '../config'
import { assertSchemaNotNewer } from '../utils/storage-guard'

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

let queue: Promise<unknown> = Promise.resolve()

function filePath(): string {
  return path.join(getConfig().dataDir, 'timers.json')
}

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function sanitize(value: unknown): TimerState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as { elapsedSeconds?: unknown; runningSince?: unknown; updatedAt?: unknown }
  const elapsedSeconds = typeof record.elapsedSeconds === 'number' && Number.isFinite(record.elapsedSeconds) ? Math.max(0, record.elapsedSeconds) : 0
  const runningSince = typeof record.runningSince === 'number' && Number.isFinite(record.runningSince) ? record.runningSince : undefined
  const updatedAt = typeof record.updatedAt === 'string' && record.updatedAt ? record.updatedAt : new Date().toISOString()
  return runningSince ? { elapsedSeconds, runningSince, updatedAt } : { elapsedSeconds, updatedAt }
}

async function readStore(): Promise<Store> {
  try {
    const raw = await fs.readFile(filePath(), 'utf8')
    const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
    assertSchemaNotNewer(parsed, 'timers.json')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const source =
      'timers' in parsed && (parsed as { timers?: unknown }).timers && typeof (parsed as { timers?: unknown }).timers === 'object'
        ? ((parsed as { timers: Record<string, unknown> }).timers)
        : (parsed as Record<string, unknown>)
    const store: Store = {}
    for (const [key, value] of Object.entries(source)) {
      if (!ISSUE_KEY_RE.test(key)) continue
      const state = sanitize(value)
      if (state) store[key] = state
    }
    return store
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
}

async function writeStore(store: Store): Promise<void> {
  const target = filePath()
  await fs.mkdir(path.dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.tmp`
  await fs.writeFile(
    tmp,
    `${JSON.stringify({ schemaVersion: CURRENT_SCHEMA_VERSION, timers: store }, null, 2)}\n`,
    'utf8',
  )
  try {
    await fs.rename(tmp, target)
  } catch {
    await fs.copyFile(tmp, target)
    await fs.unlink(tmp).catch(() => undefined)
  }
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
  return withLock(async () => {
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
