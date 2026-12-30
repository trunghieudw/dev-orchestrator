import { AudioLines, ChevronDown, ChevronRight, Filter, ListTree, Loader2, RefreshCw, Search, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { isInProgressStatus } from '../task-priority'
import { issueTypeMeta, jiraStatusTone, matchesIssueTypeFilter, type InboxTypeFilter } from '../semantic'
import type { AuditRange, CheckState, TaskAuditSummary, TaskSummary, TimerView } from '../types'
import { groupInboxTasks } from '../utils/inbox-grouping'
import { SelectDropdown } from './SelectDropdown'
import { SlidingTabs } from './SlidingTabs'
import { StatusBadge } from './StatusBadge'

export type InboxMode = 'active' | 'done'

type Props = {
  mode: InboxMode
  onModeChange: (mode: InboxMode) => void
  issues: TaskSummary[]
  loading: boolean
  error: string | null
  doneRange: AuditRange
  onDoneRangeChange: (range: AuditRange) => void
  doneItems: TaskAuditSummary[]
  doneLoading: boolean
  doneError: string | null
  selectedKey: string | null
  timersByKey: Record<string, TimerView>
  onSelect: (key: string) => void
  onSelectDone: (key: string) => void
  onOpenKey: (key: string) => void
  onRefresh?: () => void
}

const DONE_RANGES: Array<{ id: AuditRange; label: string }> = [
  { id: '7d', label: '7 ngày' },
  { id: 'sprint', label: 'Sprint này' },
  { id: '30d', label: 'Tháng này' },
]

const TYPE_FILTER_STORAGE_KEY = 'orchestrator-inbox-type-filter'
const GROUP_BY_PARENT_STORAGE_KEY = 'orchestrator-inbox-group-by-parent'

function loadSavedGroupByParent(): boolean {
  try {
    return localStorage.getItem(GROUP_BY_PARENT_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

const TYPE_FILTER_OPTIONS: Array<{ value: InboxTypeFilter; label: string }> = [
  { value: 'all', label: 'Tất cả loại' },
  { value: 'workable', label: 'Ẩn US / Epic (Việc làm & log)' },
  { value: 'subtask', label: 'Chỉ Sub-task' },
  { value: 'task_bug', label: 'Chỉ Task & Bug' },
  { value: 'parent', label: 'Chỉ US / Epic' },
]

function loadSavedTypeFilter(): InboxTypeFilter {
  try {
    const raw = localStorage.getItem(TYPE_FILTER_STORAGE_KEY)
    if (raw === 'workable' || raw === 'subtask' || raw === 'task_bug' || raw === 'parent') return raw
  } catch {
    // Ignore storage error
  }
  return 'all'
}

const DOT_COLOR: Record<CheckState, string> = {
  pass: '#22C55E',
  warn: '#F59E0B',
  fail: '#EF4444',
  na: '#D4D4D8',
}

function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const secs = whole % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  if (hours > 0) return `${hours}:${mm}:${ss}`
  return `${mm}:${ss}`
}

function liveSeconds(timer: TimerView | undefined, now: number): number | null {
  if (!timer?.runningSince) return null
  return Math.max(0, timer.elapsedSeconds + (now - timer.runningSince) / 1000)
}

const KEY_RE = /^[A-Za-z][A-Za-z0-9]+-\d+$/
const DAY_MS = 24 * 60 * 60 * 1000

function updatedMs(value: string | null): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function startOfLocalDay(ms: number): number {
  const date = new Date(ms)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function isUpdatedToday(updated: string | null, now: number): boolean {
  const ms = updatedMs(updated)
  if (ms == null) return false
  return startOfLocalDay(ms) === startOfLocalDay(now)
}

function isUpdatedWithin24h(updated: string | null, now: number): boolean {
  const ms = updatedMs(updated)
  if (ms == null) return false
  const delta = now - ms
  return delta >= 0 && delta <= DAY_MS
}

function actionRank(issue: TaskSummary, timersByKey: Record<string, TimerView>, now: number): number {
  if (timersByKey[issue.key]?.running) return 0
  if (isInProgressStatus(issue.status, issue.statusCategory)) return 1
  if (isUpdatedToday(issue.updated, now)) return 2
  return 3
}

export function TaskInbox({
  mode,
  onModeChange,
  issues,
  loading,
  error,
  doneRange,
  onDoneRangeChange,
  doneItems,
  doneLoading,
  doneError,
  selectedKey,
  timersByKey,
  onSelect,
  onSelectDone,
  onOpenKey,
  onRefresh,
}: Props) {
  const [query, setQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<InboxTypeFilter>(loadSavedTypeFilter)
  const [groupByParent, setGroupByParent] = useState<boolean>(loadSavedGroupByParent)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [now, setNow] = useState(() => Date.now())
  const anyRunning = useMemo(() => Object.values(timersByKey).some((timer) => timer.running), [timersByKey])

  function updateGroupByParent(next: boolean) {
    setGroupByParent(next)
    try {
      localStorage.setItem(GROUP_BY_PARENT_STORAGE_KEY, next ? '1' : '0')
    } catch {
      // Ignore storage error
    }
  }

  function toggleGroupCollapsed(groupKey: string) {
    setCollapsedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }))
  }

  function updateTypeFilter(next: InboxTypeFilter) {
    setTypeFilter(next)
    try {
      localStorage.setItem(TYPE_FILTER_STORAGE_KEY, next)
    } catch {
      // Ignore storage error
    }
  }

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), anyRunning ? 1000 : 60000)
    return () => window.clearInterval(id)
  }, [anyRunning])

  const filteredActive = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = issues.filter((issue) => {
      if (!matchesIssueTypeFilter(issue.issueType, issue.subtask, typeFilter)) return false
      if (!q) return true
      return issue.key.toLowerCase().includes(q) || issue.summary.toLowerCase().includes(q)
    })
    list.sort((left, right) => {
      const rank = actionRank(left, timersByKey, now) - actionRank(right, timersByKey, now)
      if (rank !== 0) return rank
      return (updatedMs(right.updated) ?? 0) - (updatedMs(left.updated) ?? 0)
    })
    return list
  }, [issues, query, typeFilter, timersByKey, now])

  const filteredDone = useMemo(() => {
    const q = query.trim().toLowerCase()
    return doneItems.filter((item) => {
      if (!matchesIssueTypeFilter(item.issueType, false, typeFilter)) return false
      if (!q) return true
      return item.key.toLowerCase().includes(q) || item.summary.toLowerCase().includes(q)
    })
  }, [doneItems, query, typeFilter])

  const hiddenParentCount = useMemo(() => {
    if (typeFilter === 'all') return 0
    if (mode === 'active') {
      return issues.filter((i) => issueTypeMeta(i.issueType, i.subtask).isParentContainer).length
    }
    return doneItems.filter((i) => issueTypeMeta(i.issueType, false).isParentContainer).length
  }, [doneItems, issues, mode, typeFilter])

  const inProgressCount = useMemo(
    () => filteredActive.filter((issue) => isInProgressStatus(issue.status, issue.statusCategory)).length,
    [filteredActive],
  )
  const updatedTodayCount = useMemo(
    () => filteredActive.filter((issue) => isUpdatedToday(issue.updated, now)).length,
    [filteredActive, now],
  )
  const groupedActive = useMemo(
    () => (groupByParent ? groupInboxTasks(filteredActive, issues) : []),
    [filteredActive, groupByParent, issues],
  )

  function renderActiveIssueRow(issue: TaskSummary, indented = false) {
    const active = issue.key === selectedKey
    const elapsed = liveSeconds(timersByKey[issue.key], now)
    const fresh = isUpdatedWithin24h(issue.updated, now)
    const typeMeta = issueTypeMeta(issue.issueType, issue.subtask)
    const parentTitle = issue.parentKey
      ? `Parent ${issue.parentKey}${issue.parentSummary ? ` · ${issue.parentSummary}` : ''}`
      : undefined
    return (
      <li key={issue.key} className={indented ? 'border-l-2 border-[var(--line-strong)] pl-2' : undefined}>
        <button
          type="button"
          onClick={() => onSelect(issue.key)}
          data-active={active ? 'true' : 'false'}
          className="inbox-item"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="key shrink-0" title={issue.key}>
              {issue.key}
            </span>
            <StatusBadge
              tier={typeMeta.tier}
              tone={typeMeta.tone}
              surface="white"
              className="shrink-0"
              title={typeMeta.hint}
            >
              {typeMeta.shortLabel}
            </StatusBadge>
            <StatusBadge
              tone={jiraStatusTone(issue.status, issue.statusCategory)}
              surface="white"
              className="min-w-0 max-w-[7rem]"
              title={issue.status || undefined}
            >
              {issue.status || '—'}
            </StatusBadge>
            {fresh ? <span className="mark">Mới</span> : null}
            <span className="meta nums ml-auto shrink-0">{issue.estimate || '—'}</span>
          </div>
          <div className="mt-1 line-clamp-2 text-[13px] leading-5" title={issue.summary}>
            {issue.summary}
          </div>
          {elapsed != null ? (
            <div
              className="mt-1 inline-flex items-center gap-1.5 text-[13px] tabular-nums text-[#52525B]"
              title="Timer đang chạy"
            >
              <AudioLines size={16} strokeWidth={1.5} className="text-[var(--badge-success-dot)]" />
              {formatClock(elapsed)}
            </div>
          ) : null}
          {!indented && issue.parentKey ? (
            <div className="meta mt-1 truncate" title={parentTitle}>
              Parent {issue.parentKey}
              {issue.parentSummary ? ` · ${issue.parentSummary}` : ''}
            </div>
          ) : null}
        </button>
      </li>
    )
  }

  return (
    <aside className="inbox">
      <div className="shrink-0 space-y-2.5 border-b border-[var(--line)] px-4 py-3">
        {/* Segmented Pill Control: Đang làm / Đã làm + Refresh */}
        <div className="flex items-center gap-1.5">
          <SlidingTabs
            variant="pill"
            fullWidth
            value={mode}
            onChange={onModeChange}
            ariaLabel="Chế độ danh sách task"
            options={[
              { id: 'active', label: 'Đang làm' },
              { id: 'done', label: 'Đã làm' },
            ]}
          />
          {onRefresh ? (
            <button
              type="button"
              onClick={onRefresh}
              disabled={mode === 'active' ? loading : doneLoading}
              className="icon-btn icon-btn-sm shrink-0"
              title="Làm mới danh sách task từ Jira"
              aria-label="Làm mới danh sách task"
            >
              <RefreshCw
                size={14}
                strokeWidth={1.5}
                className={(mode === 'active' ? loading : doneLoading) ? 'animate-spin' : ''}
              />
            </button>
          ) : null}
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            const raw = query.trim()
            if (KEY_RE.test(raw)) onOpenKey(raw.toUpperCase())
          }}
        >
          <div className="flex h-8 items-center gap-2 rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-2">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--faint)]" />
            <input
              id="open-task"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={mode === 'done' ? 'Lọc ACME-1042 hoặc tiêu đề...' : 'ACME-1042 rồi Enter'}
              className="w-full bg-transparent text-[13px] outline-none"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="text-[var(--faint)] hover:text-[#111111]"
                title="Xóa từ khóa lọc"
                aria-label="Xóa từ khóa lọc"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </form>

        <div className="flex items-center gap-1.5">
          <Filter size={13} strokeWidth={1.5} className="shrink-0 text-[var(--faint)]" />
          <div className="min-w-0 flex-1">
            <SelectDropdown
              variant="compact"
              value={typeFilter}
              ariaLabel="Lọc theo loại issue"
              options={TYPE_FILTER_OPTIONS}
              onChange={(val) => updateTypeFilter(val as InboxTypeFilter)}
            />
          </div>
          <button
            type="button"
            onClick={() => updateTypeFilter(typeFilter === 'workable' ? 'all' : 'workable')}
            title="Bật/tắt ẩn User Story & Epic để tránh làm hoặc logwork nhầm"
            className={`btn btn-xs shrink-0 ${typeFilter === 'workable' ? 'btn-primary' : 'btn-soft'}`}
          >
            {typeFilter === 'workable' ? '✓ Đang ẩn US' : 'Ẩn US'}
          </button>
          {mode === 'active' ? (
            <button
              type="button"
              onClick={() => updateGroupByParent(!groupByParent)}
              title="Gom nhóm task theo US / Issue cha để không quên ngữ cảnh"
              className={`btn btn-xs shrink-0 ${groupByParent ? 'btn-primary' : 'btn-soft'}`}
            >
              <ListTree size={12} strokeWidth={1.6} />
              <span>{groupByParent ? 'Theo US' : 'Nhóm US'}</span>
            </button>
          ) : null}
        </div>

        {mode === 'done' ? (
          <SlidingTabs
            variant="pill"
            fullWidth
            value={doneRange}
            onChange={onDoneRangeChange}
            ariaLabel="Khoảng thời gian task đã hoàn thành"
            options={DONE_RANGES}
          />
        ) : null}
      </div>

      {mode === 'active' ? (
        <>
          {!loading && !error ? (
            <p className="meta shrink-0 border-b border-[var(--line)] px-4 py-2">
              {filteredActive.length} task · {inProgressCount} đang làm · {updatedTodayCount} mới hôm nay
              {typeFilter !== 'all' && hiddenParentCount > 0 && typeFilter !== 'parent'
                ? ` · ẩn ${hiddenParentCount} US/Epic`
                : ''}
            </p>
          ) : null}
          <div className="scroll-stable min-h-0 flex-1 overflow-y-auto">
            {loading ? (
              <div className="meta flex items-center gap-2 px-4 py-3">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang tải inbox
              </div>
            ) : null}
            {error ? <div className="px-4 py-3 text-xs text-bad">{error}</div> : null}
            {!loading && filteredActive.length === 0 ? <div className="meta px-4 py-3">Không có task.</div> : null}
            {groupByParent ? (
              <div className="divide-y divide-[var(--line)]">
                {groupedActive.map((group) => {
                  const collapsed = Boolean(collapsedGroups[group.groupKey])
                  const parentMeta = group.parentIssue
                    ? issueTypeMeta(group.parentIssue.issueType, group.parentIssue.subtask)
                    : null
                  const parentActive = Boolean(group.parentIssue && group.parentIssue.key === selectedKey)
                  return (
                    <section key={group.groupKey}>
                      <div className="flex items-center gap-1.5 bg-[var(--surface-subtle)] px-3 py-2">
                        <button
                          type="button"
                          onClick={() => toggleGroupCollapsed(group.groupKey)}
                          className="icon-btn icon-btn-sm shrink-0"
                          aria-label={collapsed ? 'Mở rộng nhóm' : 'Thu gọn nhóm'}
                          title={collapsed ? 'Mở rộng nhóm' : 'Thu gọn nhóm'}
                        >
                          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                        </button>
                        {group.isStandalone ? (
                          <button
                            type="button"
                            onClick={() => toggleGroupCollapsed(group.groupKey)}
                            className="min-w-0 flex-1 text-left text-[12px] font-medium text-[var(--muted)]"
                          >
                            Độc lập (Không có US/Cha)
                          </button>
                        ) : (
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              {group.parentIssue ? (
                                <button
                                  type="button"
                                  onClick={() => onSelect(group.parentIssue!.key)}
                                  className={`key shrink-0 hover:underline ${parentActive ? 'text-[var(--ink)] font-semibold' : ''}`}
                                  title={`Mở ${group.parentIssue.key}${group.parentIssue.summary ? ` — ${group.parentIssue.summary}` : ''}`}
                                >
                                  {group.groupKey}
                                </button>
                              ) : (
                                <span className="key shrink-0">{group.groupKey}</span>
                              )}
                              {parentMeta ? (
                                <StatusBadge
                                  tier={parentMeta.tier}
                                  tone={parentMeta.tone}
                                  surface="white"
                                  className="shrink-0"
                                >
                                  {parentMeta.shortLabel}
                                </StatusBadge>
                              ) : null}
                              {group.parentIssue ? (
                                <span
                                  className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
                                  title="Issue cha này cũng đang được assign trong Workspace của bạn"
                                >
                                  Ở Inbox
                                </span>
                              ) : null}
                            </div>
                            {group.parentSummary ? (
                              <div
                                className="mt-0.5 truncate text-[12px] text-[var(--muted)]"
                                title={group.parentSummary}
                              >
                                {group.parentSummary}
                              </div>
                            ) : null}
                          </div>
                        )}
                        <span className="meta nums shrink-0 rounded-full border border-[var(--line)] bg-[var(--surface)] px-1.5 py-0.5 text-[11px]">
                          {group.items.length}
                        </span>
                      </div>
                      {!collapsed ? (
                        <ul>{group.items.map((issue) => renderActiveIssueRow(issue, !group.isStandalone))}</ul>
                      ) : null}
                    </section>
                  )
                })}
              </div>
            ) : (
              <ul>{filteredActive.map((issue) => renderActiveIssueRow(issue, false))}</ul>
            )}
          </div>
        </>
      ) : (
        <>
          {!doneLoading && !doneError ? (
            <p className="meta shrink-0 border-b border-[var(--line)] px-4 py-2">
              {filteredDone.length} task đã làm / chờ kiểm · 4 chấm: Staging · Log · QA · API
            </p>
          ) : null}
          <div className="scroll-stable min-h-0 flex-1 overflow-y-auto">
            {doneLoading ? (
              <div className="meta flex items-center gap-2 px-4 py-3">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang soát task đã làm...
              </div>
            ) : null}
            {doneError ? <div className="px-4 py-3 text-xs text-bad">{doneError}</div> : null}
            {!doneLoading && !doneError && filteredDone.length === 0 ? (
              <div className="meta px-4 py-3">Không có task đã hoàn thành hoặc chờ kiểm trong khoảng thời gian này.</div>
            ) : null}
            <ul>
              {filteredDone.map((item) => {
                const active = item.key === selectedKey
                const typeMeta = item.issueType ? issueTypeMeta(item.issueType, false) : null
                const dots: Array<{ label: string; check: TaskAuditSummary['checks'][keyof TaskAuditSummary['checks']] }> = [
                  { label: 'Staging', check: item.checks.staging },
                  { label: 'Logwork', check: item.checks.logwork },
                  { label: 'QA', check: item.checks.qa },
                  { label: 'API', check: item.checks.apiTest },
                ]
                return (
                  <li key={item.key}>
                    <button
                      type="button"
                      onClick={() => onSelectDone(item.key)}
                      data-active={active ? 'true' : 'false'}
                      className="inbox-item"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="key shrink-0" title={item.key}>
                          {item.key}
                        </span>
                        {typeMeta ? (
                          <StatusBadge
                            tier={typeMeta.tier}
                            tone={typeMeta.tone}
                            surface="white"
                            className="shrink-0"
                            title={typeMeta.hint}
                          >
                            {typeMeta.shortLabel}
                          </StatusBadge>
                        ) : null}
                        <StatusBadge
                          tone={jiraStatusTone(item.statusName, item.statusCategory)}
                          surface="white"
                          className="min-w-0 max-w-[6.5rem]"
                          title={item.statusName || undefined}
                        >
                          {item.statusName || '—'}
                        </StatusBadge>
                        <div className="ml-auto flex shrink-0 items-center gap-1.5" aria-label="4 điểm chốt soát nhanh">
                          {dots.map((dot) => (
                            <span
                              key={dot.label}
                              className="inline-block h-[7px] w-[7px] rounded-full"
                              style={{ backgroundColor: DOT_COLOR[dot.check.state] }}
                              title={`${dot.label}: ${dot.check.label} — ${dot.check.detail}`}
                            />
                          ))}
                        </div>
                      </div>
                      <div className="mt-1 line-clamp-2 text-[13px] leading-5" title={item.summary}>
                        {item.summary}
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        </>
      )}
    </aside>
  )
}
