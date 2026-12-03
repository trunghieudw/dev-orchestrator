import { Activity } from 'lucide-react'
import { useMemo, useState } from 'react'
import { formatHoursMinutes } from '../notes'
import type { ActivityDay, ActivityReport } from '../types'

type HeatmapMode = 'all' | 'logwork' | 'git' | 'notes'

type Props = {
  report: ActivityReport | null
  loading: boolean
  onOpenDate?: (date: string) => void
}

const HEAT_COLORS = ['var(--heat-0)', 'var(--heat-1)', 'var(--heat-2)', 'var(--heat-3)', 'var(--heat-4)'] as const
const WEEKDAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']

function weekdayMondayIndex(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  const day = new Date(y, m - 1, d).getDay()
  return day === 0 ? 6 : day - 1
}

function formatDmY(iso: string): string {
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${y}`
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-')
  return `Thg ${Number(m)}/${y}`
}

function worklogLevel(seconds: number, targetSeconds: number, targetHours: number): 0 | 1 | 2 | 3 | 4 {
  if (seconds <= 0) return 0
  if (targetSeconds > 0 && seconds >= targetSeconds) return 4
  if (Math.abs(targetHours - 9) < 0.01) {
    const hours = seconds / 3600
    if (hours >= 7) return 3
    if (hours >= 4) return 2
    return 1
  }
  const ratio = targetSeconds > 0 ? seconds / targetSeconds : 0
  if (ratio >= 7 / 9) return 3
  if (ratio >= 4 / 9) return 2
  return 1
}

function commitLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0
  if (count >= 10) return 4
  if (count >= 6) return 3
  if (count >= 3) return 2
  return 1
}

function noteLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0
  if (count >= 5) return 4
  if (count >= 3) return 3
  if (count >= 2) return 2
  return 1
}

function levelForDay(day: ActivityDay, mode: HeatmapMode, targetSeconds: number, targetHours: number): 0 | 1 | 2 | 3 | 4 {
  if (mode === 'logwork') return worklogLevel(day.worklogSeconds, targetSeconds, targetHours)
  if (mode === 'git') return commitLevel(day.commitCount)
  if (mode === 'notes') return noteLevel(day.noteCount)
  const wl = worklogLevel(day.worklogSeconds, targetSeconds, targetHours)
  const gl = commitLevel(day.commitCount)
  const nl = noteLevel(day.noteCount)
  return Math.max(wl, gl, nl) as 0 | 1 | 2 | 3 | 4
}

export function ActivityHeatmapCard({ report, loading, onOpenDate }: Props) {
  const [mode, setMode] = useState<HeatmapMode>('all')
  const [hovered, setHovered] = useState<ActivityDay | null>(null)

  const targetHours = report?.dailyTargetHours ?? 9
  const targetSeconds = report?.targetSeconds ?? 9 * 3600

  const { weeks, monthLabels } = useMemo(() => {
    const days = report?.days ?? []
    if (days.length === 0) return { weeks: [] as Array<Array<ActivityDay | null>>, monthLabels: [] as Array<string | null> }

    const cols: Array<Array<ActivityDay | null>> = []
    let current: Array<ActivityDay | null> = Array.from({ length: 7 }, () => null)
    const firstRow = weekdayMondayIndex(days[0]!.date)
    let row = firstRow

    for (const day of days) {
      const expectedRow = weekdayMondayIndex(day.date)
      if (expectedRow < row && current.some((cell) => cell !== null)) {
        cols.push(current)
        current = Array.from({ length: 7 }, () => null)
      }
      row = expectedRow
      current[row] = day
      if (row === 6) {
        cols.push(current)
        current = Array.from({ length: 7 }, () => null)
        row = 0
      }
    }
    if (current.some((cell) => cell !== null)) cols.push(current)

    let lastLabeledCol = -3
    let prevMonth = ''
    const labels: Array<string | null> = cols.map((col, colIndex) => {
      const firstDay = col.find((cell): cell is ActivityDay => cell != null)
      if (!firstDay) return null
      const month = firstDay.date.slice(0, 7)
      const firstOfMonth = col.find((cell) => cell != null && cell.date.endsWith('-01'))
      const targetMonth = firstOfMonth ? firstOfMonth.date.slice(0, 7) : month
      if (targetMonth !== prevMonth && colIndex - lastLabeledCol >= 3) {
        prevMonth = targetMonth
        lastLabeledCol = colIndex
        return `Thg ${Number(targetMonth.slice(5, 7))}`
      }
      prevMonth = targetMonth
      return null
    })

    return { weeks: cols, monthLabels: labels }
  }, [report?.days])

  const headerStat = useMemo(() => {
    if (!report) return null
    if (mode === 'git') return `${report.summary.totalCommits} commits`
    if (mode === 'notes') return `${report.summary.totalNotes} ghi chú`
    if (mode === 'logwork') return `${Math.round(report.summary.totalWorklogSeconds / 3600)}h đã log`
    return `${Math.round(report.summary.totalWorklogSeconds / 3600)}h · ${report.summary.totalCommits} commits`
  }, [mode, report])

  const tabs: Array<{ id: HeatmapMode; label: string }> = [
    { id: 'all', label: 'Tất cả' },
    { id: 'logwork', label: `Logwork (${targetHours}h)` },
    { id: 'git', label: 'Git Commits' },
    { id: 'notes', label: 'Dev Notes' },
  ]

  const summary = report?.summary

  return (
    <section className="rounded-[14px] bg-[#f5f5f5] p-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="mr-auto flex flex-wrap items-baseline gap-2.5">
          <h2 className="flex items-center gap-2 text-[14px] font-medium text-[#111]">
            <Activity size={18} strokeWidth={1.5} className="text-[#52525B]" />
            Hoạt động 12 tháng
          </h2>
          {headerStat ? <span className="text-[12px] tabular-nums text-[#71717a]">{headerStat}</span> : null}
        </div>
        <div className="seg-pill" role="tablist" aria-label="Lọc biểu đồ hoạt động">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={mode === tab.id}
              aria-pressed={mode === tab.id}
              onClick={() => setMode(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {loading && !report ? (
        <p className="mt-4 text-[12px] text-[#71717a]">Đang tổng hợp dữ liệu 12 tháng...</p>
      ) : weeks.length === 0 ? (
        <p className="mt-4 text-[12px] text-[#71717a]">Chưa có dữ liệu hoạt động.</p>
      ) : (
        <div className="mt-4 overflow-x-auto pb-1">
          <div className="inline-block min-w-full pr-4">
            <div className="flex items-start gap-2">
              <div className="grid shrink-0 grid-rows-7 gap-[3px] pt-[18px] text-[10px] leading-[12px] text-[#71717a]">
                <span className="h-[12px]">T2</span>
                <span className="h-[12px]" />
                <span className="h-[12px]">T4</span>
                <span className="h-[12px]" />
                <span className="h-[12px]">T6</span>
                <span className="h-[12px]" />
                <span className="h-[12px]" />
              </div>
              <div className="flex flex-col">
                <div
                  className="mb-1.5 grid gap-[3px] text-[10px] leading-[12px] text-[#71717a]"
                  style={{ gridTemplateColumns: `repeat(${weeks.length}, 12px)` }}
                >
                  {monthLabels.map((label, idx) => (
                    <span key={idx} className="whitespace-nowrap">
                      {label ?? ''}
                    </span>
                  ))}
                </div>
                <div className="flex gap-[3px]" onMouseLeave={() => setHovered(null)}>
                  {weeks.map((week, weekIdx) => (
                    <div key={weekIdx} className="grid grid-rows-7 gap-[3px]">
                      {week.map((day, rowIdx) => {
                        if (!day) {
                          return <span key={rowIdx} className="h-[12px] w-[12px]" aria-hidden="true" />
                        }
                        const level = levelForDay(day, mode, targetSeconds, targetHours)
                        const [y, m, d] = day.date.split('-').map(Number)
                        const wd = WEEKDAY_SHORT[new Date(y, m - 1, d).getDay()]
                        const tip = `${wd} ${formatDmY(day.date)} · ${formatHoursMinutes(day.worklogSeconds)} · ${day.commitCount} commit · ${day.noteCount} ghi chú`
                        return (
                          <button
                            key={day.date}
                            type="button"
                            onMouseEnter={() => setHovered(day)}
                            onFocus={() => setHovered(day)}
                            onClick={() => onOpenDate?.(day.date)}
                            title={tip}
                            aria-label={tip}
                            className="h-[12px] w-[12px] rounded-[2px] border border-black/[0.04] transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#18181b]"
                            style={{ backgroundColor: HEAT_COLORS[level] }}
                          />
                        )
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#71717a]">
              <span className="min-w-0 truncate tabular-nums">
                {hovered
                  ? `${formatDmY(hovered.date)}: ${formatHoursMinutes(hovered.worklogSeconds)} đã log · ${hovered.commitCount} commits · ${hovered.noteCount} Dev Notes`
                  : report && !report.jiraOk
                    ? 'Jira chưa kết nối — đang hiển thị Git Commits & Dev Notes'
                    : 'Bấm vào một ô ngày để mở Daily Logwork của ngày đó'}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1.5">
                <span>Less</span>
                {HEAT_COLORS.map((color, index) => (
                  <span
                    key={index}
                    className="h-[10px] w-[10px] rounded-[2px] border border-black/[0.04]"
                    style={{ backgroundColor: color }}
                  />
                ))}
                <span>More</span>
              </span>
            </div>
          </div>
        </div>
      )}

      <div className="mt-4 grid grid-cols-2 gap-4 border-t border-[#e4e4e7] pt-4 lg:grid-cols-4">
        <div>
          <div className="text-[11px] font-medium text-[#71717a]">Tháng log đều nhất</div>
          <div className="mt-1 text-[16px] font-semibold tabular-nums text-[#111]">
            {summary?.mostActiveMonth ? formatMonthLabel(summary.mostActiveMonth.month) : '—'}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-[#52525b]">
            {summary?.mostActiveMonth
              ? `${Math.round(summary.mostActiveMonth.worklogSeconds / 3600)}h · ${summary.mostActiveMonth.workDaysMet} ngày đủ ${targetHours}h`
              : 'Chưa có dữ liệu'}
          </div>
        </div>

        <div>
          <div className="text-[11px] font-medium text-[#71717a]">Ngày nhiều commit nhất</div>
          <div className="mt-1 text-[16px] font-semibold tabular-nums text-[#111]">
            {summary?.mostActiveCommitDay ? formatDmY(summary.mostActiveCommitDay.date) : '—'}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-[#52525b]">
            {summary?.mostActiveCommitDay ? `${summary.mostActiveCommitDay.commitCount} commits` : 'Chưa có commit'}
          </div>
        </div>

        <div>
          <div className="text-[11px] font-medium text-[#71717a]">Chuỗi đủ {targetHours}h dài nhất</div>
          <div className="mt-1 text-[16px] font-semibold tabular-nums text-[#111]">
            {summary ? `${summary.longestStreakDays} ngày` : '—'}
          </div>
          <div className="mt-0.5 text-[11.5px] text-[#52525b]">Ngày làm việc liên tiếp</div>
        </div>

        <div>
          <div className="text-[11px] font-medium text-[#71717a]">Chuỗi đủ {targetHours}h hiện tại</div>
          <div className="mt-1 flex items-center gap-1.5 text-[16px] font-semibold tabular-nums text-[#111]">
            {summary && summary.currentStreakDays > 0 ? (
              <span className="h-2 w-2 rounded-full bg-[#1d8bf1]" aria-hidden="true" />
            ) : null}
            <span>{summary ? `${summary.currentStreakDays} ngày liên tiếp` : '—'}</span>
          </div>
          <div className="mt-0.5 text-[11.5px] text-[#52525b]">
            {summary && summary.currentStreakDays > 0 ? 'Đang giữ nhịp tốt' : 'Chưa vào chuỗi'}
          </div>
        </div>
      </div>
    </section>
  )
}
