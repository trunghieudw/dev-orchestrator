import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Clock, Flame, FolderKanban, RefreshCw, Settings, TrendingUp } from 'lucide-react'
import { errorText, getLeaderLogworkCompliance } from '../api/client'
import type { LeaderLogworkComplianceResponse, LeaderTodayLogworkProgress } from '../types'
import {
  complianceCellMeta,
  computeWorkWeekPreset,
  formatComplianceHours,
  formatLeaderDuration,
} from '../utils/leader-board'
import { DatePicker } from './DatePicker'
import { SlidingTabs } from './SlidingTabs'
import { StatusBadge } from './StatusBadge'

type Props = {
  projectKey?: string
  reloadKey: number
  onOpenTask: (key: string) => void
  onOpenSettings: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onComplianceLoaded?: (progress: LeaderTodayLogworkProgress) => void
}

type RangePreset = 'this_week' | 'last_week' | 'custom'

export function TeamLogworkComplianceView({
  projectKey,
  reloadKey,
  onOpenTask,
  onOpenSettings,
  onNotify,
  onComplianceLoaded,
}: Props) {
  const initialWeek = computeWorkWeekPreset('this_week')
  const [preset, setPreset] = useState<RangePreset>('this_week')
  const [fromDate, setFromDate] = useState(initialWeek.from)
  const [toDate, setToDate] = useState(initialWeek.to)

  const [data, setData] = useState<LeaderLogworkComplianceResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onNotifyRef = useRef(onNotify)
  onNotifyRef.current = onNotify
  const onComplianceLoadedRef = useRef(onComplianceLoaded)
  onComplianceLoadedRef.current = onComplianceLoaded

  const fetchMatrix = useCallback(
    async (opts: { from: string; to: string; forceRefresh?: boolean }) => {
      if (opts.forceRefresh) setRefreshing(true)
      setError(null)
      try {
        const res = await getLeaderLogworkCompliance({
          projectKey: projectKey || undefined,
          from: opts.from,
          to: opts.to,
          refresh: opts.forceRefresh,
        })
        setData(res)
        if (res.days.some((d) => d.isToday)) {
          onComplianceLoadedRef.current?.({
            loggedMembers: res.summary.todayLoggedMembersCount,
            completeMembers: res.summary.todayCompleteMembersCount,
            totalMembers: res.summary.totalMembersCount,
            targetHours: res.members[0]?.dailyTargetHours ?? 9,
            available: true,
          })
        }
      } catch (err) {
        const msg = errorText(err)
        setError(msg)
        onNotifyRef.current(msg, 'err')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [projectKey],
  )

  useEffect(() => {
    void fetchMatrix({ from: fromDate, to: toDate, forceRefresh: false })
  }, [fromDate, toDate, reloadKey, fetchMatrix])

  function applyPreset(next: 'this_week' | 'last_week') {
    const range = computeWorkWeekPreset(next)
    setPreset(next)
    setFromDate(range.from)
    setToDate(range.to)
  }

  function handleCustomFrom(nextFrom: string) {
    if (!nextFrom) return
    setPreset('custom')
    setFromDate(nextFrom)
    if (nextFrom > toDate) setToDate(nextFrom)
  }

  function handleCustomTo(nextTo: string) {
    if (!nextTo) return
    setPreset('custom')
    setToDate(nextTo)
    if (nextTo < fromDate) setFromDate(nextTo)
  }

  return (
    <div className="space-y-4">
      {/* Thanh điều khiển khoảng ngày */}
      <section className="rounded-[14px] bg-[#F5F5F5] p-3.5 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <SlidingTabs
              variant="pill"
              value={preset === 'custom' ? null : preset}
              onChange={(next) => applyPreset(next)}
              ariaLabel="Chọn nhanh tuần Logwork"
              className="shrink-0"
              options={[
                { id: 'this_week', label: 'Tuần này' },
                { id: 'last_week', label: 'Tuần trước' },
              ]}
            />

            <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[#52525B] dark:text-zinc-400">
              <span>Từ</span>
              <div className="w-[146px]">
                <DatePicker
                  value={fromDate}
                  onChange={handleCustomFrom}
                  variant="field"
                  ariaLabel="Từ ngày"
                />
              </div>
              <span>đến</span>
              <div className="w-[146px]">
                <DatePicker
                  value={toDate}
                  onChange={handleCustomTo}
                  variant="field"
                  ariaLabel="Đến ngày"
                />
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            {data ? (
              <span className="text-[11.5px] tabular-nums text-[#71717A] dark:text-zinc-400">
                {data.cache.cached ? 'Cache RAM' : 'Vừa tải'} ·{' '}
                {new Date(data.cache.fetchedAt).toLocaleTimeString('vi-VN')}
              </span>
            ) : null}
            <button
              type="button"
              disabled={refreshing || loading}
              onClick={() => void fetchMatrix({ from: fromDate, to: toDate, forceRefresh: true })}
              className="btn btn-white !h-8"
            >
              <RefreshCw size={14} strokeWidth={1.5} className={refreshing ? 'animate-spin' : ''} />
              {refreshing ? 'Đang tải...' : 'Làm mới'}
            </button>
          </div>
        </div>

        {data && data.warnings.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
            <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <AlertTriangle size={14} strokeWidth={1.6} className="shrink-0" />
              <span>{data.warnings.join(' · ')}</span>
            </div>
            {data.members.length === 0 ? (
              <button type="button" onClick={onOpenSettings} className="btn btn-white !h-7 !px-2.5 !text-[11.5px]">
                <Settings size={13} strokeWidth={1.5} />
                Cấu hình thành viên
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {loading && !data ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="h-20 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
            <div className="h-20 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
            <div className="h-20 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
            <div className="h-20 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
          </div>
          <div className="h-64 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
        </div>
      ) : error && !data ? (
        <div className="rounded-[14px] bg-[#F5F5F5] p-8 text-center space-y-2.5 dark:bg-zinc-900">
          <p className="text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
            Không tải được bảng tuân thủ Logwork 9h
          </p>
          <p className="text-[12.5px] text-[#71717A] dark:text-zinc-400">{error}</p>
          <button
            type="button"
            onClick={() => void fetchMatrix({ from: fromDate, to: toDate, forceRefresh: true })}
            className="btn btn-black"
          >
            Thử lại
          </button>
        </div>
      ) : data ? (
        <>
          {/* Nhịp vận hành Logwork 9h (KPI gọn, không xếp hạng cá nhân) */}
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-[14px] bg-[#F5F5F5] p-3.5 dark:bg-zinc-900">
              <p className="text-[11.5px] font-medium text-[#71717A] dark:text-zinc-400">Tuân thủ cả kỳ</p>
              <p className="mt-1 text-[22px] font-semibold leading-tight tabular-nums text-[#111111] dark:text-zinc-100">
                {data.summary.complianceRate}%
              </p>
              <p className="mt-0.5 text-[11.5px] tabular-nums text-[#52525B] dark:text-zinc-400">
                {formatLeaderDuration(data.summary.totalLoggedSeconds)} /{' '}
                {formatLeaderDuration(data.summary.totalTargetSeconds)}
              </p>
            </div>

            <div className="rounded-[14px] bg-[#F5F5F5] p-3.5 dark:bg-zinc-900">
              <p className="text-[11.5px] font-medium text-[#71717A] dark:text-zinc-400">Nhịp hôm nay</p>
              <p className="mt-1 text-[22px] font-semibold leading-tight tabular-nums text-[#111111] dark:text-zinc-100">
                {data.summary.todayCompleteMembersCount}/{data.summary.totalMembersCount}
              </p>
              <p className="mt-0.5 text-[11.5px] tabular-nums text-[#52525B] dark:text-zinc-400">
                {data.summary.todayLoggedMembersCount} thành viên đã ghi giờ
              </p>
            </div>

            <div className="rounded-[14px] bg-[#F5F5F5] p-3.5 dark:bg-zinc-900">
              <p className="text-[11.5px] font-medium text-[#71717A] dark:text-zinc-400">Phân bổ ngày làm việc</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <StatusBadge tone="success" surface="card">
                  Đạt: {data.summary.completeCells}
                </StatusBadge>
                <StatusBadge tone="warning" surface="card">
                  Thiếu: {data.summary.partialCells}
                </StatusBadge>
                <StatusBadge tone="danger" surface="card">
                  Trống: {data.summary.missingCells}
                </StatusBadge>
              </div>
              <p className="mt-1 text-[11.5px] tabular-nums text-[#52525B] dark:text-zinc-400">
                {data.summary.elapsedWorkdaysCount} ngày công đã tính
              </p>
            </div>

            <div className="rounded-[14px] bg-[#F5F5F5] p-3.5 dark:bg-zinc-900">
              <div className="flex items-center justify-between">
                <p className="text-[11.5px] font-medium text-[#71717A] dark:text-zinc-400">Chuỗi đạt chuẩn</p>
                <Flame size={15} strokeWidth={1.5} className="text-[#F59E0B]" />
              </div>
              <p className="mt-1 text-[22px] font-semibold leading-tight tabular-nums text-[#111111] dark:text-zinc-100">
                {data.summary.bestStreakDays} ngày
              </p>
              <p className="mt-0.5 text-[11.5px] tabular-nums text-[#52525B] dark:text-zinc-400">
                {data.summary.fullyCompliantMembersCount}/{data.summary.totalMembersCount} đủ chuẩn toàn kỳ
              </p>
            </div>
          </section>

          {/* Ma trận Thành viên x Ngày */}
          <section className="rounded-[14px] bg-[#F5F5F5] p-4 space-y-3 dark:bg-zinc-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                <Clock size={16} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
                <h2 className="text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
                  Ma trận Logwork 9h ({data.from} → {data.to})
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#52525B] dark:text-zinc-400">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#22C55E]" /> Đạt mục tiêu
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#F59E0B]" /> Thiếu giờ
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-[#EF4444]" /> Chưa log (0h)
                </span>
              </div>
            </div>

            {data.members.length === 0 ? (
              <div className="rounded-[12px] border border-dashed border-[#D4D4D8] bg-white/80 p-6 text-center space-y-2 dark:border-zinc-700 dark:bg-zinc-950/60">
                <p className="text-[13px] font-medium text-[#111111] dark:text-zinc-100">
                  Chưa có thành viên nào trong danh sách theo dõi.
                </p>
                <p className="text-[12px] text-[#71717A] dark:text-zinc-400">
                  Thêm thành viên trong Cấu hình → Leader Mode để theo dõi ma trận Logwork 9h.
                </p>
                <button type="button" onClick={onOpenSettings} className="btn btn-black">
                  Mở Cấu hình Leader Mode
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-[12px] border border-[#EBEBEB] bg-white dark:border-zinc-800 dark:bg-zinc-950">
                <table className="w-full min-w-[720px] border-collapse text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[#EBEBEB] bg-[#FAFAFA] text-[11.5px] font-medium text-[#71717A] dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-400">
                      <th className="sticky left-0 z-10 bg-[#FAFAFA] px-3.5 py-2.5 dark:bg-zinc-900">
                        Thành viên
                      </th>
                      {data.days.map((day) => (
                        <th key={day.date} className="px-2 py-2.5 text-center tabular-nums">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${
                              day.isToday
                                ? 'bg-[#18181B] text-white dark:bg-zinc-100 dark:text-zinc-900'
                                : day.isWeekend
                                  ? 'text-[#9CA3AF]'
                                  : ''
                            }`}
                          >
                            {day.label}
                          </span>
                        </th>
                      ))}
                      <th className="px-3 py-2.5 text-right">Tổng giờ</th>
                      <th className="px-3 py-2.5 text-right">Tuân thủ</th>
                      <th className="px-3 py-2.5 text-right">Chuỗi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EBEBEB] dark:divide-zinc-800">
                    {data.members.map((member) => (
                      <tr
                        key={member.username}
                        className="transition-colors hover:bg-[#FAFAFA] dark:hover:bg-zinc-900/40"
                      >
                        <td className="sticky left-0 z-10 bg-white px-3.5 py-2.5 dark:bg-zinc-950">
                          <p className="font-medium text-[#111111] dark:text-zinc-100">{member.displayName}</p>
                          <p className="text-[11px] tabular-nums text-[#71717A] dark:text-zinc-400">
                            {member.role ? `${member.role} · ` : ''}Mục tiêu {member.dailyTargetHours}h
                          </p>
                        </td>
                        {member.cells.map((cell) => {
                          const meta = complianceCellMeta(cell.status)
                          const display =
                            cell.status === 'future' || (cell.status === 'weekend' && cell.loggedSeconds === 0)
                              ? '—'
                              : formatComplianceHours(cell.loggedSeconds)
                          return (
                            <td key={cell.date} className="px-1.5 py-2 text-center">
                              <span
                                title={`${member.displayName} · ${cell.date}: ${formatComplianceHours(cell.loggedSeconds)}${
                                  cell.targetSeconds > 0 ? ` / ${formatComplianceHours(cell.targetSeconds)}` : ''
                                } (${meta.label})`}
                                className={`inline-flex min-w-[54px] items-center justify-center rounded-lg border px-2 py-1 text-[12px] font-medium tabular-nums ${meta.cellClass}`}
                              >
                                {display}
                              </span>
                            </td>
                          )
                        })}
                        <td className="px-3 py-2.5 text-right font-medium tabular-nums text-[#111111] dark:text-zinc-100">
                          {formatComplianceHours(member.totalLoggedSeconds)}
                          <span className="block text-[10.5px] font-normal text-[#71717A]">
                            / {formatComplianceHours(member.totalTargetSeconds)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <StatusBadge
                            tone={
                              member.complianceRate >= 95
                                ? 'success'
                                : member.complianceRate >= 70
                                  ? 'warning'
                                  : 'danger'
                            }
                            surface="white"
                          >
                            {member.complianceRate}%
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[#52525B] dark:text-zinc-300">
                          {member.streakDays > 0 ? `${member.streakDays}d` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Task vượt dự toán gốc (Over-Estimate) */}
          <section className="rounded-[14px] bg-[#F5F5F5] p-4 space-y-3 dark:bg-zinc-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                <TrendingUp size={16} strokeWidth={1.5} className="text-[#EF4444]" />
                <h2 className="text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
                  Task vượt dự toán gốc (Over-Estimate)
                </h2>
                <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                  {data.overEstimateIssues.length}
                </span>
              </div>
              <span className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                Các issue phát sinh worklog trong kỳ có tổng thời gian đã log lớn hơn Original Estimate
              </span>
            </div>

            {data.overEstimateIssues.length === 0 ? (
              <p className="rounded-[12px] border border-dashed border-[#D4D4D8] bg-white/80 px-4 py-5 text-center text-[12.5px] text-[#71717A] dark:border-zinc-700 dark:bg-zinc-950/60">
                Không có task nào vượt dự toán gốc trong khoảng ngày này.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-[12px] border border-[#EBEBEB] bg-white dark:border-zinc-800 dark:bg-zinc-950">
                <table className="w-full min-w-[680px] border-collapse text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[#EBEBEB] bg-[#FAFAFA] text-[11.5px] font-medium text-[#71717A] dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-400">
                      <th className="px-3.5 py-2.5">Task</th>
                      <th className="px-3 py-2.5">Người xử lý</th>
                      <th className="px-3 py-2.5 text-right">Dự toán gốc</th>
                      <th className="px-3 py-2.5 text-right">Đã log</th>
                      <th className="px-3 py-2.5 text-right">Mức vượt</th>
                      <th className="px-3 py-2.5 text-right">Hành động</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EBEBEB] dark:divide-zinc-800">
                    {data.overEstimateIssues.map((issue) => (
                      <tr
                        key={issue.issueKey}
                        className="transition-colors hover:bg-[#FAFAFA] dark:hover:bg-zinc-900/40"
                      >
                        <td className="px-3.5 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenTask(issue.issueKey)}
                              className="key hover:text-[#1D8BF1] hover:underline"
                            >
                              {issue.issueKey}
                            </button>
                            <span className="rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[10.5px] font-medium text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                              {issue.statusName}
                            </span>
                          </div>
                          <p className="mt-0.5 line-clamp-1 text-[12.5px] text-[#111111] dark:text-zinc-200">
                            {issue.summary}
                          </p>
                        </td>
                        <td className="px-3 py-2.5 text-[#52525B] dark:text-zinc-400">
                          {issue.assigneeDisplayName || issue.assigneeUsername || 'Chưa giao'}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[#52525B] dark:text-zinc-300">
                          {formatLeaderDuration(issue.originalEstimateSeconds)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-medium tabular-nums text-[#111111] dark:text-zinc-100">
                          {formatLeaderDuration(issue.spentSeconds)}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <StatusBadge tone="danger" surface="white">
                            +{formatLeaderDuration(issue.overrunSeconds)} (+{issue.overrunPercent}%)
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => onOpenTask(issue.issueKey)}
                            className="btn btn-white !h-7 !px-2.5 !text-[11.5px]"
                          >
                            <FolderKanban size={13} strokeWidth={1.5} />
                            Mở Workspace ↗
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  )
}
