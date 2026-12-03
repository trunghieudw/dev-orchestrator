import { getConfig, type RepoConfig } from '../config'
import { localDateString } from '../utils/jira-time'
import { addIsoDays, type WorklogGroupEntry } from '../utils/jira-sprint'
import { readDailyConfig } from './daily-config.service'
import { targetSecondsFromHours } from './daily-allocate'
import { getActivityCommitsByRange, inspectRepos, type RepoInspection } from './git.service'
import { getMyWorklogsByRange } from './jira.service'
import { localDateOfIso } from './notes-logic'
import { listNotes, type NoteView } from './notes.service'

export type ActivityDay = {
  date: string
  worklogSeconds: number
  commitCount: number
  commitByRepo: Record<string, number>
  noteCount: number
  isWorkDay: boolean
  isSkipDate: boolean
}

export type ActivitySummary = {
  totalWorklogSeconds: number
  totalCommits: number
  totalNotes: number
  mostActiveMonth: {
    month: string
    worklogSeconds: number
    workDaysMet: number
    commits: number
  } | null
  mostActiveCommitDay: {
    date: string
    commitCount: number
  } | null
  longestStreakDays: number
  currentStreakDays: number
}

export type BreakdownSegment = {
  id: string
  label: string
  seconds: number
  percent: number
  color: string
}

export type TodayBreakdown = {
  totalLoggedSeconds: number
  unloggedNoteSeconds: number
  segments: BreakdownSegment[]
}

export type ActivityReport = {
  from: string
  to: string
  today: string
  dailyTargetHours: number
  targetSeconds: number
  jiraOk: boolean
  jiraError: string | null
  days: ActivityDay[]
  summary: ActivitySummary
  todayBreakdown: TodayBreakdown
  todayCommits: {
    total: number
    byRepo: Record<string, number>
  }
  repos: RepoInspection[]
}

const CACHE_TTL_MS = 120_000
let cachedReport: { today: string; expiresAt: number; data: ActivityReport } | null = null

export function invalidateActivityCache(): void {
  cachedReport = null
}

function weekdayOf(isoDate: string): number {
  const [year, month, day] = isoDate.split('-').map(Number)
  return new Date(year, month - 1, day).getDay()
}

/** Return Monday-aligned range covering the last `weeks` weeks ending at `todayIso`. */
export function activityGridRange(todayIso: string, weeks = 53): { from: string; to: string } {
  const weekday = weekdayOf(todayIso)
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday
  const thisMonday = addIsoDays(todayIso, mondayOffset) ?? todayIso
  const from = addIsoDays(thisMonday, -(Math.max(1, weeks) - 1) * 7) ?? todayIso
  return { from, to: todayIso }
}

export function computeActivityOverview(input: {
  from: string
  to: string
  today: string
  targetSeconds: number
  workDays: readonly number[]
  skipDates: readonly string[]
  worklogSecondsByDate: Record<string, number>
  gitCommitsByDate: Record<string, { total: number; byRepo: Record<string, number> }>
  notesCountByDate: Record<string, number>
}): { days: ActivityDay[]; summary: ActivitySummary } {
  const workSet = new Set(input.workDays)
  const skipSet = new Set(input.skipDates)
  const days: ActivityDay[] = []

  let cursor = input.from
  for (let guard = 0; guard < 420 && cursor <= input.to; guard += 1) {
    const isWorkDay = workSet.has(weekdayOf(cursor))
    const isSkipDate = skipSet.has(cursor)
    const git = input.gitCommitsByDate[cursor]
    days.push({
      date: cursor,
      worklogSeconds: Math.max(0, Math.round(input.worklogSecondsByDate[cursor] ?? 0)),
      commitCount: Math.max(0, Math.round(git?.total ?? 0)),
      commitByRepo: git?.byRepo ?? {},
      noteCount: Math.max(0, Math.round(input.notesCountByDate[cursor] ?? 0)),
      isWorkDay,
      isSkipDate,
    })
    if (cursor === input.to) break
    const next = addIsoDays(cursor, 1)
    if (!next || next <= cursor) break
    cursor = next
  }

  let totalWorklogSeconds = 0
  let totalCommits = 0
  let totalNotes = 0
  const months = new Map<string, { month: string; worklogSeconds: number; workDaysMet: number; commits: number; notes: number }>()
  let mostActiveCommitDay: { date: string; commitCount: number } | null = null

  let longestStreakDays = 0
  let runningStreak = 0

  for (const day of days) {
    totalWorklogSeconds += day.worklogSeconds
    totalCommits += day.commitCount
    totalNotes += day.noteCount

    const monthKey = day.date.slice(0, 7)
    const monthRow = months.get(monthKey) ?? { month: monthKey, worklogSeconds: 0, workDaysMet: 0, commits: 0, notes: 0 }
    monthRow.worklogSeconds += day.worklogSeconds
    monthRow.commits += day.commitCount
    monthRow.notes += day.noteCount

    const workable = day.isWorkDay && !day.isSkipDate
    if (workable && input.targetSeconds > 0 && day.worklogSeconds >= input.targetSeconds) {
      monthRow.workDaysMet += 1
    }
    months.set(monthKey, monthRow)

    if (day.commitCount > 0) {
      if (!mostActiveCommitDay || day.commitCount > mostActiveCommitDay.commitCount || (day.commitCount === mostActiveCommitDay.commitCount && day.date > mostActiveCommitDay.date)) {
        mostActiveCommitDay = { date: day.date, commitCount: day.commitCount }
      }
    }

    if (workable) {
      if (input.targetSeconds > 0 && day.worklogSeconds >= input.targetSeconds) {
        runningStreak += 1
        if (runningStreak > longestStreakDays) longestStreakDays = runningStreak
      } else {
        runningStreak = 0
      }
    }
  }

  let currentStreakDays = 0
  for (let index = days.length - 1; index >= 0; index -= 1) {
    const day = days[index]
    if (!day.isWorkDay || day.isSkipDate) continue
    if (input.targetSeconds > 0 && day.worklogSeconds >= input.targetSeconds) {
      currentStreakDays += 1
      continue
    }
    // An in-progress workday doesn't break an active streak carried from previous workdays.
    if (day.date === input.today) continue
    break
  }

  const activeMonths = [...months.values()].filter((m) => m.worklogSeconds > 0 || m.commits > 0 || m.notes > 0)
  activeMonths.sort(
    (left, right) =>
      right.workDaysMet - left.workDaysMet ||
      right.worklogSeconds - left.worklogSeconds ||
      right.commits - left.commits ||
      right.month.localeCompare(left.month),
  )
  const topMonth = activeMonths[0]

  return {
    days,
    summary: {
      totalWorklogSeconds,
      totalCommits,
      totalNotes,
      mostActiveMonth: topMonth
        ? {
            month: topMonth.month,
            worklogSeconds: topMonth.worklogSeconds,
            workDaysMet: topMonth.workDaysMet,
            commits: topMonth.commits,
          }
        : null,
      mostActiveCommitDay,
      longestStreakDays,
      currentStreakDays,
    },
  }
}

function repoMetaForBreakdown(repoId: string, name: string): { id: string; label: string; color: string } {
  if (repoId === 'be') return { id: 'be', label: 'BE', color: '#1D8BF1' }
  if (repoId === 'admin') return { id: 'admin', label: 'Admin FE', color: '#7C3AED' }
  return { id: repoId, label: name, color: '#3B82F6' }
}

/** Classify today's Jira worklogs into BE / Admin FE / Dev Notes / Other segments. */
export function computeTodayBreakdown(input: {
  todayEntries: ReadonlyArray<Pick<WorklogGroupEntry, 'issueKey' | 'summary' | 'timeSpentSeconds'>>
  repos: ReadonlyArray<Pick<RepoConfig, 'id' | 'name' | 'matchKeywords'>>
  todayRepoKeys: Record<string, string[]>
  todayNoteLinkedKeys: ReadonlySet<string>
  unloggedNoteSeconds: number
}): TodayBreakdown {
  const buckets = new Map<string, { id: string; label: string; seconds: number; color: string; order: number }>()
  const add = (id: string, label: string, color: string, order: number, seconds: number) => {
    if (seconds <= 0) return
    const current = buckets.get(id) ?? { id, label, seconds: 0, color, order }
    current.seconds += seconds
    buckets.set(id, current)
  }

  let totalLoggedSeconds = 0
  for (const entry of input.todayEntries) {
    const seconds = Math.max(0, Math.round(entry.timeSpentSeconds))
    if (seconds <= 0) continue
    totalLoggedSeconds += seconds

    const key = entry.issueKey.trim().toUpperCase()
    const summaryUpper = entry.summary.toUpperCase()
    let matched = input.repos.filter((repo) => (input.todayRepoKeys[repo.id] ?? []).includes(key))
    if (matched.length === 0) {
      matched = input.repos.filter((repo) =>
        repo.matchKeywords.some((keyword) => summaryUpper.includes(keyword.toUpperCase())),
      )
    }

    if (matched.length === 1) {
      const repo = matched[0]
      const meta = repoMetaForBreakdown(repo.id, repo.name)
      const order = repo.id === 'be' ? 0 : repo.id === 'admin' ? 1 : 2
      add(meta.id, meta.label, meta.color, order, seconds)
      continue
    }

    if (matched.length > 1) {
      const share = Math.floor(seconds / matched.length)
      let remainder = seconds - share * matched.length
      for (const repo of matched) {
        const extra = remainder > 0 ? 1 : 0
        if (remainder > 0) remainder -= 1
        const meta = repoMetaForBreakdown(repo.id, repo.name)
        const order = repo.id === 'be' ? 0 : repo.id === 'admin' ? 1 : 2
        add(meta.id, meta.label, meta.color, order, share + extra)
      }
      continue
    }

    if (input.todayNoteLinkedKeys.has(key)) {
      add('notes', 'Dev Notes', '#22C55E', 3, seconds)
    } else {
      add('other', 'Khác', '#71717A', 4, seconds)
    }
  }

  const segments: BreakdownSegment[] = [...buckets.values()]
    .sort((left, right) => left.order - right.order || right.seconds - left.seconds)
    .map((bucket) => ({
      id: bucket.id,
      label: bucket.label,
      seconds: bucket.seconds,
      percent: totalLoggedSeconds > 0 ? Math.round((bucket.seconds / totalLoggedSeconds) * 100) : 0,
      color: bucket.color,
    }))

  return {
    totalLoggedSeconds,
    unloggedNoteSeconds: Math.max(0, Math.round(input.unloggedNoteSeconds)),
    segments,
  }
}

export function buildNotesDateCounts(notes: readonly NoteView[], from: string, to: string): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const note of notes) {
    const dates = new Set<string>()
    const created = localDateOfIso(note.createdAt)
    if (created) dates.add(created)
    if (note.status === 'done') {
      const completed = localDateOfIso(note.completedAt)
      if (completed) dates.add(completed)
    }
    if (note.targetDate) dates.add(note.targetDate)

    for (const date of dates) {
      if (date < from || date > to) continue
      counts[date] = (counts[date] ?? 0) + 1
    }
  }
  return counts
}

export async function getActivityReport(options: { refresh?: boolean; now?: Date } = {}): Promise<ActivityReport> {
  const now = options.now ?? new Date()
  const today = localDateString(now)
  if (!options.refresh && cachedReport && cachedReport.today === today && cachedReport.expiresAt > Date.now()) {
    return cachedReport.data
  }

  const { from, to } = activityGridRange(today, 53)
  const appConfig = getConfig()
  const dailyConfig = await readDailyConfig()
  const targetSeconds = targetSecondsFromHours(dailyConfig.dailyTargetHours)

  const [worklogResult, gitScan, repos, notesPayload] = await Promise.all([
    getMyWorklogsByRange(from, to)
      .then((groups) => ({ ok: true as const, groups, error: null as string | null }))
      .catch((error: unknown) => ({
        ok: false as const,
        groups: {} as Awaited<ReturnType<typeof getMyWorklogsByRange>>,
        error: error instanceof Error ? error.message : 'Không đọc được Jira worklogs',
      })),
    getActivityCommitsByRange(from, to, dailyConfig.gitAuthor),
    inspectRepos(),
    listNotes({ includeClosed: true }, now).catch(() => ({ notes: [] as NoteView[], today })),
  ])

  const worklogSecondsByDate: Record<string, number> = {}
  for (const [date, group] of Object.entries(worklogResult.groups)) {
    worklogSecondsByDate[date] = group.totalSeconds
  }

  const notes = notesPayload.notes
  const notesCountByDate = buildNotesDateCounts(notes, from, to)

  const { days, summary } = computeActivityOverview({
    from,
    to,
    today,
    targetSeconds,
    workDays: dailyConfig.workDays,
    skipDates: dailyConfig.skipDates,
    worklogSecondsByDate,
    gitCommitsByDate: gitScan.byDate,
    notesCountByDate,
  })

  const todayNotes = notes.filter(
    (note) => note.targetDate === today || note.overdueDays > 0 || localDateOfIso(note.completedAt) === today,
  )
  const todayNoteLinkedKeys = new Set<string>()
  let unloggedNoteSeconds = 0
  for (const note of todayNotes) {
    if (note.loggedToWorklog && note.linkedIssueKey) todayNoteLinkedKeys.add(note.linkedIssueKey.toUpperCase())
    if (!note.loggedToWorklog && note.displaySeconds > 0) unloggedNoteSeconds += note.displaySeconds
  }

  const todayEntries = worklogResult.groups[today]?.entries ?? []
  const todayBreakdown = computeTodayBreakdown({
    todayEntries,
    repos: appConfig.repos,
    todayRepoKeys: gitScan.todayRepoKeys,
    todayNoteLinkedKeys,
    unloggedNoteSeconds,
  })

  const todayGit = gitScan.byDate[today] ?? { total: 0, byRepo: {} }

  const report: ActivityReport = {
    from,
    to,
    today,
    dailyTargetHours: dailyConfig.dailyTargetHours,
    targetSeconds,
    jiraOk: worklogResult.ok,
    jiraError: worklogResult.error,
    days,
    summary,
    todayBreakdown,
    todayCommits: {
      total: todayGit.total,
      byRepo: todayGit.byRepo,
    },
    repos,
  }

  cachedReport = {
    today,
    expiresAt: Date.now() + CACHE_TTL_MS,
    data: report,
  }
  return report
}
