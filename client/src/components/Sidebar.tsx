import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { DevNotesIcon } from './DevNotesIcon'
import {
  Archive,
  Bell,
  BellOff,
  Bot,
  Box,
  ChartNoAxesColumn,
  ChevronsUpDown,
  ClipboardList,
  Clock,
  GitCompareArrows,
  GitFork,
  House,
  Moon,
  PanelLeft,
  Plug,
  Radar,
  RefreshCw,
  Rocket,
  Search,
  Settings,
  Sparkles,
  User,
  Users,
} from 'lucide-react'
import { errorText, getJiraSyncConfig, putJiraSyncConfig } from '../api/client'
import { dispatchJiraSyncConfigSaved } from '../jira-sync-settings'
import { JIRA_SYNC_CONFIG_EVENT, parseSyncConfig } from '../live-sync'
import {
  formatNotificationBadge,
  notificationBellTooltip,
} from '../notification-inbox'
import {
  QUICK_DND_ERROR_MS,
  beginQuickDndToggle,
  initialQuickDndState,
  reduceQuickDnd,
  type QuickDndAction,
  type QuickDndState,
} from '../quick-dnd'
import type { DesktopUpdateInfo } from '../hooks/useDesktopBridge'
import type { AppAboutInfo, ConflictCheckResponse, HealthResponse, JiraNotificationItem } from '../types'
import { getLatestVersionLabel, getUpdatePercent } from '../utils/desktop-update'
import { conflictStatusBadgeMeta } from './ConflictCheckModal'
import { NotificationInboxPanel } from './NotificationInboxPanel'

export type AppView =
  | 'overview'
  | 'workspace'
  | 'notes'
  | 'daily-report'
  | 'daily'
  | 'report'
  | 'leader'
  | 'radar'
  | 'release'
  | 'google-hub'
  | 'agent-loop'
  | 'settings'

type Props = {
  view: AppView
  dailyProgress: { loggedSeconds: number; targetSeconds: number } | null
  sprintRemaining: number | null
  leaderEnabled?: boolean
  leaderTriageCount?: number | null
  radarNeedsActionCount?: number | null
  releaseEnabled?: boolean
  googleHubEnabled?: boolean
  agentLoopEnabled?: boolean
  noteCounts: { open: number; urgent: number; running?: boolean }
  savedWipCount?: number
  lastConflicts?: ConflictCheckResponse | null
  health: HealthResponse | null
  healthLoading: boolean
  healthError: string | null
  aboutInfo?: AppAboutInfo | null
  hasDesktopUpdate?: boolean
  desktopUpdate?: DesktopUpdateInfo | null
  onRefresh: () => void
  onView: (view: AppView) => void
  onOpenSearch: () => void
  onOpenWelcome: () => void
  onOpenAbout: () => void
  onOpenUpdateModal?: () => void
  onOpenContextSwitch: () => void
  onOpenConflictCheck: () => void
  onOpenShutdown: () => void
  connectSignal?: number
  openNotifSignal?: number
  notifications: JiraNotificationItem[]
  unreadNotifications: number
  onOpenNotification: (item: JiraNotificationItem) => void
  onMarkAllNotificationsRead: () => void
  onClearNotifications: () => void
  onSyncJiraNow: () => Promise<void> | void
}

type TooltipState = {
  label: string
  top: number
  left: number
}

const LOGO_ICON = '/brand/logo-icon-dark.svg'

function formatHourBadge(totalSeconds: number): string {
  const total = Math.max(0, Math.round(totalSeconds))
  let hours = Math.floor(total / 3600)
  let minutes = Math.round((total % 3600) / 60)
  if (minutes === 60) {
    hours += 1
    minutes = 0
  }
  if (minutes === 0) return `${hours}h`
  return `${hours}h${String(minutes).padStart(2, '0')}`
}

function initials(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'DO'
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase()
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase()
}

function StatusDot({ ok }: { ok: boolean | null }) {
  const color = ok == null ? '#d4d4d8' : ok ? 'var(--badge-success-dot)' : 'var(--badge-danger-dot)'
  return <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: color }} />
}

export function Sidebar({
  view,
  dailyProgress,
  sprintRemaining,
  leaderEnabled = false,
  leaderTriageCount = null,
  radarNeedsActionCount = null,
  releaseEnabled = false,
  googleHubEnabled = false,
  agentLoopEnabled = false,
  noteCounts,
  savedWipCount = 0,
  lastConflicts = null,
  health,
  healthLoading,
  healthError,
  aboutInfo = null,
  hasDesktopUpdate = false,
  desktopUpdate = null,
  onRefresh,
  onView,
  onOpenSearch,
  onOpenWelcome,
  onOpenAbout,
  onOpenUpdateModal,
  onOpenContextSwitch,
  onOpenConflictCheck,
  onOpenShutdown,
  connectSignal = 0,
  openNotifSignal = 0,
  notifications,
  unreadNotifications,
  onOpenNotification,
  onMarkAllNotificationsRead,
  onClearNotifications,
  onSyncJiraNow,
}: Props) {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('orchestrator-sidebar') === '1')
  const [connectOpen, setConnectOpen] = useState(false)
  const [notifOpen, setNotifOpen] = useState(false)
  const [notifAnchorLeft, setNotifAnchorLeft] = useState(() => (localStorage.getItem('orchestrator-sidebar') === '1' ? 70 : 238))
  const [syncNowBusy, setSyncNowBusy] = useState(false)
  const [relativeNow, setRelativeNow] = useState(() => Date.now())
  const [tooltip, setTooltip] = useState<TooltipState | null>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const notifPanelRef = useRef<HTMLDivElement>(null)
  const connectBtnRef = useRef<HTMLButtonElement>(null)
  const seenConnect = useRef(0)
  const seenNotif = useRef(0)
  const notifBtnRef = useRef<HTMLButtonElement>(null)
  const [dndState, setDndState] = useState<QuickDndState>(initialQuickDndState)
  // Bản sao đồng bộ để chặn double click trước khi React kịp render lại.
  const dndStateRef = useRef(dndState)
  const mountedRef = useRef(true)

  function commitDnd(next: QuickDndState) {
    dndStateRef.current = next
    setDndState(next)
  }

  function dispatchDnd(action: QuickDndAction) {
    commitDnd(reduceQuickDnd(dndStateRef.current, action))
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Trạng thái DND ban đầu + theo dõi thay đổi từ Settings (CustomEvent dùng chung với live sync).
  useEffect(() => {
    let active = true
    void getJiraSyncConfig()
      .then((raw) => {
        if (!active) return
        const parsed = parseSyncConfig(raw)
        dispatchDnd(parsed ? { type: 'loaded', config: parsed } : { type: 'load_failed' })
      })
      .catch(() => {
        // Không đọc được cấu hình (vd. storage guard): ẩn nút, không báo lỗi.
        if (active) dispatchDnd({ type: 'load_failed' })
      })
    const onConfigEvent = (event: Event) => {
      const parsed = parseSyncConfig((event as CustomEvent<unknown>).detail)
      if (parsed && active) dispatchDnd({ type: 'external', config: parsed })
    }
    window.addEventListener(JIRA_SYNC_CONFIG_EVENT, onConfigEvent)
    return () => {
      active = false
      window.removeEventListener(JIRA_SYNC_CONFIG_EVENT, onConfigEvent)
    }
  }, [])

  // Lỗi lưu DND tự ẩn sau vài giây; khi sidebar thu gọn thì hiện lỗi bằng tooltip cạnh nút.
  useEffect(() => {
    if (!dndState.error) return
    const button = notifBtnRef.current
    if (collapsed && button) {
      const rect = button.getBoundingClientRect()
      setTooltip({
        label: `Không lưu được Im lặng · ${dndState.error}`,
        top: Math.round(rect.top + rect.height / 2),
        left: Math.round(rect.right + 10),
      })
    }
    const timer = window.setTimeout(() => {
      dispatchDnd({ type: 'clear_error' })
      if (collapsed) setTooltip(null)
    }, QUICK_DND_ERROR_MS)
    return () => window.clearTimeout(timer)
  }, [dndState.error, collapsed])

  function toggleDnd() {
    const { state, request } = beginQuickDndToggle(dndStateRef.current)
    if (!request) return
    commitDnd(state)
    putJiraSyncConfig(request.patch)
      .then((saved) => {
        // Phản hồi của request không còn chờ (đã xử lý) thì bỏ qua, không phát event.
        if (!mountedRef.current || dndStateRef.current.pendingId !== request.id) return
        dispatchDnd({ type: 'resolved', requestId: request.id, config: saved })
        dispatchJiraSyncConfigSaved(saved)
      })
      .catch((error: unknown) => {
        if (!mountedRef.current) return
        dispatchDnd({ type: 'rejected', requestId: request.id, message: errorText(error) })
      })
  }

  useEffect(() => {
    if (!connectSignal || connectSignal === seenConnect.current) return
    seenConnect.current = connectSignal
    setNotifOpen(false)
    setConnectOpen(true)
  }, [connectSignal])

  useEffect(() => {
    if (!openNotifSignal || openNotifSignal === seenNotif.current) return
    seenNotif.current = openNotifSignal
    setConnectOpen(false)
    setNotifOpen(true)
  }, [openNotifSignal])

  useEffect(() => {
    localStorage.setItem('orchestrator-sidebar', collapsed ? '1' : '0')
    setTooltip(null)
    setNotifAnchorLeft(collapsed ? 70 : 238)
  }, [collapsed])

  useEffect(() => {
    if (!notifOpen) return
    const updateAnchor = () => {
      const right = sidebarRef.current?.getBoundingClientRect().right
      if (typeof right === 'number' && right > 0) {
        setNotifAnchorLeft(Math.round(right + 10))
      }
    }
    updateAnchor()
    const timer = window.setTimeout(updateAnchor, 170)
    window.addEventListener('resize', updateAnchor)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', updateAnchor)
    }
  }, [collapsed, notifOpen])

  useEffect(() => {
    if (!connectOpen && !notifOpen) return
    function onPointer(event: MouseEvent) {
      const target = event.target as Node
      if (
        popoverRef.current?.contains(target) ||
        connectBtnRef.current?.contains(target) ||
        notifPanelRef.current?.contains(target) ||
        notifBtnRef.current?.contains(target)
      ) {
        return
      }
      setConnectOpen(false)
      setNotifOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setConnectOpen(false)
        setNotifOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointer)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointer)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [connectOpen, notifOpen])

  useEffect(() => {
    if (!notifOpen) return
    setRelativeNow(Date.now())
    const timer = window.setInterval(() => setRelativeNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [notifOpen])

  async function handleSyncNowClick() {
    if (syncNowBusy) return
    setSyncNowBusy(true)
    try {
      await onSyncJiraNow()
    } finally {
      if (mountedRef.current) setSyncNowBusy(false)
    }
  }

  const gitOk = Boolean(health && health.repos.length > 0 && health.repos.every((repo) => repo.exists && !repo.message))
  const readyServices = health ? [health.jira.ok, health.confluence.ok, gitOk].filter(Boolean).length : null
  const allServicesOk = readyServices == null ? null : readyServices === 3
  const displayName = health?.jira.displayName || health?.jira.name || 'Chưa kết nối'

  function showTip(label: string, target: HTMLElement) {
    if (!collapsed) return
    const rect = target.getBoundingClientRect()
    setTooltip({
      label,
      top: Math.round(rect.top + rect.height / 2),
      left: Math.round(rect.right + 10),
    })
  }

  function hideTip() {
    setTooltip(null)
  }

  function renderNavItem(
    id: AppView,
    label: string,
    Icon: ComponentType<{ size?: string | number; strokeWidth?: string | number; className?: string }>,
    right?: ReactNode,
  ) {
    const active = view === id
    return (
      <button
        key={id}
        type="button"
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        onClick={() => onView(id)}
        onMouseEnter={(event) => showTip(label, event.currentTarget)}
        onMouseLeave={hideTip}
        onFocus={(event) => showTip(label, event.currentTarget)}
        onBlur={hideTip}
        className={`flex h-[34px] w-full items-center gap-2.5 rounded-lg text-[13.5px] leading-5 transition-colors ${
          collapsed ? 'justify-center px-0' : 'px-2.5 text-left'
        } ${
          active
            ? 'bg-[#EAEAEA] font-medium text-[#111111]'
            : 'font-normal text-[#3F3F46] hover:bg-black/[0.04] hover:text-[#111111]'
        }`}
      >
        <Icon size={16} strokeWidth={1.5} className={`shrink-0 ${active ? 'text-[#111111]' : 'text-[#52525B]'}`} />
        {collapsed ? null : <span className="min-w-0 flex-1 truncate">{label}</span>}
        {collapsed ? null : right}
      </button>
    )
  }

  function groupLabel(text: string) {
    if (collapsed) return <div className="h-2" aria-hidden="true" />
    return <p className="mt-5 mb-1 px-2.5 text-[12px] font-normal text-[#9CA3AF]">{text}</p>
  }

  const noteDotColor = noteCounts.urgent > 0 ? '#D97706' : noteCounts.running ? '#1D8BF1' : null
  const bellLabel = notificationBellTooltip({
    unreadCount: unreadNotifications,
    dnd: Boolean(dndState.dnd),
    desktopNotifications: dndState.config?.desktopNotifications ?? true,
  })
  const badgeText = formatNotificationBadge(unreadNotifications)

  return (
    <aside
      ref={sidebarRef}
      className={`sticky top-0 flex h-screen shrink-0 flex-col border-r border-[#EBEBEB] bg-[#F7F7F7] transition-[width] duration-150 ${
        collapsed ? 'w-[60px]' : 'w-[228px]'
      }`}
    >
      {collapsed ? (
        <div className="flex shrink-0 flex-col items-center gap-1.5 px-2.5 py-3">
          <button
            type="button"
            aria-label="Tổng quan · Dev Orchestrator"
            onClick={() => onView('overview')}
            onMouseEnter={(event) => showTip('Dev Orchestrator', event.currentTarget)}
            onMouseLeave={hideTip}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md transition-opacity hover:opacity-80"
          >
            <img alt="Dev Orchestrator" src={LOGO_ICON} className="h-[22px] w-[22px] select-none" />
          </button>
          <button
            type="button"
            aria-label="Tìm nhanh (Ctrl+K)"
            onClick={onOpenSearch}
            onMouseEnter={(event) => showTip('Tìm nhanh (Ctrl+K)', event.currentTarget)}
            onMouseLeave={hideTip}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#52525B] transition-colors hover:bg-[#EAEAEA] hover:text-[#111111]"
          >
            <Search size={16} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            aria-label="Mở sidebar"
            onClick={() => setCollapsed(false)}
            onMouseEnter={(event) => showTip('Mở sidebar', event.currentTarget)}
            onMouseLeave={hideTip}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#52525B] transition-colors hover:bg-[#EAEAEA] hover:text-[#111111]"
          >
            <PanelLeft size={16} strokeWidth={1.5} />
          </button>
        </div>
      ) : (
        <div className="flex h-[50px] shrink-0 items-center justify-between px-2.5">
          <button
            type="button"
            aria-label="Dev Orchestrator"
            title="Dev Orchestrator"
            onClick={() => onView('overview')}
            className="ml-[7px] inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-sm transition-opacity hover:opacity-80"
          >
            <img alt="Dev Orchestrator" src={LOGO_ICON} className="h-[22px] w-[22px] select-none" />
          </button>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              aria-label="Tìm nhanh (Ctrl+K)"
              title="Tìm nhanh (Ctrl+K)"
              onClick={onOpenSearch}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#52525B] transition-colors hover:bg-[#EAEAEA] hover:text-[#111111]"
            >
              <Search size={16} strokeWidth={1.5} />
            </button>
            <button
              type="button"
              aria-label="Thu gọn sidebar"
              title="Thu gọn sidebar"
              onClick={() => setCollapsed(true)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#52525B] transition-colors hover:bg-[#EAEAEA] hover:text-[#111111]"
            >
              <PanelLeft size={16} strokeWidth={1.5} />
            </button>
          </div>
        </div>
      )}

      <nav className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-1" aria-label="Điều hướng">
        <div className="space-y-0.5">
          {renderNavItem('overview', 'Tổng quan', House)}
          <button
            ref={notifBtnRef}
            type="button"
            aria-label={bellLabel}
            aria-expanded={notifOpen}
            title={collapsed ? undefined : bellLabel}
            onClick={() => {
              setConnectOpen(false)
              setNotifOpen((open) => !open)
            }}
            onMouseEnter={(event) => showTip(bellLabel, event.currentTarget)}
            onMouseLeave={hideTip}
            onFocus={(event) => showTip(bellLabel, event.currentTarget)}
            onBlur={hideTip}
            className={`relative flex h-[34px] w-full items-center gap-2.5 rounded-lg text-[13.5px] leading-5 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#D4D4D8] ${
              collapsed ? 'justify-center px-0' : 'px-2.5 text-left'
            } ${
              notifOpen
                ? 'bg-[#EAEAEA] font-medium text-[#111111]'
                : unreadNotifications > 0
                  ? 'bg-white font-medium text-[#111111] ring-1 ring-[#EBEBEB] hover:bg-[#EAEAEA]'
                  : 'font-normal text-[#3F3F46] hover:bg-black/[0.04] hover:text-[#111111]'
            }`}
          >
            {dndState.dnd ? (
              <BellOff
                size={16}
                strokeWidth={1.5}
                className={`shrink-0 ${notifOpen || unreadNotifications > 0 ? 'text-[#111111]' : 'text-[#71717A]'}`}
              />
            ) : (
              <Bell
                size={16}
                strokeWidth={1.5}
                className={`shrink-0 ${unreadNotifications > 0 ? 'text-[#111111]' : notifOpen ? 'text-[#111111]' : 'text-[#52525B]'}`}
              />
            )}
            {collapsed ? null : <span className="min-w-0 flex-1 truncate">Thông báo</span>}
            {collapsed ? (
              badgeText ? (
                <span className="pointer-events-none absolute top-0.5 right-1.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-[#EF4444] px-1 text-[10px] font-semibold leading-none tabular-nums text-white ring-2 ring-[#F7F7F7]">
                  {badgeText}
                </span>
              ) : null
            ) : badgeText ? (
              <span className="ml-auto inline-flex shrink-0 items-center gap-1.5">
                <span className="relative flex h-2 w-2" aria-hidden="true">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#EF4444] opacity-60" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-[#EF4444]" />
                </span>
                <span className="inline-flex h-[19px] min-w-[20px] items-center justify-center rounded-full bg-[#EF4444] px-1.5 text-[11px] font-semibold leading-none tabular-nums text-white">
                  {badgeText}
                </span>
              </span>
            ) : dndState.dnd ? (
              <span className="ml-auto shrink-0 text-[10.5px] text-[#9CA3AF]">Im lặng</span>
            ) : null}
          </button>
          {renderNavItem('workspace', 'Task Workspace', Box)}
          {renderNavItem(
            'notes',
            'Dev Notes',
            DevNotesIcon,
            noteCounts.open > 0 || noteDotColor ? (
              <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-[11.5px] tabular-nums text-[#71717A]">
                {noteDotColor ? <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: noteDotColor }} /> : null}
                <span>{noteCounts.open}</span>
              </span>
            ) : null,
          )}
        </div>

        {groupLabel('Thời gian & Sprint')}
        <div className="space-y-0.5">
          {renderNavItem('daily-report', 'Daily Report', ClipboardList)}
          {renderNavItem(
            'daily',
            'Daily Logwork',
            Clock,
            dailyProgress ? (
              <span className="ml-auto shrink-0 text-[11.5px] tabular-nums text-[#71717A]">
                {formatHourBadge(dailyProgress.loggedSeconds)}/{formatHourBadge(dailyProgress.targetSeconds)}
              </span>
            ) : null,
          )}
          {renderNavItem(
            'report',
            'Kiểm tra & Sprint',
            ChartNoAxesColumn,
            sprintRemaining != null ? (
              <span className="ml-auto shrink-0 text-[11.5px] tabular-nums text-[#71717A]">{sprintRemaining}</span>
            ) : null,
          )}
          {leaderEnabled
            ? renderNavItem(
                'leader',
                'Team Hub',
                Users,
                leaderTriageCount != null && leaderTriageCount > 0 ? (
                  <span
                    title={`${leaderTriageCount} việc cần Leader xử lý`}
                    className="ml-auto inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#18181B] px-1.5 text-[11px] font-semibold tabular-nums text-white"
                  >
                    {leaderTriageCount}
                  </span>
                ) : null,
              )
            : null}
          {releaseEnabled
            ? renderNavItem(
                'radar',
                'Theo dõi Task',
                Radar,
                radarNeedsActionCount != null && radarNeedsActionCount > 0 ? (
                  <span
                    title={`${radarNeedsActionCount} task cần thao tác trên Live Task Radar`}
                    className="ml-auto inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#18181B] px-1.5 text-[11px] font-semibold tabular-nums text-white"
                  >
                    {radarNeedsActionCount}
                  </span>
                ) : null,
              )
            : null}
          {releaseEnabled ? renderNavItem('release', 'Release & Hotfix', Rocket) : null}
          {googleHubEnabled ? renderNavItem('google-hub', 'PO/PM Hub', Plug) : null}
          {agentLoopEnabled ? renderNavItem('agent-loop', 'Agent Loop', Bot) : null}
        </div>

        {groupLabel('Hệ thống')}
        <div className="space-y-0.5">
          {renderNavItem('settings', 'Cấu hình Auto 9h', Settings)}
          <button
            ref={connectBtnRef}
            type="button"
            aria-label="Kết nối & Repos"
            aria-expanded={connectOpen}
            onClick={() => {
              setNotifOpen(false)
              setConnectOpen((open) => !open)
            }}
            onMouseEnter={(event) => showTip('Kết nối & Repos', event.currentTarget)}
            onMouseLeave={hideTip}
            onFocus={(event) => showTip('Kết nối & Repos', event.currentTarget)}
            onBlur={hideTip}
            className={`flex h-[34px] w-full items-center gap-2.5 rounded-lg text-[13.5px] leading-5 font-normal transition-colors ${
              collapsed ? 'justify-center px-0' : 'px-2.5 text-left'
            } ${
              connectOpen
                ? 'bg-[#EAEAEA] font-medium text-[#111111]'
                : 'text-[#3F3F46] hover:bg-black/[0.04] hover:text-[#111111]'
            }`}
          >
            <GitFork size={16} strokeWidth={1.5} className={`shrink-0 ${connectOpen ? 'text-[#111111]' : 'text-[#52525B]'}`} />
            {collapsed ? null : <span className="min-w-0 flex-1 truncate">Kết nối & Repos</span>}
            {collapsed || readyServices == null ? null : (
              <span className="ml-auto shrink-0 text-[11.5px] tabular-nums text-[#71717A]">{readyServices}/3</span>
            )}
          </button>
          <button
            type="button"
            aria-label="Tạm cất & Đổi việc gấp (WIP)"
            onClick={onOpenContextSwitch}
            onMouseEnter={(event) => showTip('Tạm cất / Đổi việc (WIP)', event.currentTarget)}
            onMouseLeave={hideTip}
            onFocus={(event) => showTip('Tạm cất / Đổi việc (WIP)', event.currentTarget)}
            onBlur={hideTip}
            className={`flex h-[34px] w-full items-center gap-2.5 rounded-lg text-[13.5px] leading-5 font-normal text-[#3F3F46] transition-colors hover:bg-black/[0.04] hover:text-[#111111] ${
              collapsed ? 'justify-center px-0' : 'px-2.5 text-left'
            }`}
          >
            <Archive size={16} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
            {collapsed ? null : <span className="min-w-0 flex-1 truncate">Cất / Đổi việc WIP</span>}
            {collapsed || savedWipCount <= 0 ? null : (
              <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-[11.5px] tabular-nums text-[#1D4ED8]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#1D8BF1]" />
                <span>{savedWipCount}</span>
              </span>
            )}
          </button>
          <button
            type="button"
            aria-label="Đóng máy về nhà"
            onClick={onOpenShutdown}
            onMouseEnter={(event) => showTip('Đóng máy về nhà', event.currentTarget)}
            onMouseLeave={hideTip}
            onFocus={(event) => showTip('Đóng máy về nhà', event.currentTarget)}
            onBlur={hideTip}
            className={`flex h-[34px] w-full items-center gap-2.5 rounded-lg text-[13.5px] leading-5 font-normal text-[#3F3F46] transition-colors hover:bg-black/[0.04] hover:text-[#111111] ${
              collapsed ? 'justify-center px-0' : 'px-2.5 text-left'
            }`}
          >
            <Moon size={16} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
            {collapsed ? null : <span className="min-w-0 flex-1 truncate">Đóng máy về nhà</span>}
          </button>
          <button
            type="button"
            aria-label="Thiết lập kết nối & Chào đón"
            onClick={onOpenWelcome}
            onMouseEnter={(event) => showTip('Thiết lập kết nối & Chào đón', event.currentTarget)}
            onMouseLeave={hideTip}
            onFocus={(event) => showTip('Thiết lập kết nối & Chào đón', event.currentTarget)}
            onBlur={hideTip}
            className={`flex h-[34px] w-full items-center gap-2.5 rounded-lg text-[13.5px] leading-5 font-normal text-[#3F3F46] transition-colors hover:bg-black/[0.04] hover:text-[#111111] ${
              collapsed ? 'justify-center px-0' : 'px-2.5 text-left'
            }`}
          >
            <Sparkles size={16} strokeWidth={1.5} className="shrink-0 text-[#1D8BF1]" />
            {collapsed ? null : <span className="min-w-0 flex-1 truncate">Chào đón &amp; Kết nối</span>}
          </button>
        </div>
      </nav>

      <div ref={popoverRef} className="relative shrink-0 p-2.5 pt-1">
        {connectOpen ? (
          <div
            className={`absolute z-30 rounded-[14px] border border-[#EBEBEB] bg-white p-3 shadow-sm ${
              collapsed ? 'bottom-2 left-full ml-2 w-[260px]' : 'bottom-full left-2.5 right-2.5 mb-2'
            }`}
          >
            <div className="flex items-center gap-2">
              <User size={15} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
              <p className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[#111111]">{displayName}</p>
              <button
                type="button"
                onClick={onRefresh}
                disabled={healthLoading}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#52525B] transition-colors hover:bg-[#EAEAEA] hover:text-[#111111] disabled:opacity-40"
                title="Làm mới"
              >
                <RefreshCw size={14} strokeWidth={1.5} className={healthLoading ? 'animate-spin' : ''} />
              </button>
            </div>
            {healthError ? <p className="mt-2 text-[11.5px] text-[#71717A]">{healthError}</p> : null}
            <div className="mt-2.5 space-y-1.5 text-[11.5px] text-[#52525B]">
              <p className="flex items-center gap-2">
                <Plug size={14} strokeWidth={1.5} className="shrink-0" />
                <StatusDot ok={health ? health.jira.ok : null} />
                <span className="truncate">Jira {health?.jira.ok ? 'sẵn sàng' : 'chưa có PAT'}</span>
              </p>
              <p className="flex items-center gap-2">
                <Plug size={14} strokeWidth={1.5} className="shrink-0" />
                <StatusDot ok={health ? health.confluence.ok : null} />
                <span className="truncate">Confluence {health?.confluence.ok ? 'sẵn sàng' : 'chưa có PAT'}</span>
              </p>
              {health && (!health.jira.ok || !health.confluence.ok) ? (
                <p className="pl-5 text-[10.5px] leading-4 text-[#71717A]">Đặt PAT trong .env rồi bấm làm mới.</p>
              ) : null}
            </div>
            <ul className="mt-2.5 space-y-2 border-t border-[#F4F4F5] pt-2.5">
              {health?.repos.map((repo) => {
                const cachedConflict = lastConflicts?.repos.find((item) => item.repoId === repo.id) ?? null
                const conflictWarning = cachedConflict && (cachedConflict.status === 'conflict' || cachedConflict.status === 'push_diverged' || cachedConflict.status === 'dirty_risk')
                const dotColor = !repo.exists || cachedConflict?.status === 'conflict'
                  ? 'var(--badge-danger-dot)'
                  : conflictWarning || repo.dirty || (repo.behindBaseCount ?? 0) > 0
                    ? 'var(--badge-warning-dot)'
                    : 'var(--badge-success-dot)'
                return (
                  <li key={repo.id} className="text-[11.5px] text-[#52525B]">
                    <div className="flex items-center gap-1.5">
                      <GitFork size={13} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
                      <span className="min-w-0 flex-1 truncate font-medium text-[#111111]" title={repo.name}>
                        {repo.name}
                      </span>
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dotColor }} />
                    </div>
                    <p className="mt-0.5 truncate pl-[19px] font-mono text-[10.5px] text-[#71717A]" title={repo.branch ?? undefined}>
                      {repo.branch ?? '—'}
                    </p>
                    {!repo.exists ? <p className="mt-0.5 pl-[19px] text-[10.5px] text-[#B91C1C]">Không thấy .git</p> : null}
                    {conflictWarning && cachedConflict ? (
                      <p
                        className={`mt-0.5 pl-[19px] text-[10.5px] font-medium ${
                          cachedConflict.status === 'conflict' ? 'text-[#B91C1C]' : 'text-[#92400E]'
                        }`}
                      >
                        {conflictStatusBadgeMeta(cachedConflict).shortLabel}
                      </p>
                    ) : null}
                    {repo.dirty ? <p className="mt-0.5 pl-[19px] text-[10.5px] text-[#71717A]">{repo.dirtyFiles.length} file chưa commit</p> : null}
                    {(repo.behindBaseCount ?? 0) > 0 ? (
                      <p className="mt-0.5 pl-[19px] text-[10.5px] text-[#92400E]">
                        Chậm {repo.behindBaseCount} commit · {repo.baseBranch || 'nhánh gốc'}
                      </p>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            <div className="mt-2.5 space-y-1.5 border-t border-[#F4F4F5] pt-2.5">
              <button
                type="button"
                onClick={() => {
                  setConnectOpen(false)
                  onOpenConflictCheck()
                }}
                className="btn btn-xs w-full"
              >
                <GitCompareArrows size={13} strokeWidth={1.5} />
                <span>Kiểm tra Conflict</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setConnectOpen(false)
                  onOpenWelcome()
                }}
                className="btn btn-xs btn-soft w-full"
              >
                <Sparkles size={13} strokeWidth={1.5} className="text-[#1D8BF1]" />
                <span>Thiết lập kết nối &amp; Chào đón</span>
              </button>
            </div>
            <div className="mt-2.5 border-t border-[#F4F4F5] pt-2 text-center">
              <button
                type="button"
                onClick={() => {
                  setConnectOpen(false)
                  onOpenAbout()
                }}
                title="Xem thông tin phiên bản & bản quyền"
                className="inline-flex w-full items-center justify-center gap-1.5 truncate rounded-md px-1 py-0.5 text-[11px] tabular-nums text-[#9CA3AF] transition-colors hover:bg-[#F5F5F5] hover:text-[#52525B]"
              >
                {hasDesktopUpdate ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#1D8BF1]" /> : null}
                <span className="truncate">
                  {aboutInfo?.app ?? 'Dev Orchestrator'} v{aboutInfo?.version ?? '1.0.0'} · by{' '}
                  {aboutInfo?.author ?? 'Lê Trung Hiếu'}
                </span>
              </button>
            </div>
          </div>
        ) : null}

        {dndState.error && !notifOpen ? (
          collapsed ? (
            <span className="sr-only" role="alert">
              Không lưu được Im lặng · {dndState.error}
            </span>
          ) : (
            <p role="alert" title={dndState.error} className="truncate px-2 pb-1 text-[11px] text-[#B91C1C]">
              Không lưu được Im lặng · {dndState.error}
            </p>
          )
        ) : null}

        <button
          type="button"
          aria-label={`${displayName} · Mở trạng thái kết nối`}
          onClick={() => {
            setNotifOpen(false)
            setConnectOpen((open) => !open)
          }}
          onMouseEnter={(event) => showTip(`${displayName} · Jira · Confluence · Git`, event.currentTarget)}
          onMouseLeave={hideTip}
          className={`flex w-full min-w-0 items-center rounded-lg text-left transition-colors hover:bg-[#EAEAEA] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#D4D4D8] ${
            collapsed ? 'justify-center p-1.5' : 'gap-2 px-2 py-1.5'
          }`}
        >
          <span className="relative flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full bg-[#E5E5E5] text-[11px] font-medium text-[#3F3F46]">
            {initials(health?.jira.displayName || health?.jira.name)}
            {hasDesktopUpdate ? (
              <span
                title="Có bản cập nhật mới"
                className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-[#1D8BF1] ring-2 ring-[#F5F5F5]"
              />
            ) : null}
          </span>
          {collapsed ? null : (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium leading-tight text-[#111111]">{displayName}</span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-tight text-[#71717A]">
                  <StatusDot ok={allServicesOk} />
                  <span className="truncate">
                    {allServicesOk === false ? `${readyServices}/3 · Jira · Conf · Git` : 'Jira · Confluence · Git'}
                  </span>
                </span>
              </span>
              <ChevronsUpDown size={14} strokeWidth={1.5} className="shrink-0 text-[#9CA3AF]" />
            </>
          )}
        </button>

        {/* Ambient Version & Update Pill (chân Sidebar, 1 dòng gọn gàng) */}
        {(() => {
          const currentVer = desktopUpdate?.currentVersion || aboutInfo?.version || '1.0.0'
          const latestVer = getLatestVersionLabel(desktopUpdate)
          const channel = desktopUpdate?.channel ?? aboutInfo?.channel ?? 'stable'
          const status = desktopUpdate?.status ?? 'idle'
          const pct = getUpdatePercent(desktopUpdate)
          const hasActionUpdate =
            status === 'available' ||
            status === 'downloaded' ||
            status === 'deferred-busy' ||
            status === 'floor-blocked' ||
            status === 'error'
          const isDownloading = status === 'downloading'
          const openTarget = () => {
            if ((isDownloading || hasActionUpdate) && onOpenUpdateModal) {
              onOpenUpdateModal()
            } else {
              onOpenAbout()
            }
          }
          const tipText = isDownloading
            ? `Đang tải bản cập nhật (${pct}%)`
            : hasActionUpdate
              ? status === 'floor-blocked'
                ? 'Cần nâng cấp thủ công'
                : status === 'error'
                  ? 'Lỗi kiểm tra cập nhật'
                  : `Cập nhật v${latestVer ?? 'mới'}`
              : `Dev Orchestrator v${currentVer} · Xem thông tin & bản quyền`

          return (
            <button
              type="button"
              onClick={openTarget}
              onMouseEnter={(event) => showTip(tipText, event.currentTarget)}
              onMouseLeave={hideTip}
              aria-label={tipText}
              className={`mt-1 flex h-7 w-full min-w-0 flex-nowrap items-center whitespace-nowrap rounded-lg text-[11px] tabular-nums transition-colors hover:bg-[#EAEAEA] dark:hover:bg-[#18181B] ${
                collapsed ? 'justify-center px-1' : 'justify-between gap-2 px-2'
              }`}
            >
              {collapsed ? (
                <span className="relative inline-flex items-center justify-center font-mono text-[10.5px] text-[#71717A] dark:text-zinc-400">
                  {isDownloading ? `${pct}%` : `v${currentVer.split('.')[0]}`}
                  {hasActionUpdate ? (
                    <span
                      className={`absolute -top-0.5 -right-1 h-1.5 w-1.5 rounded-full ${
                        status === 'floor-blocked'
                          ? 'bg-amber-500'
                          : status === 'error'
                            ? 'bg-red-500'
                            : 'bg-[#3B82F6] dark:bg-[#60A5FA]'
                      }`}
                    />
                  ) : null}
                </span>
              ) : isDownloading ? (
                <>
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-[#27272A]">
                      <span
                        className="block h-full rounded-full bg-[#3B82F6] transition-[width] duration-200 motion-reduce:transition-none dark:bg-[#60A5FA]"
                        style={{ width: `${pct}%` }}
                      />
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] font-medium text-[#3B82F6] dark:text-[#60A5FA]">
                    {pct}%
                  </span>
                </>
              ) : hasActionUpdate ? (
                <>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        status === 'floor-blocked'
                          ? 'bg-amber-500'
                          : status === 'error'
                            ? 'bg-red-500'
                            : 'bg-[#3B82F6] dark:bg-[#60A5FA]'
                      }`}
                    />
                    <span className="truncate font-medium text-[#18181B] dark:text-[#FAFAFA]">
                      {status === 'floor-blocked'
                        ? `Nâng cấp v${latestVer ?? 'mới'}`
                        : status === 'error'
                          ? 'Lỗi cập nhật'
                          : `Cập nhật v${latestVer ?? 'mới'}`}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[10.5px] text-[#71717A] dark:text-zinc-400">
                    v{currentVer}
                  </span>
                </>
              ) : (
                <>
                  <span className="flex min-w-0 items-center gap-1.5 text-[#71717A] dark:text-zinc-400">
                    <span className="truncate font-mono">v{currentVer}</span>
                    {channel === 'beta' ? (
                      <span className="rounded border border-[#3B82F6]/35 px-1 text-[9.5px] font-semibold leading-tight text-[#3B82F6] dark:text-[#60A5FA]">
                        BETA
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 truncate text-[10.5px] text-[#9CA3AF] dark:text-zinc-500">
                    {status === 'checking' ? 'Đang kiểm tra...' : 'Bản quyền'}
                  </span>
                </>
              )}
            </button>
          )
        })()}
      </div>

      <NotificationInboxPanel
        open={notifOpen}
        anchorLeft={notifAnchorLeft}
        panelRef={notifPanelRef}
        notifications={notifications}
        unreadCount={unreadNotifications}
        dndState={dndState}
        syncNowBusy={syncNowBusy}
        relativeNow={relativeNow}
        onClose={() => setNotifOpen(false)}
        onSyncNow={() => void handleSyncNowClick()}
        onToggleDnd={toggleDnd}
        onOpenNotification={onOpenNotification}
        onMarkAllRead={onMarkAllNotificationsRead}
        onClearAll={onClearNotifications}
        onOpenSettings={() => onView('settings')}
      />

      {collapsed && tooltip
        ? createPortal(
            <div
              role="tooltip"
              style={{ top: tooltip.top, left: tooltip.left }}
              className="pointer-events-none fixed z-50 -translate-y-1/2 whitespace-nowrap rounded-md bg-[#111111] px-2.5 py-1 text-[11.5px] font-medium text-white shadow-sm"
            >
              {tooltip.label}
            </div>,
            document.body,
          )
        : null}
    </aside>
  )
}
