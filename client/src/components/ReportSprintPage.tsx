import { ChartNoAxesColumn, ExternalLink, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { deleteWorklog, errorText, getSprintReport, getWorklogReport } from '../api/client'
import type { SprintReport, SprintTask, WorklogReport, WorklogReportDay, WorklogReportEntry } from '../types'
import { formatHoursMinutes } from '../../../server/src/services/daily-allocate'
import { addIsoDays, sprintCalendarDate } from '../../../server/src/utils/jira-sprint'
import { parseJiraStarted } from '../../../server/src/utils/jira-time'
import { isInProgressStatus } from '../task-priority'
import {
  estimateBarTone,
  jiraStatusTone,
  priorityTone,
  sprintStateTone,
  type BadgeTone,
  type EstimateBarTone,
} from '../semantic'
import { todayIso } from './DailyLogworkPage'
import { ConfirmModal } from './ConfirmModal'
import { DatePicker } from './DatePicker'
import { SlidingTabs } from './SlidingTabs'
import { StatusBadge } from './StatusBadge'

type CalendarMode = 'week' | 'prev-week' | 'sprint'
type TaskFilter = 'open' | 'all' | 'done' | 'over'
type DayTone = 'green' | 'yellow' | 'red' | 'gray' | 'idle'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onFillGap: (date: string) => void
  onOpenTask: (key: string, pane: 'pack' | 'log') => void
  activeKey?: string | null
  onRemainingTasks: (count: number) => void
  onWorklogsChanged: () => void
}

const WEEKDAY = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']
const WINDOW_START = 8 * 60
const WINDOW_END = 18 * 60
const FILTERS: Array<{ id: TaskFilter; label: string }> = [
  { id: 'open', label: 'Chưa xong' },
  { id: 'all', label: 'Tất cả' },
  { id: 'done', label: 'Đã hoàn thành' },
  { id: 'over', label: 'Vượt Estimate' },
]

function shiftIso(iso: string, days: number): string {
  return addIsoDays(iso, days) ?? iso
}

function weekdayIndex(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number)
  return new Date(year, month - 1, day).getDay()
}

function weekContaining(iso: string): { from: string; to: string } {
  const weekday = weekdayIndex(iso)
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday
  const from = shiftIso(iso, mondayOffset)
  return { from, to: shiftIso(from, 6) }
}

function boundedRange(from: string, to: string, focus: string): { from: string; to: string } {
  const start = from <= to ? from : to
  const end = from <= to ? to : from
  let cursor = start
  let count = 1
  while (cursor < end && count < 400) {
    cursor = shiftIso(cursor, 1)
    count += 1
  }
  if (count <= 120) return { from: start, to: end }
  const anchor = focus >= start && focus <= end ? focus : start
  let windowFrom = anchor
  let windowTo = anchor
  let size = 1
  while (size < 120) {
    const growBack = windowFrom > start
    const growForward = windowTo < end
    if (!growBack && !growForward) break
    if (growBack && (size % 2 === 1 || !growForward)) windowFrom = shiftIso(windowFrom, -1)
    else windowTo = shiftIso(windowTo, 1)
    size += 1
  }
  return { from: windowFrom, to: windowTo }
}

function formatStrip(totalSeconds: number): string {
  const total = Math.max(0, Math.round(totalSeconds))
  let hours = Math.floor(total / 3600)
  let minutes = Math.round((total % 3600) / 60)
  if (minutes === 60) {
    hours += 1
    minutes = 0
  }
  if (minutes === 0) return `${hours}h`
  if (hours === 0) return `${minutes}m`
  return `${hours}h ${minutes}m`
}

function formatDm(value: string | null | undefined): string {
  const iso = value ? sprintCalendarDate(value) : null
  if (!iso) return '—'
  const [, month, day] = iso.split('-')
  return `${day}/${month}`
}

function formatLong(iso: string): string {
  const [year, month, day] = iso.split('-')
  return `${day}/${month}/${year}`
}

function formatHm(value: string): string {
  const date = parseJiraStarted(value)
  if (!date) return '—'
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function dayTone(day: WorklogReportDay, today: string): DayTone {
  if (day.isSkipDate || !day.isWorkDay) return 'gray'
  if (day.targetSeconds > 0 && day.totalSeconds >= day.targetSeconds) return 'green'
  if (day.totalSeconds > 0) return 'yellow'
  if (day.date < today) return 'red'
  return 'idle'
}

function daySummaryTone(day: WorklogReportDay, today: string): BadgeTone {
  if (day.isSkipDate || !day.isWorkDay) return 'neutral'
  if (day.totalSeconds > day.targetSeconds) return 'warning'
  if (day.missingSeconds > 0) {
    return day.totalSeconds === 0 && day.date < today ? 'danger' : 'warning'
  }
  return 'success'
}

const ESTIMATE_FILL_CLASS: Record<EstimateBarTone, string> = {
  danger: 'fill-bad',
  warning: 'fill-warn',
  info: 'fill-progress',
  neutral: 'fill-muted',
}

function estimateLabel(seconds: number): string {
  if (seconds <= 0) return '0h'
  return formatHoursMinutes(seconds)
}

function gapText(day: WorklogReportDay): string {
  if (day.isSkipDate || !day.isWorkDay) return 'Ngày nghỉ'
  if (day.totalSeconds > day.targetSeconds) return `Dư ${formatHoursMinutes(day.totalSeconds - day.targetSeconds)}`
  if (day.missingSeconds > 0) return `Thiếu ${formatHoursMinutes(day.missingSeconds)}`
  return 'Đủ mục tiêu'
}

function parentLabel(type: string | null): string {
  return type && /epic/i.test(type) ? 'Epic' : 'Parent'
}

function sprintStateLabel(state: string | null): string {
  const key = (state ?? '').toUpperCase()
  if (key === 'ACTIVE') return 'Đang chạy'
  if (key === 'FUTURE') return 'Sắp tới'
  if (key === 'CLOSED') return 'Đã đóng'
  return state ?? ''
}

type TimelineBlock = {
  entry: WorklogReportEntry
  left: number
  width: number
  lane: number
  overlaps: boolean
}

function timelineBlocks(entries: WorklogReportEntry[]): { blocks: TimelineBlock[]; lanes: number; hidden: number } {
  const span = WINDOW_END - WINDOW_START
  const items = entries.map((entry) => {
    const startDate = parseJiraStarted(entry.started)
    const endDate = parseJiraStarted(entry.ended)
    if (!startDate || !endDate) return null
    const start = startDate.getHours() * 60 + startDate.getMinutes()
    let end = endDate.getHours() * 60 + endDate.getMinutes()
    if (todayIso(startDate) !== todayIso(endDate) || end <= start) {
      end = start + Math.max(1, Math.round((endDate.getTime() - startDate.getTime()) / 60000))
    }
    return { entry, start, end }
  })
  const visible = items.filter((item): item is { entry: WorklogReportEntry; start: number; end: number } => {
    return item != null && item.end > WINDOW_START && item.start < WINDOW_END
  })
  const hidden = entries.length - visible.length
  const laneEnds: number[] = []
  const blocks = visible.map((item) => {
    const overlaps = visible.some((other) => other !== item && item.start < other.end && other.start < item.end)
    let lane = laneEnds.findIndex((end) => end <= item.start)
    if (lane < 0) {
      lane = laneEnds.length
      laneEnds.push(item.end)
    } else {
      laneEnds[lane] = item.end
    }
    const clippedStart = Math.max(item.start, WINDOW_START)
    const clippedEnd = Math.min(item.end, WINDOW_END)
    const left = ((clippedStart - WINDOW_START) / span) * 100
    const width = Math.max(1.5, ((clippedEnd - clippedStart) / span) * 100)
    return { entry: item.entry, left, width, lane, overlaps }
  })
  return { blocks, lanes: Math.max(1, laneEnds.length), hidden }
}

export function ReportSprintPage({ reloadKey, onNotify, onFillGap, onOpenTask, activeKey = null, onRemainingTasks, onWorklogsChanged }: Props) {
  const [selectedDate, setSelectedDate] = useState(todayIso)
  const [mode, setMode] = useState<CalendarMode>('week')
  const [tick, setTick] = useState(0)
  const [report, setReport] = useState<WorklogReport | null>(null)
  const [worklogLoading, setWorklogLoading] = useState(true)
  const [worklogError, setWorklogError] = useState<string | null>(null)
  const [sprint, setSprint] = useState<SprintReport | null>(null)
  const [sprintLoading, setSprintLoading] = useState(true)
  const [sprintError, setSprintError] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<{ entry: WorklogReportEntry; label: string } | null>(null)
  const [filter, setFilter] = useState<TaskFilter>('open')
  const [search, setSearch] = useState('')

  const range = useMemo(() => {
    const today = todayIso()
    if (mode === 'sprint') {
      const start = sprintCalendarDate(sprint?.sprint?.startDate)
      const end = sprintCalendarDate(sprint?.sprint?.endDate)
      if (start && end) return boundedRange(start, end, today)
    }
    if (mode === 'prev-week') {
      const current = weekContaining(today)
      const from = shiftIso(current.from, -7)
      return { from, to: shiftIso(from, 6) }
    }
    return weekContaining(selectedDate)
  }, [mode, selectedDate, sprint?.sprint?.startDate, sprint?.sprint?.endDate])

  useEffect(() => {
    if (!range) return
    if (selectedDate < range.from || selectedDate > range.to) {
      const today = todayIso()
      setSelectedDate(today >= range.from && today <= range.to ? today : range.from)
    }
  }, [range, selectedDate])

  useEffect(() => {
    let cancelled = false
    setSprintLoading(true)
    setSprintError(null)
    void getSprintReport()
      .then((data) => {
        if (cancelled) return
        setSprint(data)
        onRemainingTasks(data.remainingTasks)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setSprintError(errorText(error))
      })
      .finally(() => {
        if (!cancelled) setSprintLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [reloadKey, tick, onRemainingTasks])

  const rangeFrom = range.from
  const rangeTo = range.to
  const loadWorklogs = useCallback(async () => {
    setWorklogLoading(true)
    setWorklogError(null)
    try {
      setReport(await getWorklogReport({ from: rangeFrom, to: rangeTo }))
    } catch (error) {
      setReport(null)
      setWorklogError(errorText(error))
    } finally {
      setWorklogLoading(false)
    }
  }, [rangeFrom, rangeTo])

  useEffect(() => {
    void loadWorklogs()
  }, [loadWorklogs, reloadKey, tick])

  const today = todayIso()
  const selected = report?.days.find((day) => day.date === selectedDate) ?? null
  const timeline = useMemo(() => timelineBlocks(selected?.entries ?? []), [selected])
  const targetLabel = formatHoursMinutes(selected?.targetSeconds ?? report?.targetSeconds ?? 9 * 3600)

  const visibleTasks = useMemo(() => {
    const query = search.trim().toLowerCase()
    const list = (sprint?.tasks ?? []).filter((task) => {
      if (filter === 'open' && task.statusCategory === 'done') return false
      if (filter === 'done' && task.statusCategory !== 'done') return false
      if (filter === 'over' && !task.isOverEstimate) return false
      if (!query) return true
      return task.key.toLowerCase().includes(query) || task.summary.toLowerCase().includes(query)
    })
    if (filter !== 'open') return list
    return [...list].sort((left, right) => {
      const leftRank = isInProgressStatus(left.statusName, left.statusCategory) ? 0 : 1
      const rightRank = isInProgressStatus(right.statusName, right.statusCategory) ? 0 : 1
      return leftRank - rightRank
    })
  }, [sprint, filter, search])

  const shortDays = useMemo(() => {
    return (report?.days ?? []).filter((day) => {
      if (!day.isWorkDay || day.isSkipDate) return false
      if (day.date > today) return false
      return day.missingSeconds > 0
    }).length
  }, [report, today])

  function removeEntry(entry: WorklogReportEntry) {
    if (!entry.worklogId) return
    const label = formatHoursMinutes(entry.timeSpentSeconds)
    setPendingDelete({ entry, label })
  }

  async function confirmRemoveEntry(entry: WorklogReportEntry) {
    if (!entry.worklogId) return
    setDeletingId(entry.worklogId)
    try {
      await deleteWorklog(entry.issueKey, entry.worklogId)
      onNotify('Đã xóa worklog', 'ok')
      setPendingDelete(null)
      onWorklogsChanged()
      setTick((value) => value + 1)
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setDeletingId(null)
    }
  }

  function chooseDate(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return
    setSelectedDate(value)
    if (mode !== 'week') setMode('week')
  }

  const thisWeek = weekContaining(today)
  const sprintHasDates = Boolean(sprintCalendarDate(sprint?.sprint?.startDate) && sprintCalendarDate(sprint?.sprint?.endDate))
  const activeMode: CalendarMode | null = mode === 'sprint' && sprintHasDates ? 'sprint' : mode === 'prev-week' ? 'prev-week' : range?.from === thisWeek.from && range?.to === thisWeek.to ? 'week' : null
  const dayCount = report?.days.length ?? 0
  const wideStrip = dayCount > 14

  return (
    <div className="fill-view">
      <div className="scroll-stable min-h-0 flex-1 overflow-y-auto">
        <div className="frame flex flex-col gap-4 px-4 py-4">
          <section className="panel p-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="section-title flex items-center gap-2">
                  <ChartNoAxesColumn size={18} strokeWidth={1.5} className="text-[#52525B]" />
                  Logwork cá nhân
                </h2>
                <p className="meta mt-1">Đối chiếu giờ đã ghi với mục tiêu ngày và sprint đang mở.</p>
              </div>
              <button type="button" onClick={() => setTick((value) => value + 1)} disabled={worklogLoading || sprintLoading} className="btn">
                {worklogLoading || sprintLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Tải lại
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-[#52525B]">
                <span>Ngày</span>
                <DatePicker value={selectedDate} onChange={chooseDate} variant="pill" ariaLabel="Chọn ngày xem logwork" />
              </div>
              <button type="button" onClick={() => chooseDate(today)} className="btn">
                Hôm nay
              </button>
              <button type="button" onClick={() => chooseDate(shiftIso(today, -1))} className="btn">
                Hôm qua
              </button>
              <SlidingTabs
                variant="pill"
                value={activeMode}
                onChange={(nextMode) => {
                  if (nextMode === 'week') {
                    setMode('week')
                    setSelectedDate(today)
                  } else if (nextMode === 'prev-week') {
                    const current = weekContaining(today)
                    setMode('prev-week')
                    setSelectedDate(shiftIso(current.from, -7))
                  } else {
                    setMode('sprint')
                  }
                }}
                ariaLabel="Khoảng thời gian xem logwork"
                options={[
                  { id: 'week', label: 'Tuần này' },
                  { id: 'prev-week', label: 'Tuần trước' },
                  { id: 'sprint', label: 'Theo Sprint' },
                ]}
              />
            </div>

            {mode === 'sprint' && !sprintLoading && !(sprintCalendarDate(sprint?.sprint?.startDate) && sprintCalendarDate(sprint?.sprint?.endDate)) ? (
              <p className="meta mt-3 text-warn">Sprint chưa có ngày bắt đầu hoặc kết thúc. Đang giữ lịch tuần.</p>
            ) : null}
            {worklogError ? <p className="mt-3 text-[13px] text-bad">{worklogError}</p> : null}

            {dayCount > 0 ? (
              <div className={wideStrip ? 'mt-4 overflow-x-auto pb-1' : 'mt-4'}>
                <div
                  className="day-strip"
                  style={{
                    gridTemplateColumns: `repeat(${dayCount}, minmax(${wideStrip ? '92px' : '0px'}, 1fr))`,
                    minWidth: wideStrip ? dayCount * 98 : undefined,
                  }}
                >
                  {(report?.days ?? []).map((day) => {
                    const tone = dayTone(day, today)
                    const active = day.date === selectedDate
                    const isToday = day.date === today
                    return (
                      <button
                        key={day.date}
                        type="button"
                        onClick={() => setSelectedDate(day.date)}
                        data-tone={tone}
                        data-today={isToday ? 'true' : 'false'}
                        data-active={active ? 'true' : 'false'}
                        className="day-cell"
                        title={`${WEEKDAY[weekdayIndex(day.date)]} ${formatLong(day.date)} · ${formatStrip(day.totalSeconds)} · ${gapText(day)}`}
                      >
                        <div className="meta flex items-center gap-1.5">
                          <span>{WEEKDAY[weekdayIndex(day.date)]} {formatDm(day.date)}</span>
                          {isToday ? <span className="h-1 w-1 shrink-0 rounded-full bg-[#18181b]" title="Hôm nay" /> : null}
                        </div>
                        <div className="day-hours">{formatStrip(day.totalSeconds)}</div>
                      </button>
                    )
                  })}
                </div>
                {dayCount > 1 ? (
                  <p className="meta mt-2">{activeMode === 'week' ? `${shortDays} ngày thiếu giờ trong tuần này` : `${shortDays} ngày thiếu giờ`}</p>
                ) : null}
              </div>
            ) : worklogLoading ? (
              <p className="meta mt-4">Đang đọc logwork...</p>
            ) : null}

            {selected ? (
              <div className="mt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="section-title flex flex-wrap items-center gap-2">
                      <span>{WEEKDAY[weekdayIndex(selected.date)]} {formatLong(selected.date)}</span>
                      <StatusBadge tone={daySummaryTone(selected, today)}>{gapText(selected)}</StatusBadge>
                    </div>
                    <div className="meta mt-1">
                      Đã log {formatStrip(selected.totalSeconds)} · Mục tiêu {selected.isWorkDay && !selected.isSkipDate ? targetLabel : 'ngày nghỉ'}
                    </div>
                  </div>
                  {selected.missingSeconds > 0 ? (
                    <button type="button" onClick={() => onFillGap(selected.date)} className="btn btn-warn">
                      Bù phần thiếu ngày này
                    </button>
                  ) : null}
                </div>
                <Timeline entries={selected.entries} timeline={timeline} />
                <WorklogTable entries={selected.entries} deletingId={deletingId} onDelete={(entry) => void removeEntry(entry)} />
              </div>
            ) : null}
          </section>

          <section className="panel p-4">
            <SprintSection
              sprint={sprint}
              loading={sprintLoading}
              error={sprintError}
              filter={filter}
              search={search}
              tasks={visibleTasks}
              activeKey={activeKey}
              onFilter={setFilter}
              onSearch={setSearch}
              onOpenTask={onOpenTask}
            />
          </section>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(pendingDelete)}
        title="Xóa worklog"
        message={pendingDelete ? `Xóa worklog ${pendingDelete.label} của bạn?` : ''}
        confirmLabel="Xóa"
        busy={Boolean(deletingId)}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) void confirmRemoveEntry(pendingDelete.entry)
        }}
      />
    </div>
  )
}

function Timeline({ entries, timeline }: { entries: WorklogReportEntry[]; timeline: ReturnType<typeof timelineBlocks> }) {
  return (
    <div className="mt-4">
      <div className="label mb-1">08:00–18:00</div>
      <div className="ruler" aria-hidden="true">
        {Array.from({ length: 10 }, (_, index) => (
          <span key={index} className="tick">
            {String(8 + index).padStart(2, '0')}
            {index === 9 ? <span className="tick-end">18</span> : null}
          </span>
        ))}
      </div>
      <div className="track" style={{ height: Math.max(44, timeline.lanes * 24 + 8) }}>
        {Array.from({ length: 10 }, (_, index) => (
          <span key={index} className="col" />
        ))}
        {timeline.blocks.map((block) => (
          <span
            key={block.entry.worklogId}
            title={`${block.entry.issueKey} ${formatHm(block.entry.started)}–${formatHm(block.entry.ended)} ${block.entry.summary}`}
            className={block.overlaps ? 'tl-block tl-block-overlap' : 'tl-block'}
            style={{ left: `${block.left}%`, width: `${block.width}%`, top: 4 + block.lane * 24, height: 18 }}
          >
            {block.entry.issueKey}
          </span>
        ))}
        {entries.length === 0 ? <span className="pointer-events-none absolute inset-0 flex items-center justify-center meta">Không có worklog trong ngày này.</span> : null}
      </div>
      {timeline.hidden > 0 ? <p className="meta mt-1">{timeline.hidden} worklog nằm ngoài khung 08:00–18:00, vẫn có trong bảng.</p> : null}
    </div>
  )
}

function WorklogTable({
  entries,
  deletingId,
  onDelete,
}: {
  entries: WorklogReportEntry[]
  deletingId: string | null
  onDelete: (entry: WorklogReportEntry) => void
}) {
  if (entries.length === 0) return null
  return (
    <div className="table-wrap mt-4">
      <table className="data min-w-[720px]">
        <thead>
          <tr>
            <th>Issue</th>
            <th>Tóm tắt</th>
            <th>Giờ</th>
            <th className="num">Thời lượng</th>
            <th>Nội dung</th>
            <th className="num"> </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.worklogId}>
              <td>
                {entry.jiraUrl ? (
                  <a href={entry.jiraUrl} target="_blank" rel="noreferrer" className="key link" title={entry.issueKey}>
                    {entry.issueKey}
                  </a>
                ) : (
                  <span className="key" title={entry.issueKey}>{entry.issueKey}</span>
                )}
              </td>
              <td className="clip" title={entry.summary}>{entry.summary}</td>
              <td className="nums">
                {formatHm(entry.started)}–{formatHm(entry.ended)}
              </td>
              <td className="num">{formatHoursMinutes(entry.timeSpentSeconds)}</td>
              <td className="clip text-[var(--muted)]" title={entry.comment}>
                {entry.comment || '—'}
              </td>
              <td className="num">
                <button
                  type="button"
                  title="Xóa worklog của bạn"
                  disabled={deletingId === entry.worklogId}
                  onClick={() => onDelete(entry)}
                  className="icon-btn icon-btn-sm icon-btn-bad"
                >
                  {deletingId === entry.worklogId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function SprintSection({
  sprint,
  loading,
  error,
  filter,
  search,
  tasks,
  activeKey,
  onFilter,
  onSearch,
  onOpenTask,
}: {
  sprint: SprintReport | null
  loading: boolean
  error: string | null
  filter: TaskFilter
  search: string
  tasks: SprintTask[]
  activeKey: string | null
  onFilter: (filter: TaskFilter) => void
  onSearch: (value: string) => void
  onOpenTask: (key: string, pane: 'pack' | 'log') => void
}) {
  const info = sprint?.sprint
  return (
    <div>
      <h2 className="section-title flex items-center gap-2">
        <ChartNoAxesColumn size={18} strokeWidth={1.5} className="text-[#52525B]" />
        Việc trong Sprint
      </h2>
      {loading && !sprint ? <p className="meta mt-2">Đang đọc sprint...</p> : null}
      {error ? <p className="mt-2 text-[13px] text-bad">{error}</p> : null}
      {sprint ? (
        <>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-[13px] font-semibold leading-5">
            <span>Còn {sprint.remainingTasks} việc · {estimateLabel(sprint.totalRemainingSeconds)} estimate · {sprint.remainingWorkDays} ngày làm</span>
            {sprint.isOverloaded ? (
              <StatusBadge tone="warning">Vượt khả năng</StatusBadge>
            ) : null}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <div className="text-[15px] font-semibold">{info?.name || 'Chưa xác định sprint active'}</div>
            {info?.state ? <StatusBadge tone={sprintStateTone(info.state)}>{sprintStateLabel(info.state)}</StatusBadge> : null}
          </div>
          <div className="meta mt-1 flex flex-wrap gap-x-4 gap-y-1">
            <span>
              {formatDm(info?.startDate)} → {formatDm(info?.endDate)}
            </span>
            <span>Còn {sprint.remainingWorkDays} ngày làm</span>
            <span>
              Tiến độ {sprint.doneTasks}/{sprint.totalTasks} việc
            </span>
            <span>
              Đã log {formatHoursMinutes(sprint.totalLoggedSeconds)} · Còn lại {formatHoursMinutes(sprint.totalRemainingSeconds)}
            </span>
          </div>
          {info?.goal ? <p className="meta mt-1 line-clamp-2" title={info.goal}>{info.goal}</p> : null}
          {sprint.isOverloaded ? (
            <div className="callout mt-3 items-start">
              <span>
                Quá tải: còn lại {formatHoursMinutes(sprint.totalRemainingSeconds)} nhưng sức chứa còn {formatHoursMinutes(sprint.availableCapacitySeconds)} ({sprint.remainingWorkDays} ngày làm × {sprint.dailyTargetHours}h).
              </span>
            </div>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <SlidingTabs
              variant="pill"
              value={filter}
              onChange={onFilter}
              options={FILTERS}
              ariaLabel="Lọc danh sách công việc trong sprint"
            />
            <input
              value={search}
              onChange={(event) => onSearch(event.target.value)}
              placeholder="Tìm theo mã hoặc tiêu đề"
              className="field min-w-[12rem] flex-1"
            />
          </div>

          {tasks.length === 0 ? (
            <p className="meta mt-3">{sprint.totalTasks === 0 ? 'Không có việc được gán cho bạn trong sprint đang mở.' : 'Không có việc khớp bộ lọc.'}</p>
          ) : (
            <div className="table-wrap mt-3">
              <table className="data min-w-[860px]">
                <thead>
                  <tr>
                    <th>Issue</th>
                    <th>Tóm tắt</th>
                    <th>Loại / ưu tiên</th>
                    <th>Trạng thái</th>
                    <th className="num">Logged / Original</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((task) => {
                    const ratio =
                      task.originalEstimateSeconds > 0
                        ? Math.min(100, (task.timeSpentSeconds / task.originalEstimateSeconds) * 100)
                        : task.timeSpentSeconds > 0
                          ? 100
                          : 0
                    const estTone = estimateBarTone(task.timeSpentSeconds, task.originalEstimateSeconds, task.isOverEstimate)
                    const overageSeconds =
                      task.originalEstimateSeconds > 0 ? Math.max(0, task.timeSpentSeconds - task.originalEstimateSeconds) : 0
                    return (
                      <tr key={task.key} data-active={task.key === activeKey ? 'true' : 'false'}>
                        <td>
                          <a href={task.jiraUrl} target="_blank" rel="noreferrer" className="key link" title={task.key}>
                            {task.key}
                          </a>
                          {task.parentKey ? (
                            <div className="mt-1 max-w-[16rem]">
                              <StatusBadge
                                tier="neutral"
                                tone="neutral"
                                dot={false}
                                title={`${parentLabel(task.parentType)} ${task.parentKey}`}
                              >
                                {parentLabel(task.parentType)} {task.parentKey}
                              </StatusBadge>
                              {task.parentSummary ? <div className="meta mt-0.5 truncate" title={task.parentSummary}>{task.parentSummary}</div> : null}
                            </div>
                          ) : null}
                        </td>
                        <td className="clip" title={task.summary}>{task.summary}</td>
                        <td className="nums text-[var(--muted)]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{task.issueType || '—'}</span>
                            {task.priority ? (
                              <StatusBadge tier="neutral" tone={priorityTone(task.priority)}>
                                {task.priority}
                              </StatusBadge>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <StatusBadge
                            tone={jiraStatusTone(task.statusName, task.statusCategory)}
                            surface="white"
                            title={task.statusName || task.statusCategory}
                          >
                            {task.statusName || task.statusCategory}
                          </StatusBadge>
                        </td>
                        <td className="num">
                          <div className="meter ml-auto w-28">
                            <span className={ESTIMATE_FILL_CLASS[estTone]} style={{ width: `${ratio}%` }} />
                          </div>
                          <div className="mt-1 flex items-center justify-end gap-1.5 text-[var(--muted)] nums">
                            {estTone === 'danger' ? (
                              <>
                                <span>
                                  {formatHoursMinutes(task.timeSpentSeconds)} / {task.originalEstimateSeconds > 0 ? formatHoursMinutes(task.originalEstimateSeconds) : '—'}
                                </span>
                                {overageSeconds > 0 ? (
                                  <span className="font-medium text-bad nums">· +{formatHoursMinutes(overageSeconds)}</span>
                                ) : (
                                  <span className="font-medium text-bad">· vượt</span>
                                )}
                              </>
                            ) : (
                              <span>
                                {formatHoursMinutes(task.timeSpentSeconds)} / {task.originalEstimateSeconds > 0 ? formatHoursMinutes(task.originalEstimateSeconds) : '—'}
                                <span className="text-[var(--faint)]"> · còn {formatHoursMinutes(task.remainingEstimateSeconds)}</span>
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-wrap gap-1">
                            <button type="button" onClick={() => onOpenTask(task.key, 'pack')} className="btn btn-xs">
                              Mở Workspace
                            </button>
                            <button type="button" onClick={() => onOpenTask(task.key, 'log')} className="btn btn-xs">
                              Logwork
                            </button>
                            <a href={task.jiraUrl} target="_blank" rel="noreferrer" className="btn btn-xs" title="Mở Jira">
                              <ExternalLink className="h-3 w-3" />
                              Jira
                            </a>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
    </div>
  )
}
