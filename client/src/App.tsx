import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { AlertTriangle, Archive, Bell, Copy, ExternalLink, GitCompareArrows, ListTree, Loader2, Pause, Play, RefreshCw, X } from 'lucide-react'
import {
  ackNoteReminder,
  clearJiraNotifications,
  errorText,
  getAboutInfo,
  getDailyPlan,
  getDoneTasksAudit,
  getGoogleBridgeConfig,
  getHealth,
  getJiraNotifications,
  getLastGitConflicts,
  getLeaderBoard,
  getLeaderCapabilities,
  getMcpConfig,
  getMyTasks,
  getSchedulerStatus,
  getSetupStatus,
  getSprintReport,
  getStgFreezeStatus,
  getTaskContext,
  getTimers,
  getWorkflowPolicy,
  listWipSnapshots,
  markAllJiraNotificationsRead,
  markJiraNotificationRead,
  postTimer,
  snoozeNoteReminder,
  triggerJiraSync,
} from './api/client'
import { AboutModal } from './components/AboutModal'
import { ApiTestPanel } from './components/ApiTestPanel'
import { AppLayout } from './components/AppLayout'
import { AutoConfigDrawer } from './components/AutoConfigDrawer'
import { AutoConfigSettingsPage } from './components/AutoConfigSettingsPage'
import { CommandPalette } from './components/CommandPalette'
import { ConflictCheckModal } from './components/ConflictCheckModal'
import { ContextSwitchModal } from './components/ContextSwitchModal'
import { DailyLogworkPage, todayIso } from './components/DailyLogworkPage'
import { DailyReportPage } from './components/DailyReportPage'
import { DeliveryRadarPage } from './components/DeliveryRadarPage'
import { DevNotesPage } from './components/DevNotesPage'
import { FloatingNoteAssistant } from './components/FloatingNoteAssistant'
import { GitResultModal } from './components/GitResultModal'
import { LeaderBoardPage } from './components/LeaderBoardPage'
import { LiveSyncBanner } from './components/LiveSyncBanner'
import { OverviewPage } from './components/OverviewPage'
import { PinnedNotesStrip } from './components/PinnedNotesStrip'
import { ReleaseHubPage } from './components/ReleaseHubPage'
import { GoogleBridgePage } from './pages/GoogleBridgePage'
import { OrchestratorHubPage } from './pages/OrchestratorHubPage'
import { ReportSprintPage } from './components/ReportSprintPage'
import { ShutdownCheckModal } from './components/ShutdownCheckModal'
import { Sidebar, type AppView } from './components/Sidebar'
import { SlidingTabs } from './components/SlidingTabs'
import { StatusBadge } from './components/StatusBadge'
import { StorageGuardScreen } from './components/StorageGuardScreen'
import { TaskAuditPanel } from './components/TaskAuditPanel'
import { TaskInbox, type InboxMode } from './components/TaskInbox'
import { TaskNotesBox } from './components/TaskNotesBox'
import { TaskPackBuilder } from './components/TaskPackBuilder'
import { UpdateChangelogModal } from './components/UpdateChangelogModal'
import { UsBreakdownPanel } from './components/UsBreakdownPanel'
import { WelcomeOnboardingView } from './components/WelcomeOnboardingView'
import { WorklogPanel } from './components/WorklogPanel'
import { BANNER_PRIORITY, bannerChipLabel, selectBanners } from './banner-budget'
import { NotesProvider, useNotesContext } from './contexts/NotesContext'
import { useDesktopBridge } from './hooks/useDesktopBridge'
import { useJiraLiveSync } from './hooks/useJiraLiveSync'
import { usePipelineSummary } from './hooks/usePipelineRadar'
import { triggerReasonText } from './jira-sync-settings'
import { SILENT_REFRESH_DEBOUNCE_MS, computeOpenIssueBanner, createRefreshCoalescer, mergeSilentInbox, type OpenIssueBanner } from './live-sync'
import {
  applyMarkAllReadLocal,
  applyMarkReadLocal,
  buildLiveNotificationAlert,
  countUnreadNotifications,
  formatAppDocumentTitle,
  notificationEventVisual,
  type LiveNotificationAlert,
} from './notification-inbox'
import { isTypingTarget } from './notes'
import { canShowSubtaskBreakdownTab, issueTypeMeta, jiraStatusTone, subtaskBreakdownTabLabel } from './semantic'
import { primaryAction } from './task-priority'
import type { AppAboutInfo, AuditRange, BranchResult, BranchType, ConflictCheckResponse, CurrentJiraUser, EffectiveStgFreezeState, HealthResponse, JiraNotificationItem, JiraSyncEventsPayload, LeaderCapabilities, SchedulerStatus, SetupStatus, TaskAuditDetail, TaskAuditSummary, TaskContext, TaskSummary, TimerView, WipSnapshot } from './types'

type Toast = { message: string; tone: 'ok' | 'err' }
type GitModal = {
  specPath: string | null
  kickoffPath: string | null
  kickoff: string
  results: BranchResult[]
}

function AppContent() {
  const {
    noteCounts,
    notesTick,
    bumpNotes,
    refreshNotes,
    setSelectedNoteId,
    triggerOpenAssistant,
  } = useNotesContext()
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [healthLoading, setHealthLoading] = useState(false)
  const [healthError, setHealthError] = useState<string | null>(null)
  const [issues, setIssues] = useState<TaskSummary[]>([])
  const [inboxLoading, setInboxLoading] = useState(false)
  const [inboxError, setInboxError] = useState<string | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [context, setContext] = useState<TaskContext | null>(null)
  const [contextLoading, setContextLoading] = useState(false)
  const [toast, setToast] = useState<Toast | null>(null)
  const [gitModal, setGitModal] = useState<GitModal | null>(null)
  const [pane, setPane] = useState<'audit' | 'breakdown' | 'pack' | 'api' | 'log'>('pack')
  const [inboxMode, setInboxMode] = useState<InboxMode>('active')
  const [doneRange, setDoneRange] = useState<AuditRange>('7d')
  const [doneItems, setDoneItems] = useState<TaskAuditSummary[]>([])
  const [doneLoading, setDoneLoading] = useState(false)
  const [doneError, setDoneError] = useState<string | null>(null)
  const [apiPreferredEnv, setApiPreferredEnv] = useState<'local' | 'staging' | null>(null)
  const [reopenBranchType, setReopenBranchType] = useState<BranchType | null>(null)
  const [timers, setTimers] = useState<TimerView[]>([])
  const [view, setView] = useState<AppView>('overview')
  const [dailySeed, setDailySeed] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [sprintRemaining, setSprintRemaining] = useState<number | null>(null)
  const [dailyProgress, setDailyProgress] = useState<{ loggedSeconds: number; targetSeconds: number } | null>(null)
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null)
  const [notifyPermission, setNotifyPermission] = useState<NotificationPermission | 'unsupported'>('default')
  const [exportToken, setExportToken] = useState(0)
  const [packBusy, setPackBusy] = useState(false)
  const [reportCopyTick, setReportCopyTick] = useState(0)
  const [injectedWorklogNote, setInjectedWorklogNote] = useState<{
    issueKey: string
    text: string
    target: 'worklog' | 'qa'
    nonce: number
  } | null>(null)
  const [shutdownTick, setShutdownTick] = useState(0)
  const [shutdownOpen, setShutdownOpen] = useState(false)
  const [contextSwitchOpen, setContextSwitchOpen] = useState(false)
  const [contextSwitchTab, setContextSwitchTab] = useState<'save' | 'restore'>('save')
  const [wipSnapshots, setWipSnapshots] = useState<WipSnapshot[]>([])
  const [conflictOpen, setConflictOpen] = useState(false)
  const [lastConflicts, setLastConflicts] = useState<ConflictCheckResponse | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [autoConfigOpen, setAutoConfigOpen] = useState(false)
  const [connectSignal, setConnectSignal] = useState(0)
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null)
  const [setupChecking, setSetupChecking] = useState(true)
  const [aboutInfo, setAboutInfo] = useState<AppAboutInfo | null>(null)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [welcomeOpen, setWelcomeOpen] = useState(false)
  const [welcomeInitialPhase, setWelcomeInitialPhase] = useState<'intro' | 'wizard'>('intro')
  const [syncBanner, setSyncBanner] = useState<OpenIssueBanner | null>(null)
  const [syncBannerReloading, setSyncBannerReloading] = useState(false)
  const [jiraNotifications, setJiraNotifications] = useState<JiraNotificationItem[]>([])
  const [leaderCapabilities, setLeaderCapabilities] = useState<LeaderCapabilities | null>(null)
  const [leaderTriageCount, setLeaderTriageCount] = useState<number | null>(null)
  const [workflowEnabled, setWorkflowEnabled] = useState(false)
  const [googleHubEnabled, setGoogleHubEnabled] = useState(false)
  const [agentLoopEnabled, setAgentLoopEnabled] = useState(false)
  const { summary: pipelineSummary } = usePipelineSummary(workflowEnabled)
  const [stgFreeze, setStgFreeze] = useState<EffectiveStgFreezeState | null>(null)
  const [releaseHubTab, setReleaseHubTab] = useState<'release-pack' | 'hotfix'>('release-pack')
  const jiraUnreadCount = useMemo(() => countUnreadNotifications(jiraNotifications), [jiraNotifications])
  const [openNotifSignal, setOpenNotifSignal] = useState(0)
  const [liveAlert, setLiveAlert] = useState<LiveNotificationAlert | null>(null)
  const liveAlertTimerRef = useRef<number | null>(null)
  const [auditReloadNonce, setAuditReloadNonce] = useState(0)
  // Chip "+N nhắc nhở": mở rộng để xem các banner đang bị gom (chỉ trong phiên hiện tại).
  const [bannersExpanded, setBannersExpanded] = useState(false)
  // openTask được khai báo phía dưới; ref giúp deep-link từ Windows Notification luôn gọi bản mới nhất.
  const openTaskRef = useRef<(key: string) => void>(() => undefined)
  const desktop = useDesktopBridge({
    onQuickNote: triggerOpenAssistant,
    onOpenIssue: (issueKey) => openTaskRef.current(issueKey),
    onNotesChanged: () => {
      void refreshNotes()
    },
  })
  const desktopRef = useRef(desktop)
  desktopRef.current = desktop
  const prevNotesTickRef = useRef(notesTick)
  useEffect(() => {
    if (notesTick !== prevNotesTickRef.current) {
      prevNotesTickRef.current = notesTick
      void desktopRef.current.notifyNotesChanged()
    }
  }, [notesTick])
  const consumedExports = useRef(new Set<number>())
  const exportLock = useRef(false)
  const toastTimerRef = useRef<number | null>(null)
  const openTaskSeqRef = useRef(0)
  const contextCacheRef = useRef<Map<string, TaskContext>>(new Map())
  const contextKeyRef = useRef<string | null>(null)
  contextKeyRef.current = context?.issue.key ?? null
  // Task đang mở trong pane chi tiết (pane Soát nhanh dùng selectedKey, các pane khác dùng context).
  const openIssueKey = pane === 'audit' && selectedKey ? selectedKey : context?.issue.key ?? null
  const openIssueKeyRef = useRef<string | null>(openIssueKey)
  openIssueKeyRef.current = openIssueKey
  const doneRangeRef = useRef(doneRange)
  doneRangeRef.current = doneRange

  useEffect(() => {
    document.title = formatAppDocumentTitle(jiraUnreadCount)
  }, [jiraUnreadCount])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current)
      }
      if (liveAlertTimerRef.current !== null) {
        window.clearTimeout(liveAlertTimerRef.current)
      }
    }
  }, [])

  const consumeExport = useCallback((token: number) => {
    if (token <= 0 || consumedExports.current.has(token)) return false
    consumedExports.current.add(token)
    return true
  }, [])

  const onExportSettled = useCallback(() => {
    exportLock.current = false
    setPackBusy(false)
  }, [])

  const requestPackExport = useCallback(() => {
    if (exportLock.current) return
    exportLock.current = true
    setPackBusy(true)
    setPane('pack')
    setExportToken((current) => current + 1)
  }, [])

  const notify = useCallback((message: string, tone: 'ok' | 'err') => {
    setToast({ message, tone })
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null
      setToast(null)
    }, 4000)
  }, [])

  const copyText = useCallback(
    async (text: string, successMessage = 'Đã copy vào clipboard') => {
      if (!text.trim()) {
        notify('Không có nội dung để copy', 'err')
        return
      }
      try {
        await navigator.clipboard.writeText(text)
        notify(successMessage, 'ok')
      } catch {
        notify('Không copy được clipboard', 'err')
      }
    },
    [notify],
  )

  const refreshHealth = useCallback(async () => {
    setHealthLoading(true)
    setHealthError(null)
    try {
      setHealth(await getHealth())
    } catch (error) {
      setHealthError(errorText(error))
    } finally {
      setHealthLoading(false)
    }
  }, [])

  const refreshInbox = useCallback(async () => {
    setInboxLoading(true)
    setInboxError(null)
    try {
      setIssues((await getMyTasks()).issues)
    } catch (error) {
      setInboxError(errorText(error))
    } finally {
      setInboxLoading(false)
    }
  }, [])

  // Làm mới ngầm khi Jira Live Sync báo thay đổi: không bật loading, không xoá danh sách, bỏ qua lỗi tạm thời.
  const refreshInboxSilently = useCallback(async () => {
    try {
      const next = (await getMyTasks()).issues
      setIssues((current) => mergeSilentInbox(current, next, contextKeyRef.current))
      setInboxError(null)
    } catch {
      // Giữ danh sách hiện tại.
    }
  }, [])

  const refreshDoneAuditSilently = useCallback(async (range: AuditRange) => {
    try {
      const res = await getDoneTasksAudit(range)
      if (doneRangeRef.current === range) setDoneItems(res.items)
    } catch {
      // Giữ danh sách hiện tại.
    }
  }, [])

  const refreshDoneAudit = useCallback(async (range: AuditRange) => {
    setDoneLoading(true)
    setDoneError(null)
    try {
      const res = await getDoneTasksAudit(range)
      setDoneItems(res.items)
    } catch (error) {
      setDoneError(errorText(error))
    } finally {
      setDoneLoading(false)
    }
  }, [])

  useEffect(() => {
    if (inboxMode !== 'done' || !health?.jira.ok) return
    void refreshDoneAudit(doneRange)
  }, [inboxMode, doneRange, health?.jira.ok, refreshDoneAudit])

  const handleAuditUpdated = useCallback((detail: TaskAuditDetail) => {
    setDoneItems((current) =>
      current.map((item) =>
        item.key === detail.key
          ? {
              ...item,
              statusName: detail.statusName,
              statusCategory: detail.statusCategory,
              timeSpentSeconds: detail.timeSpentSeconds,
              originalEstimateSeconds: detail.originalEstimateSeconds,
              checks: detail.checks,
            }
          : item,
      ),
    )
  }, [])

  const openTask = useCallback(
    async (key: string, options?: { forAudit?: boolean }) => {
      const reqId = ++openTaskSeqRef.current
      setView('workspace')
      setSelectedKey(key)
      setApiPreferredEnv(null)
      setReopenBranchType(null)
      if (options?.forAudit) {
        setPane('audit')
      } else {
        setInboxMode('active')
        setPane((current) => (current === 'audit' ? 'pack' : current))
      }

      const cached = contextCacheRef.current.get(key) ?? null
      setContext(cached)
      if (!options?.forAudit && cached && !canShowSubtaskBreakdownTab(cached.issue.issueType, cached.issue.subtask)) {
        setPane((current) => (current === 'breakdown' ? 'pack' : current))
      }
      setContextLoading(!cached)

      try {
        const data = await getTaskContext(key)
        contextCacheRef.current.set(key, data)
        contextCacheRef.current.set(data.issue.key, data)
        if (openTaskSeqRef.current !== reqId) return
        setContext(data)
        if (!options?.forAudit) {
          const canBreakdown = canShowSubtaskBreakdownTab(data.issue.issueType, data.issue.subtask)
          setPane((current) => (current === 'breakdown' && !canBreakdown ? 'pack' : current))
          setIssues((current) => (current.some((issue) => issue.key === data.issue.key) ? current : [data.issue, ...current]))
        }
      } catch (error) {
        if (openTaskSeqRef.current !== reqId) return
        if (!cached) {
          notify(errorText(error), 'err')
        }
      } finally {
        if (openTaskSeqRef.current === reqId) {
          setContextLoading(false)
        }
      }
    },
    [notify],
  )
  openTaskRef.current = (key) => void openTask(key)

  // Tải lại ngầm context của task đang mở (vd. sau khi thêm/xoá repo) mà không đổi pane hay báo loading toàn màn.
  // Trả `true` khi đã áp context mới cho đúng task đang mở.
  const refreshOpenContext = useCallback(async (): Promise<boolean> => {
    const key = contextKeyRef.current
    if (!key) return false
    // Không tăng openTaskSeqRef để khỏi huỷ một openTask đang chạy; chỉ bỏ kết quả nếu user đã mở task khác.
    const seqAtStart = openTaskSeqRef.current
    try {
      const data = await getTaskContext(key)
      contextCacheRef.current.set(key, data)
      contextCacheRef.current.set(data.issue.key, data)
      if (openTaskSeqRef.current !== seqAtStart) return false
      setContext((current) => (current?.issue.key === data.issue.key ? data : current))
      return contextKeyRef.current === data.issue.key
    } catch {
      // Giữ context cũ nếu Jira tạm thời lỗi.
      return false
    }
  }, [])

  const refreshTimers = useCallback(async () => {
    try {
      setTimers((await getTimers()).timers)
    } catch {
      // Giữ snapshot timer gần nhất nếu file local chưa đọc được.
    }
  }, [])

  const timersByKey = useMemo(() => {
    const map: Record<string, TimerView> = {}
    for (const timer of timers) map[timer.key] = timer
    return map
  }, [timers])

  const [timerNow, setTimerNow] = useState(() => Date.now())
  const [headerTimerBusy, setHeaderTimerBusy] = useState(false)
  const [refreshingContext, setRefreshingContext] = useState(false)

  const activeHeaderTimer = context ? (timersByKey[context.issue.key] ?? null) : null
  useEffect(() => {
    if (!activeHeaderTimer?.runningSince) return
    const id = window.setInterval(() => setTimerNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [activeHeaderTimer?.runningSince])

  const toggleHeaderTimer = useCallback(async () => {
    if (!context || headerTimerBusy) return
    const key = context.issue.key
    const running = Boolean(timersByKey[key]?.running)
    setHeaderTimerBusy(true)
    try {
      await postTimer(key, running ? 'pause' : 'start')
      await refreshTimers()
    } catch (error) {
      notify(errorText(error), 'err')
    } finally {
      setHeaderTimerBusy(false)
    }
  }, [context, headerTimerBusy, timersByKey, refreshTimers, notify])

  const currentUser = useMemo<CurrentJiraUser | null>(() => {
    if (!health?.jira.ok) return null
    return { name: health.jira.name, displayName: health.jira.displayName, emailAddress: health.jira.emailAddress }
  }, [health])

  const refreshScheduler = useCallback(async () => {
    try {
      setScheduler(await getSchedulerStatus())
    } catch {
      // Giữ trạng thái scheduler gần nhất nếu API chưa sẵn sàng.
    }
  }, [])

  const refreshDailyBadge = useCallback(async () => {
    try {
      const plan = await getDailyPlan(todayIso())
      setDailyProgress({ loggedSeconds: plan.alreadyLoggedSeconds, targetSeconds: plan.targetSeconds })
    } catch {
      // Badge hôm nay chỉ hiện khi Jira đọc được.
    }
  }, [])

  const refreshSprintBadge = useCallback(async () => {
    try {
      setSprintRemaining((await getSprintReport()).remainingTasks)
    } catch {
      // Badge sprint chỉ hiện khi Jira đọc được.
    }
  }, [])

  const refreshLeaderMeta = useCallback(async () => {
    try {
      const caps = await getLeaderCapabilities()
      setLeaderCapabilities(caps)
      if (!caps.effectiveEnabled) {
        setLeaderTriageCount(null)
        return
      }
      try {
        const board = await getLeaderBoard()
        setLeaderCapabilities(board.capabilities)
        setLeaderTriageCount(board.needsLeaderActionCount ?? board.triageQueue.length)
      } catch {
        // Giữ badge triage gần nhất nếu JQL tạm lỗi.
      }
    } catch {
      // Bỏ qua nếu chưa cấu hình Jira PAT hoặc server đang khởi động.
    }
  }, [])

  const refreshWorkflowPolicyMeta = useCallback(async () => {
    try {
      const res = await getWorkflowPolicy()
      const enabled = Boolean(res.policy.enabled)
      setWorkflowEnabled(enabled)
      setView((current) => (!enabled && current === 'release' ? 'overview' : current))
      if (enabled) {
        const freeze = await getStgFreezeStatus().catch(() => null)
        if (freeze) setStgFreeze(freeze)
      } else {
        setStgFreeze(null)
      }
      const gRes = await getGoogleBridgeConfig().catch(() => null)
      if (gRes) {
        const gActive = Boolean(gRes.config.enabled && gRes.providerBinding.provider === 'google_workspace')
        setGoogleHubEnabled(gActive)
        setView((current) => (!gActive && current === 'google-hub' ? 'overview' : current))
      }
      const mcpRes = await getMcpConfig().catch(() => null)
      if (mcpRes) {
        const mActive = Boolean(mcpRes.enabled)
        setAgentLoopEnabled(mActive)
        setView((current) => (!mActive && current === 'agent-loop' ? 'overview' : current))
      }
    } catch {
      // Bỏ qua nếu server chưa khởi động xong.
    }
  }, [])

  const handleLeaderCapabilitiesChanged = useCallback(
    (caps: LeaderCapabilities) => {
      setLeaderCapabilities(caps)
      if (caps.effectiveEnabled) {
        void getLeaderBoard()
          .then((board) => setLeaderTriageCount(board.needsLeaderActionCount ?? board.triageQueue.length))
          .catch(() => undefined)
      } else {
        setLeaderTriageCount(null)
      }
    },
    [],
  )

  const handleLeaderBoardLoaded = useCallback(
    ({ capabilities, triageCount, actionCount }: { capabilities: LeaderCapabilities; triageCount: number; actionCount: number }) => {
      setLeaderCapabilities(capabilities)
      setLeaderTriageCount(actionCount ?? triageCount)
    },
    [],
  )

  // Gộp nhiều payload sync liên tiếp thành một lần làm mới ngầm inbox + badge sidebar.
  const runSilentRefreshRef = useRef<() => void>(() => undefined)
  runSilentRefreshRef.current = () => {
    void refreshInboxSilently()
    void refreshSprintBadge()
    void refreshDailyBadge()
    void refreshLeaderMeta()
    void refreshWorkflowPolicyMeta()
    if (inboxMode === 'done' && health?.jira.ok) void refreshDoneAuditSilently(doneRange)
  }
  const silentRefreshRef = useRef<ReturnType<typeof createRefreshCoalescer> | null>(null)
  useEffect(() => {
    const coalescer = createRefreshCoalescer(
      {
        setTimeout: (callback, ms) => window.setTimeout(callback, ms),
        clearTimeout: (handle) => window.clearTimeout(handle as number),
      },
      SILENT_REFRESH_DEBOUNCE_MS,
      () => runSilentRefreshRef.current(),
    )
    silentRefreshRef.current = coalescer
    return () => {
      coalescer.cancel()
      if (silentRefreshRef.current === coalescer) silentRefreshRef.current = null
    }
  }, [])

  const refreshJiraNotifications = useCallback(async () => {
    try {
      const data = await getJiraNotifications()
      setJiraNotifications(data.items)
    } catch {
      // Giữ danh sách gần nhất nếu server tạm bận.
    }
  }, [])

  const handleOpenNotification = useCallback(
    (item: JiraNotificationItem) => {
      if (!item.read) {
        setJiraNotifications((current) => applyMarkReadLocal(current, item.id))
        void markJiraNotificationRead(item.id)
          .then((data) => {
            setJiraNotifications(data.items)
          })
          .catch(() => {
            void refreshJiraNotifications()
          })
      }
      void openTask(item.issueKey)
    },
    [openTask, refreshJiraNotifications],
  )

  const handleMarkAllNotificationsRead = useCallback(() => {
    setJiraNotifications((current) => applyMarkAllReadLocal(current))
    void markAllJiraNotificationsRead()
      .then((data) => {
        setJiraNotifications(data.items)
      })
      .catch((error) => {
        notify(errorText(error), 'err')
        void refreshJiraNotifications()
      })
  }, [notify, refreshJiraNotifications])

  const handleClearNotifications = useCallback(() => {
    void clearJiraNotifications()
      .then((data) => {
        setJiraNotifications(data.items)
      })
      .catch((error) => {
        notify(errorText(error), 'err')
      })
  }, [notify])

  const handleSyncJiraNow = useCallback(async () => {
    try {
      const result = await triggerJiraSync()
      notify(triggerReasonText(result), result.accepted ? 'ok' : 'err')
      void refreshJiraNotifications()
    } catch (error) {
      notify(errorText(error), 'err')
    }
  }, [notify, refreshJiraNotifications])

  const handleSyncEvents = useCallback(
    (payload: JiraSyncEventsPayload) => {
      if (payload.events.length > 0) {
        void refreshJiraNotifications()
        const alert = buildLiveNotificationAlert(payload)
        if (alert) {
          setLiveAlert(alert)
          if (liveAlertTimerRef.current !== null) window.clearTimeout(liveAlertTimerRef.current)
          liveAlertTimerRef.current = window.setTimeout(() => {
            setLiveAlert((current) => (current?.id === alert.id ? null : current))
          }, 7000)
        }
      }
      if (payload.issueKeys.length === 0) return
      // Chỉ hiện banner; tuyệt đối không tự gọi refreshOpenContext để giữ draft đang nhập.
      setSyncBanner((prev) => computeOpenIssueBanner(prev, payload, openIssueKeyRef.current))
      silentRefreshRef.current?.schedule()
    },
    [refreshJiraNotifications],
  )

  useJiraLiveSync({
    onSyncEvents: handleSyncEvents,
    notifyDesktop: desktop.isDesktop ? desktop.notifyJiraSync : undefined,
  })

  // Mở task khác / rời workspace thì bỏ banner của task cũ.
  useEffect(() => {
    setSyncBanner((prev) => computeOpenIssueBanner(prev, null, openIssueKey))
  }, [openIssueKey])

  const reloadFromSyncBanner = useCallback(async () => {
    const banner = syncBanner
    if (!banner || syncBannerReloading) return
    setSyncBannerReloading(true)
    try {
      let ok = false
      if (pane === 'audit' && selectedKey === banner.issueKey) {
        // TaskAuditPanel không giữ draft người dùng; mount lại để tải detail mới.
        setAuditReloadNonce((current) => current + 1)
        ok = true
      }
      if (contextKeyRef.current === banner.issueKey) {
        ok = (await refreshOpenContext()) || ok
      }
      if (ok) {
        // Giữ banner nếu trong lúc tải lại có cập nhật mới hơn.
        setSyncBanner((current) => (current && current.issueKey === banner.issueKey && current.cycleId === banner.cycleId ? null : current))
      } else {
        notify('Chưa tải lại được task từ Jira, thử lại sau', 'err')
      }
    } finally {
      setSyncBannerReloading(false)
    }
  }, [notify, pane, refreshOpenContext, selectedKey, syncBanner, syncBannerReloading])

  const refreshWipSnapshots = useCallback(async () => {
    try {
      const data = await listWipSnapshots()
      setWipSnapshots(data.snapshots.filter((item) => item.status === 'saved'))
    } catch {
      // Giữ danh sách WIP gần nhất.
    }
  }, [])

  const refreshLastConflicts = useCallback(async () => {
    try {
      const data = await getLastGitConflicts()
      if (data.repos.length > 0) setLastConflicts(data)
    } catch {
      // Bỏ qua nếu server chưa có cache conflict.
    }
  }, [])

  const onConfigSaved = useCallback(() => {
    setAutoConfigOpen(false)
    setReloadKey((current) => current + 1)
    void refreshDailyBadge()
    void refreshSprintBadge()
    void refreshScheduler()
    void refreshLeaderMeta()
    void refreshWorkflowPolicyMeta()
  }, [refreshDailyBadge, refreshLeaderMeta, refreshScheduler, refreshSprintBadge, refreshWorkflowPolicyMeta])

  useEffect(() => {
    let cancelled = false
    void getAboutInfo()
      .then((info) => {
        if (!cancelled) setAboutInfo(info)
      })
      .catch(() => {
        // Bỏ qua nếu server chưa sẵn sàng; AboutModal có fallback mặc định.
      })
    void getSetupStatus()
      .then((status) => {
        if (cancelled) return
        setSetupStatus(status)
        if (status.needsOnboarding) {
          setWelcomeInitialPhase('intro')
          setWelcomeOpen(true)
        }
      })
      .catch(() => {
        // Bỏ qua nếu server chưa kịp trả setup status; fallback vào app chính.
      })
      .finally(() => {
        if (!cancelled) setSetupChecking(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    void refreshHealth()
    void refreshInbox()
    void refreshTimers()
    void refreshScheduler()
    void refreshDailyBadge()
    void refreshSprintBadge()
    void refreshWipSnapshots()
    void refreshLastConflicts()
    void refreshJiraNotifications()
    void refreshLeaderMeta()
    void refreshWorkflowPolicyMeta()
    const onPolicyUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ enabled?: boolean }>).detail
      if (typeof detail?.enabled === 'boolean') {
        const nextEnabled = detail.enabled
        setWorkflowEnabled(nextEnabled)
        if (!nextEnabled) {
          setStgFreeze(null)
          setView((current) => (current === 'release' ? 'overview' : current))
        } else {
          void getStgFreezeStatus().then(setStgFreeze).catch(() => undefined)
        }
      } else {
        void refreshWorkflowPolicyMeta()
      }
    }
    const onStgFreezeUpdated = (event: Event) => {
      const detail = (event as CustomEvent<EffectiveStgFreezeState>).detail
      if (detail && typeof detail.active === 'boolean') {
        setStgFreeze(detail)
      } else {
        void getStgFreezeStatus().then(setStgFreeze).catch(() => undefined)
      }
    }
    window.addEventListener('workflow-policy-updated', onPolicyUpdated)
    window.addEventListener('stg-freeze-updated', onStgFreezeUpdated)
    const timersId = window.setInterval(() => void refreshTimers(), 15000)
    const schedulerId = window.setInterval(() => void refreshScheduler(), 30000)
    return () => {
      window.removeEventListener('workflow-policy-updated', onPolicyUpdated)
      window.removeEventListener('stg-freeze-updated', onStgFreezeUpdated)
      window.clearInterval(timersId)
      window.clearInterval(schedulerId)
    }
  }, [refreshHealth, refreshInbox, refreshTimers, refreshScheduler, refreshDailyBadge, refreshSprintBadge, refreshWipSnapshots, refreshLastConflicts, refreshJiraNotifications, refreshLeaderMeta, refreshWorkflowPolicyMeta])

  useEffect(() => {
    if (typeof Notification === 'undefined') {
      setNotifyPermission('unsupported')
      return
    }
    setNotifyPermission(Notification.permission)
  }, [])

  useEffect(() => {
    if (!scheduler?.reminder || !scheduler.today) return
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    const key = `daily-logwork-notified:${scheduler.today}`
    if (sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')
    try {
      new Notification('Daily Logwork', { body: scheduler.message || 'Đã đến giờ kiểm tra logwork.' })
    } catch {
      sessionStorage.removeItem(key)
    }
  }, [scheduler])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.repeat || welcomeOpen || setupChecking) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(true)
        return
      }
      if (event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        if (isTypingTarget(event.target)) return
        if (event.code === 'KeyN') {
          event.preventDefault()
          triggerOpenAssistant()
          return
        }
        if (view === 'workspace' && selectedKey) {
          if (event.key === '1') {
            event.preventDefault()
            setPane('pack')
          } else if (event.key === '2') {
            event.preventDefault()
            setPane('api')
          } else if (event.key === '3') {
            event.preventDefault()
            setPane('log')
          } else if (event.key === '4' && (inboxMode === 'done' || doneItems.some((item) => item.key === selectedKey))) {
            event.preventDefault()
            setPane('audit')
          } else if (
            event.key === '5' &&
            context?.issue.key === selectedKey &&
            canShowSubtaskBreakdownTab(context.issue.issueType, context.issue.subtask)
          ) {
            event.preventDefault()
            setPane('breakdown')
          }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [context, doneItems, inboxMode, selectedKey, setupChecking, triggerOpenAssistant, view, welcomeOpen])

  useEffect(() => {
    const due = scheduler?.dueNotes ?? []
    if (due.length === 0) return
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    const storageKey = 'dev-notes-notified'
    let seen: string[] = []
    try {
      const parsed: unknown = JSON.parse(sessionStorage.getItem(storageKey) || '[]')
      if (Array.isArray(parsed)) seen = parsed.filter((item): item is string => typeof item === 'string')
    } catch {
      seen = []
    }
    const seenSet = new Set(seen)
    let changed = false
    for (const note of due) {
      const token = `${note.id}@${note.remindAt}`
      if (seenSet.has(token)) continue
      try {
        new Notification('Ghi chú', { body: note.title })
        seenSet.add(token)
        changed = true
      } catch {
        // Trình duyệt từ chối thông báo này.
      }
    }
    if (changed) sessionStorage.setItem(storageKey, JSON.stringify([...seenSet]))
  }, [scheduler])

  const openWelcomeFlow = useCallback((phase: 'intro' | 'wizard' = 'intro') => {
    setWelcomeInitialPhase(phase)
    setWelcomeOpen(true)
    void getSetupStatus()
      .then((status) => setSetupStatus(status))
      .catch(() => undefined)
  }, [])

  const handleOnboardingCompleted = useCallback(
    async (nextStatus: SetupStatus, message: string) => {
      setSetupStatus(nextStatus)
      setWelcomeOpen(false)
      setView('overview')
      setReloadKey((current) => current + 1)
      void refreshHealth()
      void refreshOpenContext()
      void refreshInbox()
      void refreshTimers()
      void refreshScheduler()
      void refreshDailyBadge()
      void refreshSprintBadge()
      notify(message, 'ok')
    },
    [notify, refreshDailyBadge, refreshHealth, refreshInbox, refreshOpenContext, refreshScheduler, refreshSprintBadge, refreshTimers],
  )

  const contextKeys = useMemo(() => {
    const seen = new Set<string>()
    const out: string[] = []
    const push = (value: string | null | undefined) => {
      if (!value) return
      const clean = value.trim().toUpperCase()
      if (!clean || seen.has(clean)) return
      seen.add(clean)
      out.push(clean)
    }
    if (view === 'workspace' && selectedKey) push(selectedKey)
    for (const repo of health?.repos ?? []) {
      const matches = repo.branch?.match(/[A-Z][A-Z0-9]+-\d+/gi) ?? []
      for (const match of matches) push(match)
    }
    push(selectedKey)
    return out
  }, [health?.repos, selectedKey, view])

  const activeIssueKey = contextKeys[0] ?? null

  const dueNotes = scheduler?.dueNotes ?? []

  // Ngân sách banner: tối đa 1 banner hệ thống; LiveSync của task đang mở > logwork > ghi chú đến hạn.
  const liveSyncBannerActive = view === 'workspace' && openIssueKey !== null && syncBanner?.issueKey === openIssueKey
  const bannerBudget = selectBanners(
    [
      { id: 'live-sync', priority: BANNER_PRIORITY.liveSync, active: liveSyncBannerActive },
      { id: 'logwork', priority: BANNER_PRIORITY.logwork, active: Boolean(scheduler?.reminder) },
      { id: 'due-notes', priority: BANNER_PRIORITY.dueNotes, active: dueNotes.length > 0 },
    ],
    bannersExpanded,
  )
  const bannerOverflow = bannerBudget.overflowCount
  useEffect(() => {
    // Hết banner bị gom thì thu gọn lại, lần sau có nhiều banner sẽ bắt đầu từ trạng thái gọn.
    if (bannerOverflow === 0) setBannersExpanded(false)
  }, [bannerOverflow])
  const bannerChipText = bannerChipLabel(bannerBudget)
  const bannerChip = bannerChipText ? (
    <button
      type="button"
      className="btn btn-xs btn-soft"
      aria-expanded={bannersExpanded}
      title={bannersExpanded ? 'Thu gọn các nhắc nhở phụ' : 'Hiện các nhắc nhở đang được gom'}
      onClick={() => setBannersExpanded((current) => !current)}
    >
      {bannerChipText}
    </button>
  ) : null

  async function ackDue() {
    await Promise.all(dueNotes.map((note) => ackNoteReminder(note.id).catch(() => null)))
    await refreshScheduler()
  }

  async function snoozeDue(minutes: number) {
    await Promise.all(dueNotes.map((note) => snoozeNoteReminder(note.id, minutes).catch(() => null)))
    await refreshScheduler()
    bumpNotes()
    notify(`Đã hoãn nhắc ${minutes >= 60 ? `${Math.round(minutes / 60)} giờ` : `${minutes} phút`}`, 'ok')
  }

  const activeStorageGuard = aboutInfo?.storageGuard ?? health?.storageGuard ?? null
  if (activeStorageGuard && !activeStorageGuard.ok) {
    return (
      <>
        <StorageGuardScreen guard={activeStorageGuard} about={aboutInfo} desktop={desktop} onNotify={notify} />
        {toast ? (
          <div
            role={toast.tone === 'err' ? 'alert' : 'status'}
            aria-live={toast.tone === 'err' ? 'assertive' : 'polite'}
            className={toast.tone === 'ok' ? 'toast toast-ok' : 'toast toast-err'}
          >
            {toast.message}
          </div>
        ) : null}
      </>
    )
  }

  if (setupChecking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white text-[#71717A]">
        <div className="flex items-center gap-2.5 text-[13px]">
          <img src="/brand/logo-icon-dark.svg" alt="Dev Orchestrator" className="h-6 w-6 opacity-80" />
          <span>Đang chuẩn bị workspace...</span>
        </div>
      </div>
    )
  }

  const fallbackSetup: SetupStatus = {
    needsOnboarding: true,
    onboardingCompleted: false,
    hasJiraPat: Boolean(health?.jira.ok),
    maskedJiraPat: null,
    hasConfluencePat: Boolean(health?.confluence.ok),
    maskedConfluencePat: null,
    allowSelfSignedSsl: true,
    jiraBaseUrl: 'https://jira.example.com',
    confluenceBaseUrl: 'https://confluence.example.com',
    aiTasksRoot: health?.aiTasksRoot.path ?? '~/.dev-orchestrator/tasks',
    defaultBaseBranch: 'origin/staging',
    repos: [],
  }

  if (welcomeOpen) {
    const activeSetup = setupStatus ?? fallbackSetup
    return (
      <WelcomeOnboardingView
        status={activeSetup}
        initialPhase={welcomeInitialPhase}
        onCompleted={handleOnboardingCompleted}
        onExitToApp={activeSetup.hasJiraPat ? () => setWelcomeOpen(false) : undefined}
      />
    )
  }

  const chipInTopSlot = bannerBudget.primaryId === 'logwork' || bannerBudget.primaryId === 'due-notes'
  const topBannerRows: Record<'logwork' | 'due-notes', () => ReactElement> = {
    logwork: () => (
      <div key="logwork" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#ebebeb] bg-white px-4 py-2 text-[12px] text-[#52525B]">
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--badge-warning-dot)]" />
        <span className="min-w-0 flex-1">{scheduler?.message || 'Đã đến giờ logwork.'}</span>
        {view !== 'daily' ? (
          <button type="button" className="btn btn-xs btn-soft" onClick={() => { setDailySeed(null); setView('daily') }}>Mở Daily Logwork</button>
        ) : null}
        {notifyPermission === 'default' ? (
          <button type="button" className="btn btn-xs" onClick={() => { void Notification.requestPermission().then((permission) => setNotifyPermission(permission)) }}>
            Bật thông báo
          </button>
        ) : null}
        {chipInTopSlot && bannerBudget.primaryId === 'logwork' ? bannerChip : null}
      </div>
    ),
    'due-notes': () => (
      <div key="due-notes" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#ebebeb] bg-white px-4 py-2 text-[12px] text-[#52525B]">
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--badge-warning-dot)]" />
        <span className="min-w-0 flex-1">
          Nhắc: {dueNotes.slice(0, 3).map((note) => note.title).join(' · ')}
          {dueNotes.length > 3 ? ` · +${dueNotes.length - 3}` : ''}
        </span>
        <button type="button" className="btn btn-xs btn-soft" onClick={triggerOpenAssistant}>Mở ghi chú</button>
        <button type="button" className="btn btn-xs btn-soft" onClick={() => void snoozeDue(15)}>+15p</button>
        <button type="button" className="btn btn-xs btn-soft" onClick={() => void snoozeDue(60)}>+1h</button>
        <button type="button" className="btn btn-xs" onClick={() => void ackDue()}>Đã xem</button>
        {chipInTopSlot && bannerBudget.primaryId === 'due-notes' ? bannerChip : null}
      </div>
    ),
  }

  // LiveSync (nếu đang hiện) render trong pane chi tiết; slot trên cùng chỉ chứa STG Freeze + nhắc nhở logwork/ghi chú.
  const banners = (
    <>
      {workflowEnabled && stgFreeze?.active ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-4 py-1.5 text-[12px] text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/60 dark:text-rose-100">
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle size={14} className="shrink-0 text-rose-600 dark:text-rose-400" />
            <span className="font-semibold">STG FREEZE ĐANG BẬT</span>
            <span className="truncate text-rose-800 dark:text-rose-200">
              {stgFreeze.activeHotfixKeys.length > 0
                ? `Hotfix ${stgFreeze.activeHotfixKeys.join(', ')}`
                : stgFreeze.reason || 'Khóa thủ công'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setReleaseHubTab('hotfix')
              setView('release')
            }}
            className="btn btn-xs bg-rose-700 text-white hover:bg-rose-800"
          >
            Mở Hotfix Hub
          </button>
        </div>
      ) : null}
      {bannerBudget.visibleIds.map((id) => (id === 'logwork' || id === 'due-notes' ? topBannerRows[id]() : null))}
    </>
  )
  const liveSyncChip = bannerBudget.primaryId === 'live-sync' ? bannerChip : null

  return (
    <>
      <AppLayout
        sidebar={
          <Sidebar
            view={view}
            dailyProgress={dailyProgress}
            sprintRemaining={sprintRemaining}
            leaderEnabled={Boolean(leaderCapabilities?.effectiveEnabled)}
            leaderTriageCount={leaderTriageCount}
            radarNeedsActionCount={pipelineSummary?.needsActionCount ?? null}
            releaseEnabled={workflowEnabled}
            googleHubEnabled={googleHubEnabled}
            agentLoopEnabled={agentLoopEnabled}
            noteCounts={noteCounts}
            savedWipCount={wipSnapshots.length}
            lastConflicts={lastConflicts}
            health={health}
            healthLoading={healthLoading}
            healthError={healthError}
            aboutInfo={aboutInfo}
            hasDesktopUpdate={desktop.hasBadge}
            desktopUpdate={desktop.updateState}
            onRefresh={() => {
              setReloadKey((current) => current + 1)
              void refreshHealth()
              void refreshOpenContext()
              void refreshInbox()
              void refreshTimers()
              void refreshScheduler()
              void refreshDailyBadge()
              void refreshSprintBadge()
              void refreshWipSnapshots()
              void refreshLastConflicts()
              void refreshJiraNotifications()
              void refreshLeaderMeta()
              void refreshWorkflowPolicyMeta()
              bumpNotes()
            }}
            onView={(next) => {
              if (next === 'daily') setDailySeed(null)
              setView(next)
            }}
            onOpenSearch={() => setPaletteOpen(true)}
            onOpenWelcome={() => openWelcomeFlow('intro')}
            onOpenAbout={() => setAboutOpen(true)}
            onOpenUpdateModal={() => desktop.setUpdateModalOpen(true)}
            onOpenContextSwitch={() => {
              setContextSwitchTab(wipSnapshots.length > 0 ? 'restore' : 'save')
              setContextSwitchOpen(true)
            }}
            onOpenConflictCheck={() => setConflictOpen(true)}
            onOpenShutdown={() => setShutdownOpen(true)}
            connectSignal={connectSignal}
            openNotifSignal={openNotifSignal}
            notifications={jiraNotifications}
            unreadNotifications={jiraUnreadCount}
            onOpenNotification={handleOpenNotification}
            onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
            onClearNotifications={handleClearNotifications}
            onSyncJiraNow={handleSyncJiraNow}
          />
        }
        pinned={<PinnedNotesStrip onNotify={notify} onOpen={triggerOpenAssistant} />}
        banner={banners}
      >
        {view === 'overview' ? (
          <OverviewPage
            displayName={health?.jira.displayName ?? null}
            activeIssueKey={activeIssueKey}
            notesTick={notesTick}
            reloadKey={reloadKey}
            reportCopyTick={reportCopyTick}
            shutdownTick={shutdownTick}
            savedWipSnapshots={wipSnapshots}
            scheduler={scheduler}
            healthRepos={health?.repos ?? []}
            versionFloor={aboutInfo?.versionFloor ?? health?.versionFloor ?? null}
            desktopUpdate={desktop.updateState}
            onOpenUpdateModal={() => desktop.setUpdateModalOpen(true)}
            onCheckUpdates={desktop.checkForUpdates}
            onDownloadUpdate={desktop.downloadUpdate}
            onInstallUpdate={desktop.installUpdate}
            onDismissJustUpdated={desktop.dismissJustUpdatedBanner}
            onOpenExternal={desktop.openExternal}
            onNotesChanged={bumpNotes}
            onNotify={notify}
            onNavigate={(next) => {
              if (next === 'daily') setDailySeed(null)
              setView(next)
            }}
            onOpenDailyDate={(date) => {
              setDailySeed(date)
              setView('daily')
            }}
            onOpenNotes={triggerOpenAssistant}
            onOpenNoteInNotebook={(noteId) => {
              setSelectedNoteId(noteId)
              setView('notes')
            }}
            onOpenTask={(key) => void openTask(key)}
            onInjectToWorklog={(payload) => {
              setInjectedWorklogNote({ ...payload, nonce: Date.now() })
              void openTask(payload.issueKey)
              setPane('log')
            }}
            onOpenAutoConfig={() => setAutoConfigOpen(true)}
            onOpenRepos={() => setConnectSignal((current) => current + 1)}
            onOpenContextSwitch={(tab) => {
              setContextSwitchTab(tab)
              setContextSwitchOpen(true)
            }}
            onOpenShutdown={() => setShutdownOpen(true)}
          />
        ) : view === 'notes' ? (
          <DevNotesPage
            activeIssueKey={activeIssueKey}
            onOpenDaily={() => {
              setDailySeed(null)
              setView('daily')
            }}
            onOpenTask={(key) => void openTask(key)}
            onInjectToWorklog={(payload) => {
              setInjectedWorklogNote({ ...payload, nonce: Date.now() })
              void openTask(payload.issueKey)
              setPane('log')
            }}
            onNotify={notify}
          />
        ) : view === 'daily-report' ? (
          <DailyReportPage
            reloadKey={reloadKey}
            onNotify={notify}
            onOpenTask={(key) => {
              setPane('pack')
              setContext((current) => (current?.issue.key === key ? current : null))
              void openTask(key)
            }}
            onCopiedReport={() => setReportCopyTick((current) => current + 1)}
          />
        ) : view === 'daily' ? (
          <DailyLogworkPage
            seedDate={dailySeed}
            reloadKey={reloadKey}
            currentUser={currentUser}
            onNotify={notify}
            onTodayProgress={setDailyProgress}
            onOpenTask={(key) => {
              setPane('log')
              void openTask(key)
            }}
            onJiraChanged={() => {
              void refreshInbox()
              void refreshOpenContext()
              void refreshSprintBadge()
            }}
          />
        ) : view === 'report' ? (
          <ReportSprintPage
            reloadKey={reloadKey}
            onNotify={notify}
            onFillGap={(date) => {
              setDailySeed(date)
              setView('daily')
            }}
            activeKey={selectedKey}
            onOpenTask={(key, nextPane) => {
              setPane(nextPane)
              setContext((current) => (current?.issue.key === key ? current : null))
              void openTask(key)
            }}
            onRemainingTasks={setSprintRemaining}
            onWorklogsChanged={() => void refreshDailyBadge()}
          />
        ) : view === 'leader' ? (
          <LeaderBoardPage
            reloadKey={reloadKey}
            onOpenTask={(key) => {
              setPane('pack')
              setContext((current) => (current?.issue.key === key ? current : null))
              void openTask(key)
            }}
            onOpenSettings={() => {
              try {
                localStorage.setItem('orchestrator-settings-tab', 'leader')
              } catch {
                // Ignore storage errors
              }
              setView('settings')
            }}
            onNotify={notify}
            onBoardLoaded={handleLeaderBoardLoaded}
          />
        ) : view === 'radar' && workflowEnabled ? (
          <DeliveryRadarPage
            enabled={workflowEnabled}
            onOpenTaskAction={(key) => {
              setPane('pack')
              setContext((current) => (current?.issue.key === key ? current : null))
              void openTask(key)
            }}
            onOpenSettings={() => {
              try {
                localStorage.setItem('orchestrator-settings-tab', 'workflow')
              } catch {
                // Ignore storage errors
              }
              setView('settings')
            }}
          />
        ) : view === 'google-hub' && googleHubEnabled ? (
          <GoogleBridgePage
            reloadKey={reloadKey}
            onNotify={notify}
            onOpenSettings={() => {
              try {
                localStorage.setItem('orchestrator-settings-tab', 'google')
              } catch {
                // Ignore storage errors
              }
              setView('settings')
            }}
          />
        ) : view === 'agent-loop' && agentLoopEnabled ? (
          <OrchestratorHubPage
            reloadKey={reloadKey}
            onNotify={notify}
            onPlaybookApproved={(noteId) => {
              void refreshNotes()
              setSelectedNoteId(noteId)
              setView('notes')
            }}
            onOpenSettings={() => {
              try {
                localStorage.setItem('orchestrator-settings-tab', 'mcp')
              } catch {
                // Ignore storage errors
              }
              setView('settings')
            }}
          />
        ) : view === 'release' && workflowEnabled ? (
          <ReleaseHubPage
            reloadKey={reloadKey}
            initialTab={releaseHubTab}
            onOpenTask={(key) => {
              setPane('pack')
              setContext((current) => (current?.issue.key === key ? current : null))
              void openTask(key)
            }}
            onOpenPlaybookNote={(noteId) => {
              void refreshNotes()
              setSelectedNoteId(noteId)
              setView('notes')
            }}
            onOpenSettings={() => {
              try {
                localStorage.setItem('orchestrator-settings-tab', 'workflow')
              } catch {
                // Ignore storage errors
              }
              setView('settings')
            }}
            onJiraChanged={() => {
              void refreshInbox()
              void refreshOpenContext()
              void refreshSprintBadge()
            }}
            onNotify={notify}
          />
        ) : view === 'settings' ? (
          <AutoConfigSettingsPage
            reloadKey={reloadKey}
            desktop={desktop}
            onOpenEditor={() => setAutoConfigOpen(true)}
            onOpenUpdateModal={() => desktop.setUpdateModalOpen(true)}
            onSaved={onConfigSaved}
            onNotify={notify}
            onLeaderCapabilitiesChanged={handleLeaderCapabilitiesChanged}
          />
        ) : (
          <div className="workspace">
            <div className="panel workspace-split">
              <TaskInbox
                mode={inboxMode}
                onModeChange={(nextMode) => {
                  setInboxMode(nextMode)
                  if (nextMode === 'active' && pane === 'audit') setPane('pack')
                }}
                issues={issues}
                loading={inboxLoading}
                error={inboxError}
                doneRange={doneRange}
                onDoneRangeChange={setDoneRange}
                doneItems={doneItems}
                doneLoading={doneLoading}
                doneError={doneError}
                selectedKey={selectedKey}
                timersByKey={timersByKey}
                onSelect={(key) => void openTask(key)}
                onSelectDone={(key) => void openTask(key, { forAudit: true })}
                onOpenKey={(key) => void openTask(key, { forAudit: inboxMode === 'done' })}
                onRefresh={() => {
                  if (inboxMode === 'active') void refreshInbox()
                  else void refreshDoneAudit(doneRange)
                }}
              />
              {pane === 'audit' && selectedKey ? (
                <main className="detail-pane">
                  {syncBanner && syncBanner.issueKey === selectedKey ? (
                    <LiveSyncBanner
                      text={syncBanner.text}
                      reloading={syncBannerReloading}
                      onReload={() => void reloadFromSyncBanner()}
                      onDismiss={() => setSyncBanner(null)}
                      trailing={liveSyncChip}
                    />
                  ) : null}
                  <header className="shrink-0 bg-white dark:bg-zinc-950">
                    <div className="flex min-h-[48px] flex-wrap items-center gap-2 px-4 pt-2.5 pb-1.5">
                      <span className="key" title={selectedKey}>{selectedKey}</span>
                      {(() => {
                        const matchedDone = doneItems.find((item) => item.key === selectedKey)
                        const rawType =
                          context?.issue.key === selectedKey ? context.issue.issueType : matchedDone?.issueType
                        const isSubtask = context?.issue.key === selectedKey ? context.issue.subtask : false
                        const typeMeta = rawType ? issueTypeMeta(rawType, isSubtask) : null
                        const statusText =
                          context?.issue.key === selectedKey ? context.issue.status : matchedDone?.statusName ?? ''
                        const statusCat =
                          context?.issue.key === selectedKey
                            ? context.issue.statusCategory
                            : matchedDone?.statusCategory ?? 'unknown'
                        return (
                          <>
                            {typeMeta ? (
                              <StatusBadge tier={typeMeta.tier} tone={typeMeta.tone} surface="white" title={typeMeta.hint}>
                                {typeMeta.label}
                              </StatusBadge>
                            ) : null}
                            {statusText ? (
                              <StatusBadge tone={jiraStatusTone(statusText, statusCat)} surface="white">
                                {statusText}
                              </StatusBadge>
                            ) : null}
                          </>
                        )
                      })()}
                    </div>
                    <SlidingTabs
                      variant="underline"
                      value="audit"
                      onChange={(next) => setPane(next)}
                      ariaLabel="Chuyển tab chi tiết task"
                      className="px-4"
                      options={[
                        { id: 'audit', label: 'Soát nhanh', title: 'Phím tắt: Alt+4' },
                        { id: 'pack', label: 'Task Pack & Git', title: 'Phím tắt: Alt+1' },
                        { id: 'api', label: 'API Test & Postman', title: 'Phím tắt: Alt+2' },
                        { id: 'log', label: 'Logwork & Handoff', title: 'Phím tắt: Alt+3' },
                      ]}
                    />
                  </header>
                  <TaskAuditPanel
                    key={`${selectedKey}:${auditReloadNonce}`}
                    taskKey={selectedKey}
                    onNotify={notify}
                    onCopy={(text, message) => void copyText(text, message)}
                    onAuditUpdated={handleAuditUpdated}
                    onOpenApiStaging={() => {
                      setApiPreferredEnv('staging')
                      setPane('api')
                    }}
                    onReopenWork={(suggestBugfix) => {
                      setReopenBranchType(suggestBugfix ? 'bugfix' : null)
                      setPane('pack')
                      if (suggestBugfix) {
                        notify('Nhánh cũ đã vào Staging — đã gợi ý sẵn nhánh bugfix để sửa bổ sung an toàn', 'ok')
                      }
                    }}
                  />
                </main>
              ) : context && context.issue.key === selectedKey ? (
                <main className="detail-pane">
                  {syncBanner && syncBanner.issueKey === context.issue.key ? (
                    <LiveSyncBanner
                      text={syncBanner.text}
                      reloading={syncBannerReloading}
                      onReload={() => void reloadFromSyncBanner()}
                      onDismiss={() => setSyncBanner(null)}
                      trailing={liveSyncChip}
                    />
                  ) : null}
                  <header className="shrink-0 bg-white dark:bg-zinc-950">
                    <div className="flex min-h-[48px] flex-wrap items-center gap-2 px-4 pt-2.5 pb-1.5">
                      <a
                        href={context.issue.url}
                        target="_blank"
                        rel="noreferrer"
                        className="key link inline-flex items-center gap-1"
                        title={`Mở ${context.issue.key} trên Jira`}
                      >
                        <span>{context.issue.key}</span>
                        <ExternalLink size={11} strokeWidth={1.5} />
                      </a>
                      <button
                        type="button"
                        onClick={() => void copyText(context.issue.key, `Đã copy ${context.issue.key}`)}
                        className="icon-btn icon-btn-sm"
                        title={`Copy mã ${context.issue.key}`}
                        aria-label={`Copy mã ${context.issue.key}`}
                      >
                        <Copy size={12} strokeWidth={1.5} />
                      </button>
                      {(() => {
                        const typeMeta = issueTypeMeta(context.issue.issueType, context.issue.subtask)
                        return (
                          <StatusBadge
                            tier={typeMeta.tier}
                            tone={typeMeta.tone}
                            surface="white"
                            title={typeMeta.hint}
                          >
                            {typeMeta.label}
                          </StatusBadge>
                        )
                      })()}
                      <StatusBadge
                        tone={jiraStatusTone(context.issue.status, context.issue.statusCategory)}
                        surface="white"
                        title={context.issue.status || undefined}
                      >
                        {context.issue.status || '—'}
                      </StatusBadge>
                      <button
                        type="button"
                        disabled={refreshingContext}
                        onClick={() => {
                          setRefreshingContext(true)
                          void refreshOpenContext()
                            .then((ok) => {
                              if (ok) notify(`Đã làm mới ${context.issue.key}`, 'ok')
                            })
                            .finally(() => setRefreshingContext(false))
                        }}
                        className="icon-btn icon-btn-sm"
                        title="Làm mới thông tin task từ Jira & Git"
                        aria-label="Làm mới thông tin task"
                      >
                        <RefreshCw size={13} strokeWidth={1.5} className={refreshingContext ? 'animate-spin' : ''} />
                      </button>
                      {(() => {
                        const t = activeHeaderTimer
                        const running = Boolean(t?.running)
                        const secs = t
                          ? running && t.runningSince
                            ? Math.max(0, t.elapsedSeconds + (timerNow - t.runningSince) / 1000)
                            : t.elapsedSeconds
                          : 0
                        const total = Math.floor(secs)
                        const hh = Math.floor(total / 3600)
                        const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
                        const ss = String(total % 60).padStart(2, '0')
                        const clock = hh > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`
                        return (
                          <button
                            type="button"
                            disabled={headerTimerBusy}
                            onClick={() => void toggleHeaderTimer()}
                            className={`btn btn-xs tabular-nums ${running ? 'btn-soft' : ''}`}
                            title={running ? 'Tạm dừng timer' : 'Bắt đầu bấm giờ cho task này'}
                          >
                            {running ? <Pause size={12} strokeWidth={1.5} /> : <Play size={12} strokeWidth={1.5} />}
                            <span>{total > 0 || running ? clock : 'Timer'}</span>
                          </button>
                        )
                      })()}
                      <div className="ml-auto flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setConflictOpen(true)}
                          className="btn"
                          title="Giả lập merge-tree chỉ đọc kiểm tra conflict trước khi push"
                        >
                          <GitCompareArrows size={14} strokeWidth={1.5} />
                          <span>Kiểm tra Conflict</span>
                          {(lastConflicts?.summary.conflict ?? 0) > 0 ? (
                            <span className="h-2 w-2 rounded-full bg-[var(--badge-danger-dot)]" aria-hidden="true" />
                          ) : (lastConflicts?.summary.dirtyRisk ?? 0) > 0 || (lastConflicts?.summary.pushDiverged ?? 0) > 0 ? (
                            <span className="h-2 w-2 rounded-full bg-[var(--badge-warning-dot)]" aria-hidden="true" />
                          ) : null}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setContextSwitchTab('save')
                            setContextSwitchOpen(true)
                          }}
                          className="btn"
                          title="Tạm cất nhánh, stash & dừng timer để đổi sang việc gấp"
                        >
                          <Archive size={14} strokeWidth={1.5} />
                          <span>Tạm cất WIP</span>
                        </button>
                        {primaryAction(context.issue.status, context.issue.statusCategory) === 'log' ? (
                          <button type="button" onClick={() => setPane('log')} className={pane === 'log' ? 'btn' : 'btn btn-primary'}>Logwork</button>
                        ) : (
                          <button type="button" onClick={requestPackExport} disabled={packBusy} className="btn btn-primary">
                            {packBusy ? 'Đang ghi...' : 'Xuất Task Pack'}
                          </button>
                        )}
                      </div>
                    </div>
                    <SlidingTabs
                      variant="underline"
                      value={pane}
                      onChange={(next) => setPane(next)}
                      ariaLabel="Chuyển tab chi tiết task"
                      className="px-4"
                      options={[
                        ...(inboxMode === 'done' || doneItems.some((item) => item.key === context.issue.key)
                          ? [{ id: 'audit' as const, label: 'Soát nhanh', title: 'Phím tắt: Alt+4' }]
                          : []),
                        ...(canShowSubtaskBreakdownTab(context.issue.issueType, context.issue.subtask)
                          ? [
                              {
                                id: 'breakdown' as const,
                                label: subtaskBreakdownTabLabel(
                                  context.issue.issueType,
                                  context.subtasks?.length ?? 0,
                                  context.issue.subtask,
                                ),
                                title: 'Phím tắt: Alt+5',
                              },
                            ]
                          : []),
                        { id: 'pack' as const, label: 'Task Pack & Git', title: 'Phím tắt: Alt+1' },
                        { id: 'api' as const, label: 'API Test & Postman', title: 'Phím tắt: Alt+2' },
                        { id: 'log' as const, label: 'Logwork & Handoff', title: 'Phím tắt: Alt+3' },
                      ]}
                    />
                  </header>
                  {issueTypeMeta(context.issue.issueType, context.issue.subtask).isParentContainer &&
                  pane !== 'breakdown' &&
                  pane !== 'log' ? (
                    <div className="mx-4 mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <AlertTriangle size={14} strokeWidth={1.6} className="shrink-0 text-[#D97706] dark:text-amber-400" />
                        <span>
                          <strong>{context.issue.key}</strong> là{' '}
                          <strong>{issueTypeMeta(context.issue.issueType, context.issue.subtask).label}</strong> — nên tách thành{' '}
                          <strong>Sub-task</strong> con để triển khai và logwork chuẩn.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPane('breakdown')}
                        className="btn btn-xs shrink-0"
                      >
                        <ListTree size={12} strokeWidth={1.5} />
                        <span>Phân rã US → Tạo Sub-task</span>
                      </button>
                    </div>
                  ) : null}
                  <TaskNotesBox
                    issueKey={context.issue.key}
                    onNotify={notify}
                    onOpenInNotebook={(noteId) => {
                      setSelectedNoteId(noteId)
                      setView('notes')
                    }}
                  />
                  {pane === 'breakdown' ? (
                    <UsBreakdownPanel
                      key={context.issue.key}
                      context={context}
                      currentUser={currentUser}
                      onNotify={notify}
                      onCopy={(text, message) => void copyText(text, message)}
                      onOpenTask={(key) => {
                        setPane('pack')
                        void openTask(key)
                      }}
                      onSubtasksCreated={() => {
                        void refreshInbox()
                        void refreshOpenContext()
                      }}
                    />
                  ) : pane === 'pack' ? (
                    <TaskPackBuilder
                      key={context.issue.key}
                      context={context}
                      loading={contextLoading}
                      suggestedBranchType={reopenBranchType}
                      exportToken={exportToken}
                      consumeExport={consumeExport}
                      onExportSettled={onExportSettled}
                      healthRepos={health?.repos ?? []}
                      tasksRoot={health?.aiTasksRoot.path ?? '~/.dev-orchestrator/tasks'}
                      onNotify={notify}
                      onCopy={(text, message) => void copyText(text, message)}
                      onGitResult={setGitModal}
                      onJiraMutated={() => {
                        void refreshInbox()
                        void refreshOpenContext()
                      }}
                    />
                  ) : pane === 'api' ? (
                    <ApiTestPanel
                      key={context.issue.key}
                      taskKey={context.issue.key}
                      folderKey={context.folderKey}
                      summary={context.issue.summary}
                      preferredEnvKind={apiPreferredEnv}
                      onNotify={notify}
                      onCopy={(text, message) => void copyText(text, message)}
                    />
                  ) : (
                    <WorklogPanel
                      key={context.issue.key}
                      taskKey={context.issue.key}
                      summary={context.issue.summary}
                      issueUrl={context.issue.url}
                      issueType={context.issue.issueType}
                      subtask={context.issue.subtask}
                      currentUser={currentUser}
                      timer={timersByKey[context.issue.key] ?? null}
                      onNotify={notify}
                      onTimersChange={() => void refreshTimers()}
                      onLogged={() => {
                        void refreshInbox()
                        void refreshOpenContext()
                        void refreshDailyBadge()
                        void refreshSprintBadge()
                      }}
                      onConflictChecked={(res) => setLastConflicts(res)}
                      onOpenConflictModal={() => setConflictOpen(true)}
                      onOpenBreakdown={
                        issueTypeMeta(context.issue.issueType, context.issue.subtask).isParentContainer
                          ? () => setPane('breakdown')
                          : undefined
                      }
                      injectedNote={injectedWorklogNote}
                      submitPrimary={primaryAction(context.issue.status, context.issue.statusCategory) !== 'pack'}
                    />
                  )}
                </main>
              ) : (
                <main className="detail-pane items-center justify-center bg-white p-8">
                  {contextLoading && selectedKey ? (
                    <div className="flex items-center gap-2 text-[13px] text-[#71717a]">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Đang tải {selectedKey}...</span>
                    </div>
                  ) : (
                    <p className="max-w-sm text-center text-[13px] text-[#71717a]">
                      Chọn một task ở cột trái, hoặc nhập ACME-1042 rồi Enter.
                    </p>
                  )}
                </main>
              )}
            </div>
          </div>
        )}
      </AppLayout>
      <GitResultModal
        open={gitModal !== null}
        specPath={gitModal?.specPath ?? null}
        kickoffPath={gitModal?.kickoffPath ?? null}
        kickoff={gitModal?.kickoff ?? ''}
        results={gitModal?.results ?? []}
        onClose={() => setGitModal(null)}
        onCopy={(text, message) => void copyText(text, message)}
      />
      {liveAlert ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3.5 right-4 z-[60] flex w-[340px] max-w-[calc(100vw-32px)] items-start gap-2.5 rounded-[14px] border border-[#EBEBEB] bg-white p-3 text-[#111111] shadow-[0_12px_32px_rgba(17,17,17,0.08)]"
        >
          <span className="relative mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#FEF2F2] text-[#EF4444]">
            <Bell size={14} strokeWidth={1.6} />
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#EF4444] px-1 text-[9.5px] font-semibold leading-none tabular-nums text-white ring-2 ring-white">
              {liveAlert.count > 99 ? '99+' : liveAlert.count}
            </span>
          </span>
          <button
            type="button"
            onClick={() => {
              const target = liveAlert
              setLiveAlert(null)
              if (target.issueKey) {
                const unreadMatch = jiraNotifications.find(
                  (item) => !item.read && item.issueKey.toUpperCase() === target.issueKey?.toUpperCase(),
                )
                if (unreadMatch) {
                  handleOpenNotification(unreadMatch)
                } else {
                  void openTask(target.issueKey)
                }
              } else {
                setOpenNotifSignal((current) => current + 1)
              }
            }}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex items-center gap-1.5">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: notificationEventVisual(liveAlert.type).dotColor }}
                aria-hidden="true"
              />
              <span className="truncate text-[12.5px] font-semibold text-[#111111]">{liveAlert.title}</span>
            </div>
            <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-[#52525B]">{liveAlert.subtitle}</p>
            <span className="mt-1 inline-block text-[11px] font-medium text-[#1D8BF1]">
              {liveAlert.issueKey ? 'Mở task ngay →' : 'Mở hộp thư thông báo →'}
            </span>
          </button>
          <button
            type="button"
            aria-label="Đóng thông báo"
            onClick={() => setLiveAlert(null)}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#71717A] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111]"
          >
            <X size={13} strokeWidth={1.6} />
          </button>
        </div>
      ) : null}
      {toast ? (
        <div
          role={toast.tone === 'err' ? 'alert' : 'status'}
          aria-live={toast.tone === 'err' ? 'assertive' : 'polite'}
          className={toast.tone === 'ok' ? 'toast toast-ok' : 'toast toast-err'}
        >
          {toast.message}
        </div>
      ) : null}
      <FloatingNoteAssistant
        dueNotes={dueNotes}
        activeIssueKey={activeIssueKey}
        contextKeys={contextKeys}
        onRemindersAcked={() => void refreshScheduler()}
        onWorklogQueued={() => setReloadKey((current) => current + 1)}
        onOpenFullNotes={(noteId) => {
          if (noteId) setSelectedNoteId(noteId)
          setView('notes')
        }}
        onOpenTask={(key) => void openTask(key)}
        onInjectToWorklog={(payload) => {
          setInjectedWorklogNote({ ...payload, nonce: Date.now() })
          void openTask(payload.issueKey)
          setPane('log')
        }}
        onNotify={notify}
      />
      <CommandPalette
        open={paletteOpen}
        issues={issues}
        leaderEnabled={Boolean(leaderCapabilities?.effectiveEnabled)}
        releaseEnabled={workflowEnabled}
        googleHubEnabled={googleHubEnabled}
        agentLoopEnabled={agentLoopEnabled}
        onClose={() => setPaletteOpen(false)}
        onNavigate={(next) => {
          if (next === 'daily') setDailySeed(null)
          setView(next)
        }}
        onOpenTask={(key) => void openTask(key)}
        onOpenNote={(noteId) => {
          setSelectedNoteId(noteId)
          setView('notes')
        }}
        onOpenContextSwitch={() => {
          setContextSwitchTab(wipSnapshots.length > 0 ? 'restore' : 'save')
          setContextSwitchOpen(true)
        }}
        onOpenConflictCheck={() => setConflictOpen(true)}
        onOpenShutdown={() => setShutdownOpen(true)}
      />
      <ConflictCheckModal
        open={conflictOpen}
        initialData={lastConflicts}
        onClose={() => setConflictOpen(false)}
        onChecked={(res) => {
          setLastConflicts(res)
          void refreshHealth()
        }}
        onNotify={notify}
      />
      <ContextSwitchModal
        open={contextSwitchOpen}
        initialTab={contextSwitchTab}
        activeIssueKey={activeIssueKey}
        onClose={() => setContextSwitchOpen(false)}
        onChanged={() => {
          void refreshHealth()
          void refreshTimers()
          void refreshWipSnapshots()
          bumpNotes()
        }}
        onRestoredTask={(key) => void openTask(key)}
        onNotify={notify}
      />
      <ShutdownCheckModal
        open={shutdownOpen}
        activeIssueKey={activeIssueKey}
        onClose={() => setShutdownOpen(false)}
        onOpenDaily={() => {
          setDailySeed(null)
          setView('daily')
        }}
        onOpenConflictModal={() => setConflictOpen(true)}
        onConflictChecked={(res) => setLastConflicts(res)}
        onFixed={() => {
          void refreshTimers()
          void refreshHealth()
          void refreshWipSnapshots()
          void refreshScheduler()
          bumpNotes()
        }}
        onCompleted={() => {
          setShutdownTick((current) => current + 1)
          void refreshTimers()
          void refreshHealth()
          void refreshWipSnapshots()
          void refreshScheduler()
          bumpNotes()
        }}
        onNotify={notify}
      />
      {autoConfigOpen ? (
        <AutoConfigDrawer
          onClose={() => setAutoConfigOpen(false)}
          onSaved={onConfigSaved}
          onNotify={notify}
        />
      ) : null}
      <AboutModal
        open={aboutOpen}
        info={aboutInfo}
        desktop={desktop}
        onClose={() => setAboutOpen(false)}
        onNotify={notify}
      />
      <UpdateChangelogModal
        open={desktop.updateModalOpen}
        state={desktop.updateState}
        onClose={() => desktop.setUpdateModalOpen(false)}
        onCheck={desktop.checkForUpdates}
        onDownload={desktop.downloadUpdate}
        onInstall={desktop.installUpdate}
        onInstallLater={desktop.installLaterOnQuit}
        onOpenExternal={desktop.openExternal}
        onNotify={notify}
      />
    </>
  )
}

export function App() {
  return (
    <NotesProvider>
      <AppContent />
    </NotesProvider>
  )
}
