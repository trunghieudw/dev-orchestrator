import { formatJiraDcTimestamp, jiraStartedLocalDate, localDateString, parseJiraStarted } from './jira-time'

export type ParsedSprint = {
  id: number | null
  name: string
  state: string | null
  startDate: string | null
  endDate: string | null
  goal: string | null
}

export type WorklogGroupInput = {
  worklogId: string
  issueKey: string
  summary: string
  status: string
  timeSpentSeconds: number
  started: string | null
  comment: string
  jiraUrl?: string
}

export type WorklogGroupEntry = {
  worklogId: string
  issueKey: string
  summary: string
  status: string
  timeSpentSeconds: number
  started: string
  ended: string
  comment: string
  jiraUrl: string
}

export type WorklogDayGroup = {
  date: string
  totalSeconds: number
  entries: WorklogGroupEntry[]
}

const SPRINT_FIELD_KEYS = [
  'rapidViewId',
  'autoStartStop',
  'activatedDate',
  'completeDate',
  'startDate',
  'endDate',
  'sequence',
  'synced',
  'state',
  'goal',
  'name',
  'id',
] as const

const SPRINT_FIELD_PATTERN = new RegExp(`(?:^|,)\\s*(${SPRINT_FIELD_KEYS.join('|')})=`, 'g')

function blankToNull(value: string | null | undefined): string | null {
  if (value == null) return null
  const trimmed = value.trim()
  if (!trimmed || /^<null>$/i.test(trimmed) || trimmed.toLowerCase() === 'null') return null
  return trimmed
}

function numericId(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim())
  return null
}

export function isIsoDate(value: string): boolean {
  return sprintCalendarDate(value) === value
}

/** Calendar day for a date-only string or a Jira/ISO timestamp, in local time. */
export function sprintCalendarDate(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number)
    const date = new Date(year, month - 1, day)
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
    return trimmed
  }
  const parsed = parseJiraStarted(trimmed)
  if (!parsed) return null
  return localDateString(parsed)
}

export function addIsoDays(isoDate: string, days: number): string | null {
  const calendar = sprintCalendarDate(isoDate)
  if (!calendar) return null
  const [year, month, day] = calendar.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  date.setDate(date.getDate() + days)
  return localDateString(date)
}

/** Finds the next working calendar day after fromDate respecting workDays and skipDates. */
export function nextWorkDayIso(
  fromDate: string,
  workDays: readonly number[],
  skipDates: readonly string[],
): string {
  const start = sprintCalendarDate(fromDate) ?? localDateString(new Date())
  const allowed = new Set(workDays.length > 0 ? workDays : [1, 2, 3, 4, 5])
  const skipped = new Set(skipDates)
  for (let offset = 1; offset <= 60; offset += 1) {
    const candidate = addIsoDays(start, offset)
    if (!candidate) break
    const [year, month, day] = candidate.split('-').map(Number)
    const weekday = new Date(year, month - 1, day).getDay()
    if (allowed.has(weekday) && !skipped.has(candidate)) return candidate
  }
  return addIsoDays(start, 1) ?? start
}

function parseGreenHopperSprint(raw: string): ParsedSprint | null {
  const open = raw.indexOf('[')
  const close = raw.lastIndexOf(']')
  if (open < 0 || close <= open) return null
  const body = raw.slice(open + 1, close)
  const matches = [...body.matchAll(SPRINT_FIELD_PATTERN)]
  if (matches.length === 0) return null
  const fields: Record<string, string> = {}
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index]
    const key = match[1]
    if (!key || match.index == null) continue
    const valueStart = match.index + match[0].length
    const valueEnd = index + 1 < matches.length ? (matches[index + 1]?.index ?? body.length) : body.length
    fields[key] = body.slice(valueStart, valueEnd).trim()
  }
  const id = numericId(fields.id)
  const name = blankToNull(fields.name) ?? ''
  const state = blankToNull(fields.state)
  if (id == null && !name && !state) return null
  return {
    id,
    name,
    state,
    startDate: blankToNull(fields.startDate),
    endDate: blankToNull(fields.endDate),
    goal: blankToNull(fields.goal),
  }
}

function parseSprintObject(raw: Record<string, unknown>): ParsedSprint | null {
  const id = numericId(raw.id)
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  const state = typeof raw.state === 'string' ? blankToNull(raw.state) : null
  if (id == null && !name && !state) return null
  return {
    id,
    name,
    state,
    startDate: typeof raw.startDate === 'string' ? blankToNull(raw.startDate) : null,
    endDate: typeof raw.endDate === 'string' ? blankToNull(raw.endDate) : null,
    goal: typeof raw.goal === 'string' ? blankToNull(raw.goal) : null,
  }
}

export function parseSprintValue(raw: unknown): ParsedSprint | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('{')) {
      try {
        return parseSprintValue(JSON.parse(trimmed) as unknown)
      } catch {
        return parseGreenHopperSprint(trimmed)
      }
    }
    return parseGreenHopperSprint(trimmed)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return parseSprintObject(raw as Record<string, unknown>)
}

function sprintEndMillis(value: string | null | undefined): number | null {
  if (!value) return null
  const trimmed = value.trim()
  const parsed = parseJiraStarted(trimmed.includes('T') ? trimmed : `${trimmed}T23:59:59`)
  return parsed ? parsed.getTime() : null
}

export function pickActiveSprint<T extends { state?: string | null; endDate?: string | null }>(sprints: readonly T[]): T | null {
  const list = sprints.filter((item) => item != null)
  if (list.length === 0) return null
  const active = list.filter((item) => (item.state ?? '').toUpperCase() === 'ACTIVE')
  const pool = active.length > 0 ? active : list
  let best = pool[0]
  let bestEnd = sprintEndMillis(best.endDate)
  for (let index = 1; index < pool.length; index += 1) {
    const candidate = pool[index]
    const end = sprintEndMillis(candidate.endDate)
    if (bestEnd == null && end != null) {
      best = candidate
      bestEnd = end
      continue
    }
    if (bestEnd != null && end != null && end > bestEnd) {
      best = candidate
      bestEnd = end
    }
  }
  return best
}

export function countRemainingWorkDays(
  fromDate: string,
  endDate: string,
  workDays: readonly number[],
  skipDates: readonly string[],
): number {
  const start = sprintCalendarDate(fromDate)
  const end = sprintCalendarDate(endDate)
  if (!start || !end || start > end) return 0
  const allowed = new Set(workDays)
  const skipped = new Set(skipDates)
  let count = 0
  let cursor = start
  for (let guard = 0; guard < 800; guard += 1) {
    const [year, month, day] = cursor.split('-').map(Number)
    const date = new Date(year, month - 1, day)
    if (allowed.has(date.getDay()) && !skipped.has(cursor)) count += 1
    if (cursor === end) break
    const next = addIsoDays(cursor, 1)
    if (!next || next <= cursor) break
    cursor = next
  }
  return count
}

export function groupWorklogsByLocalDate(entries: readonly WorklogGroupInput[]): Record<string, WorklogDayGroup> {
  const groups: Record<string, WorklogDayGroup> = {}
  for (const entry of entries) {
    if (!entry.started) continue
    const date = jiraStartedLocalDate(entry.started)
    const startedAt = parseJiraStarted(entry.started)
    if (!date || !startedAt) continue
    const seconds = Number.isFinite(entry.timeSpentSeconds) ? Math.max(0, Math.round(entry.timeSpentSeconds)) : 0
    const endedAt = new Date(startedAt.getTime() + seconds * 1000)
    const item: WorklogGroupEntry = {
      worklogId: entry.worklogId,
      issueKey: entry.issueKey,
      summary: entry.summary,
      status: entry.status,
      timeSpentSeconds: seconds,
      started: entry.started,
      ended: formatJiraDcTimestamp(endedAt),
      comment: entry.comment,
      jiraUrl: entry.jiraUrl ?? '',
    }
    const bucket = groups[date] ?? { date, totalSeconds: 0, entries: [] }
    bucket.entries.push(item)
    bucket.totalSeconds += seconds
    groups[date] = bucket
  }
  for (const bucket of Object.values(groups)) {
    bucket.entries.sort((left, right) => {
      const leftMs = parseJiraStarted(left.started)?.getTime() ?? 0
      const rightMs = parseJiraStarted(right.started)?.getTime() ?? 0
      return leftMs - rightMs
    })
  }
  return groups
}
