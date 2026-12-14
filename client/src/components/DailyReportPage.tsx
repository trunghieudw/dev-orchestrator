import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardList,
  Copy,
  ExternalLink,
  GitCommitHorizontal,
  Link2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
} from 'lucide-react'
import {
  formatConfluenceColumnHtml,
  formatConfluenceColumnUrls,
  formatConfluenceItemUrlLine,
  formatMorningStandupText,
  shortDayLabel,
  withReporterPrefix,
  type ReportFormatItem,
} from '../../../server/src/utils/daily-report-format'
import {
  errorText,
  getDailyReport,
  pickAndStartDailyReportIssue,
  saveDailyReportConfig,
  saveDailyReportDraft,
} from '../api/client'
import { useNotesContext } from '../contexts/NotesContext'
import { formatHoursMinutes, showInTodayDrawer } from '../notes'
import { jiraStatusTone, priorityTone } from '../semantic'
import { toSafeHttpUrl } from '../utils/safe-url'
import type {
  DailyReportConfig,
  DailyReportDraft,
  JiraTransition,
  MorningReportResponse,
  TriageReportItem,
  YesterdayReportItem,
} from '../types'
import { todayIso } from './DailyLogworkPage'
import { DatePicker } from './DatePicker'
import { StatusBadge } from './StatusBadge'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onOpenTask: (key: string) => void
  onCopiedReport: (reportDate: string) => void
}

export function dailyReportCopiedStorageKey(reportDate: string): string {
  return `daily-report-copied-${reportDate}`
}

async function copyRichClipboard(html: string, plain: string): Promise<void> {
  if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function') {
    const htmlBlob = new Blob([html], { type: 'text/html' })
    const textBlob = new Blob([plain], { type: 'text/plain' })
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': htmlBlob,
        'text/plain': textBlob,
      }),
    ])
    return
  }
  await navigator.clipboard.writeText(plain)
}

function toFormatItem(item: YesterdayReportItem | TriageReportItem): ReportFormatItem {
  return {
    issueKey: item.issueKey,
    summary: item.summary,
    statusName: item.statusName,
    jiraUrl: item.jiraUrl,
    commits: 'commits' in item ? item.commits : undefined,
  }
}

function sourceBadgeMeta(source: YesterdayReportItem['sources'][number], item: YesterdayReportItem) {
  if (source === 'jira_done') {
    const isDone = item.statusCategory.toLowerCase() === 'done'
    return {
      tone: isDone ? ('success' as const) : ('review' as const),
      label: isDone ? 'DONE Jira' : `${item.statusName || 'Chờ kiểm'} Jira`,
    }
  }
  if (source === 'git_commit') {
    return {
      tone: 'info' as const,
      label: `Git · ${item.commitCount} commit${item.commitCount > 1 ? 's' : ''}`,
    }
  }
  return {
    tone: 'neutral' as const,
    label: item.worklogSeconds > 0 ? `Worklog ${formatHoursMinutes(item.worklogSeconds)}` : 'Worklog',
  }
}

export function DailyReportPage({ reloadKey, onNotify, onOpenTask, onCopiedReport }: Props) {
  const [reportDate, setReportDate] = useState(() => todayIso())
  const [previousDateOverride, setPreviousDateOverride] = useState<string>('')
  const [report, setReport] = useState<MorningReportResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [yesterdayKeys, setYesterdayKeys] = useState<string[]>([])
  const [yesterdayCustomLines, setYesterdayCustomLines] = useState<string[]>([])
  const [todayKeys, setTodayKeys] = useState<string[]>([])
  const [todayCustomLines, setTodayCustomLines] = useState<string[]>([])
  const [blockerText, setBlockerText] = useState('')

  const [includeCommitBullets, setIncludeCommitBullets] = useState(false)
  const [configOpen, setConfigOpen] = useState(false)
  const [configDraft, setConfigDraft] = useState<DailyReportConfig | null>(null)
  const [savingConfig, setSavingConfig] = useState(false)

  const [expandedCommitKeys, setExpandedCommitKeys] = useState<Set<string>>(() => new Set())
  const [notesOpen, setNotesOpen] = useState(false)
  const [newYesterdayLine, setNewYesterdayLine] = useState('')
  const [newTodayLine, setNewTodayLine] = useState('')

  const [pickingKey, setPickingKey] = useState<string | null>(null)
  const { openNotes, today: contextToday } = useNotesContext()
  const todayOpenNotes = useMemo(
    () => openNotes.filter((n) => showInTodayDrawer(n, contextToday)),
    [contextToday, openNotes],
  )
  const [pendingTransitions, setPendingTransitions] = useState<Record<string, JiraTransition[]>>({})
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [savingDraftState, setSavingDraftState] = useState<'idle' | 'saving' | 'saved'>('idle')

  const draftDirtyRef = useRef(false)
  const hydratedRef = useRef(false)
  const loadSeqRef = useRef(0)

  const applyReportState = useCallback((data: MorningReportResponse) => {
    hydratedRef.current = false
    draftDirtyRef.current = false
    setReport(data)
    setConfigDraft(data.config)
    setIncludeCommitBullets(data.config.includeCommitBullets)

    const draft = data.savedDraft
    const samePrevious = Boolean(draft && (!draft.previousDate || draft.previousDate === data.previousDate))
    const defaultYesterday = data.yesterdayItems.filter((item) => item.defaultIncluded).map((item) => item.issueKey)
    const defaultToday = data.triage.inProgress
      .filter((item) => item.defaultSelectedForToday)
      .map((item) => item.issueKey)

    setYesterdayKeys(draft && samePrevious ? draft.yesterdayKeys : defaultYesterday)
    setYesterdayCustomLines(draft ? draft.yesterdayCustomLines : [])
    setTodayKeys(draft ? draft.todayKeys : defaultToday)
    setTodayCustomLines(draft ? draft.todayCustomLines : [])
    setBlockerText(draft ? draft.blockerText : '')
    setSavingDraftState(draft ? 'saved' : 'idle')
    setPendingTransitions({})
    window.setTimeout(() => {
      hydratedRef.current = true
    }, 0)
  }, [])

  const loadReport = useCallback(
    async (opts?: { nextReportDate?: string; nextPreviousDate?: string }) => {
      const seq = ++loadSeqRef.current
      const targetDate = opts?.nextReportDate ?? reportDate
      const targetPrev = opts?.nextPreviousDate !== undefined ? opts.nextPreviousDate : previousDateOverride
      setLoading(true)
      setError(null)
      try {
        const data = await getDailyReport({
          date: targetDate,
          previousDate: targetPrev || undefined,
        })
        if (seq !== loadSeqRef.current) return
        applyReportState(data)
      } catch (err) {
        if (seq !== loadSeqRef.current) return
        setError(errorText(err))
      } finally {
        if (seq === loadSeqRef.current) setLoading(false)
      }
    },
    [applyReportState, previousDateOverride, reportDate],
  )

  useEffect(() => {
    void loadReport()
  }, [loadReport, reloadKey])

  useEffect(() => {
    if (!hydratedRef.current || !draftDirtyRef.current || !report) return
    setSavingDraftState('saving')
    const payload: DailyReportDraft = {
      reportDate: report.reportDate,
      previousDate: report.previousDate,
      yesterdayKeys,
      yesterdayCustomLines,
      todayKeys,
      todayCustomLines,
      blockerText,
    }
    const timer = window.setTimeout(() => {
      void saveDailyReportDraft(payload)
        .then(() => {
          draftDirtyRef.current = false
          setSavingDraftState('saved')
        })
        .catch(() => {
          setSavingDraftState('idle')
        })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [blockerText, report, todayCustomLines, todayKeys, yesterdayCustomLines, yesterdayKeys])

  const markDraftDirty = useCallback(() => {
    draftDirtyRef.current = true
    setSavingDraftState('idle')
  }, [])

  const selectedYesterdaySet = useMemo(() => new Set(yesterdayKeys), [yesterdayKeys])
  const selectedTodaySet = useMemo(() => new Set(todayKeys), [todayKeys])

  const selectedYesterdayItems = useMemo(
    () => (report?.yesterdayItems ?? []).filter((item) => selectedYesterdaySet.has(item.issueKey)),
    [report?.yesterdayItems, selectedYesterdaySet],
  )

  const allTriageItems = useMemo(() => {
    if (!report) return [] as TriageReportItem[]
    return [...report.triage.inProgress, ...report.triage.bugsAndReopen, ...report.triage.todoSprint]
  }, [report])

  const selectedTodayItems = useMemo(() => {
    const byKey = new Map<string, TriageReportItem>()
    for (const item of allTriageItems) byKey.set(item.issueKey, item)
    for (const item of report?.yesterdayItems ?? []) {
      if (!byKey.has(item.issueKey)) {
        byKey.set(item.issueKey, {
          issueKey: item.issueKey,
          summary: item.summary,
          statusName: item.statusName,
          statusCategory: item.statusCategory,
          issueType: item.issueType,
          priority: item.priority,
          parentKey: null,
          parentSummary: null,
          originalEstimateSeconds: 0,
          remainingEstimateSeconds: 0,
          inActiveSprint: false,
          jiraUrl: item.jiraUrl,
          defaultSelectedForToday: false,
        })
      }
    }
    const ordered: TriageReportItem[] = []
    for (const key of todayKeys) {
      const match = byKey.get(key)
      if (match) ordered.push(match)
    }
    return ordered
  }, [allTriageItems, report?.yesterdayItems, todayKeys])

  const activeConfig = configDraft ?? report?.config ?? {
    reporterPrefix: 'Dev',
    teamName: 'DEV',
    moduleName: 'Core Module',
    confluenceReportUrl: 'https://confluence.example.com/spaces/TEAM/pages/daily-report',
    includeCommitBullets: false,
  }
  const safeConfluenceReportUrl = toSafeHttpUrl(activeConfig.confluenceReportUrl)

  function toggleYesterdayKey(key: string) {
    markDraftDirty()
    setYesterdayKeys((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))
  }

  function toggleTodayKey(key: string) {
    markDraftDirty()
    setTodayKeys((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))
  }

  function addYesterdayCustomLine(raw: string) {
    const clean = raw.trim()
    if (!clean) return
    const normalized = withReporterPrefix(clean, activeConfig.reporterPrefix)
    if (yesterdayCustomLines.some((line) => withReporterPrefix(line, activeConfig.reporterPrefix) === normalized)) {
      onNotify('Dòng này đã có trong Cột 1', 'err')
      return
    }
    markDraftDirty()
    setYesterdayCustomLines((prev) => [...prev, clean])
  }

  function removeYesterdayCustomLine(index: number) {
    markDraftDirty()
    setYesterdayCustomLines((prev) => prev.filter((_, idx) => idx !== index))
  }

  function addTodayCustomLine(raw: string) {
    const clean = raw.trim()
    if (!clean) return
    const normalized = withReporterPrefix(clean, activeConfig.reporterPrefix)
    if (todayCustomLines.some((line) => withReporterPrefix(line, activeConfig.reporterPrefix) === normalized)) {
      onNotify('Dòng này đã có trong Cột 2', 'err')
      return
    }
    markDraftDirty()
    setTodayCustomLines((prev) => [...prev, clean])
  }

  function removeTodayCustomLine(index: number) {
    markDraftDirty()
    setTodayCustomLines((prev) => prev.filter((_, idx) => idx !== index))
  }

  function insertWaitingNoteToBlocker(text: string) {
    const line = text.trim()
    if (!line) return
    markDraftDirty()
    setBlockerText((prev) => {
      const current = prev.trim()
      if (current.includes(line)) return prev
      return current ? `${current}\n- ${line}` : `- ${line}`
    })
  }

  function toggleCommitExpand(key: string) {
    setExpandedCommitKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function handleToggleIncludeCommits(checked: boolean) {
    setIncludeCommitBullets(checked)
    if (!report) return
    const updatedConfig: DailyReportConfig = { ...activeConfig, includeCommitBullets: checked }
    setConfigDraft(updatedConfig)
    try {
      const saved = await saveDailyReportConfig(updatedConfig)
      setReport((prev) => (prev ? { ...prev, config: saved } : prev))
      setConfigDraft(saved)
    } catch (err) {
      onNotify(errorText(err), 'err')
    }
  }

  async function handleSaveConfig() {
    if (!configDraft) return
    setSavingConfig(true)
    try {
      const saved = await saveDailyReportConfig({ ...configDraft, includeCommitBullets })
      setConfigDraft(saved)
      setReport((prev) => (prev ? { ...prev, config: saved } : prev))
      setConfigOpen(false)
      onNotify('Đã lưu cấu hình Daily Report', 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setSavingConfig(false)
    }
  }

  async function handlePickAndStart(key: string, transitionId?: string) {
    setPickingKey(key)
    try {
      const result = await pickAndStartDailyReportIssue(key, transitionId)
      if (!result.transitioned) {
        setPendingTransitions((prev) => ({ ...prev, [key]: result.availableTransitions }))
        onNotify(result.message, 'err')
        return
      }
      setPendingTransitions((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
      markDraftDirty()
      setTodayKeys((prev) => (prev.includes(key) ? prev : [...prev, key]))
      setReport((prev) => {
        if (!prev) return prev
        const existingItem =
          prev.triage.inProgress.find((item) => item.issueKey === key) ??
          prev.triage.bugsAndReopen.find((item) => item.issueKey === key) ??
          prev.triage.todoSprint.find((item) => item.issueKey === key)
        const updatedItem: TriageReportItem | null = result.issue ?? (existingItem
          ? {
              ...existingItem,
              statusName: result.transition?.toName || 'In Progress',
              statusCategory: 'indeterminate',
              defaultSelectedForToday: true,
            }
          : null)
        return {
          ...prev,
          triage: {
            inProgress: updatedItem
              ? [updatedItem, ...prev.triage.inProgress.filter((item) => item.issueKey !== key)]
              : prev.triage.inProgress,
            bugsAndReopen: prev.triage.bugsAndReopen.filter((item) => item.issueKey !== key),
            todoSprint: prev.triage.todoSprint.filter((item) => item.issueKey !== key),
          },
        }
      })
      onNotify(result.message, 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setPickingKey(null)
    }
  }

  function recordCopySuccess(badgeKey: string, toastMessage: string) {
    if (report) {
      localStorage.setItem(dailyReportCopiedStorageKey(report.reportDate), '1')
      onCopiedReport(report.reportDate)
    }
    setCopiedId(badgeKey)
    window.setTimeout(() => {
      setCopiedId((current) => (current === badgeKey ? null : current))
    }, 1800)
    onNotify(toastMessage, 'ok')
  }

  async function copyColumnRich(column: 'yesterday' | 'today') {
    const items = column === 'yesterday' ? selectedYesterdayItems : selectedTodayItems
    const customLines = column === 'yesterday' ? yesterdayCustomLines : todayCustomLines
    if (items.length === 0 && customLines.length === 0) {
      onNotify(column === 'yesterday' ? 'Cột 1 chưa có dòng nào để copy' : 'Cột 2 chưa có task/bug nào để copy', 'err')
      return
    }
    const formattedItems = items.map(toFormatItem)
    const html = formatConfluenceColumnHtml({
      items: formattedItems,
      customLines,
      prefix: activeConfig.reporterPrefix,
      includeStatus: column === 'yesterday',
      includeCommitBullets: column === 'yesterday' && includeCommitBullets,
    })
    const plain = formatConfluenceColumnUrls({
      items: formattedItems,
      customLines,
      prefix: activeConfig.reporterPrefix,
      includeCommitBullets: column === 'yesterday' && includeCommitBullets,
    })
    try {
      await copyRichClipboard(html, plain)
      recordCopySuccess(`rich-${column}`, `Đã copy ${column === 'yesterday' ? 'Cột 1' : 'Cột 2'} dán Confluence`)
    } catch (err) {
      onNotify(errorText(err), 'err')
    }
  }

  async function copyColumnPlainUrls(column: 'yesterday' | 'today') {
    const items = column === 'yesterday' ? selectedYesterdayItems : selectedTodayItems
    const customLines = column === 'yesterday' ? yesterdayCustomLines : todayCustomLines
    if (items.length === 0 && customLines.length === 0) {
      onNotify(column === 'yesterday' ? 'Cột 1 chưa có dòng nào để copy' : 'Cột 2 chưa có task/bug nào để copy', 'err')
      return
    }
    const plain = formatConfluenceColumnUrls({
      items: items.map(toFormatItem),
      customLines,
      prefix: activeConfig.reporterPrefix,
      includeCommitBullets: column === 'yesterday' && includeCommitBullets,
    })
    try {
      await navigator.clipboard.writeText(plain)
      recordCopySuccess(`url-${column}`, `Đã copy URL thuần ${column === 'yesterday' ? 'Cột 1' : 'Cột 2'} (Auto-Macro)`)
    } catch (err) {
      onNotify(errorText(err), 'err')
    }
  }

  async function copySingleLineUrl(item: YesterdayReportItem | TriageReportItem, rowId: string) {
    const line = formatConfluenceItemUrlLine(
      { issueKey: item.issueKey, jiraUrl: item.jiraUrl },
      activeConfig.reporterPrefix,
    )
    try {
      await navigator.clipboard.writeText(line)
      recordCopySuccess(rowId, `Đã copy URL ${item.issueKey}`)
    } catch (err) {
      onNotify(errorText(err), 'err')
    }
  }

  async function copyFullStandup() {
    if (!report) return
    const text = formatMorningStandupText({
      reportDate: report.reportDate,
      previousDate: report.previousDate,
      reporterPrefix: activeConfig.reporterPrefix,
      yesterdayItems: selectedYesterdayItems.map(toFormatItem),
      yesterdayCustomLines,
      todayItems: selectedTodayItems.map(toFormatItem),
      todayCustomLines,
      blockerText,
      includeCommitBullets,
    })
    try {
      await navigator.clipboard.writeText(text)
      recordCopySuccess('standup', 'Đã copy Standup tổng hợp')
    } catch (err) {
      onNotify(errorText(err), 'err')
    }
  }

  function renderTriageList(items: TriageReportItem[], showPickStart: boolean) {
    if (items.length === 0) {
      return <p className="py-2 text-[12px] text-[#71717A]">Không có mục nào.</p>
    }
    return (
      <div className="space-y-1.5">
        {items.map((item) => {
          const checked = selectedTodaySet.has(item.issueKey)
          const busy = pickingKey === item.issueKey
          const fallbackTransitions = pendingTransitions[item.issueKey]
          const safeJiraUrl = toSafeHttpUrl(item.jiraUrl)
          return (
            <div key={item.issueKey} className="rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-2.5">
              <div className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleTodayKey(item.issueKey)}
                  aria-label={`Chọn ${item.issueKey} vào Kế hoạch hôm nay`}
                  className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[#18181B]"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {safeJiraUrl ? (
                      <a
                        href={safeJiraUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[12.5px] font-semibold text-[#111111] hover:underline"
                      >
                        {item.issueKey}
                      </a>
                    ) : (
                      <span className="text-[12.5px] font-semibold text-[#111111]">{item.issueKey}</span>
                    )}
                    <StatusBadge tone={jiraStatusTone(item.statusName, item.statusCategory)} surface="white">
                      {item.statusName || '—'}
                    </StatusBadge>
                    {item.priority ? (
                      <StatusBadge tier="neutral" tone={priorityTone(item.priority)} surface="white">
                        {item.priority}
                      </StatusBadge>
                    ) : null}
                    {item.inActiveSprint ? (
                      <StatusBadge tier="neutral" tone="info" dot={false} surface="white">
                        In Sprint
                      </StatusBadge>
                    ) : null}
                    {item.remainingEstimateSeconds > 0 || item.originalEstimateSeconds > 0 ? (
                      <span className="text-[11px] tabular-nums text-[#71717A]">
                        {item.remainingEstimateSeconds > 0
                          ? `Còn ${formatHoursMinutes(item.remainingEstimateSeconds)}`
                          : ''}
                        {item.originalEstimateSeconds > 0
                          ? `${item.remainingEstimateSeconds > 0 ? ' / ' : 'Est '} ${formatHoursMinutes(item.originalEstimateSeconds)}`
                          : ''}
                      </span>
                    ) : null}
                    {item.parentKey ? (
                      <span className="truncate text-[11px] text-[#71717A]" title={item.parentSummary || item.parentKey}>
                        · {item.parentKey}
                        {item.parentSummary ? ` ${item.parentSummary}` : ''}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-[13px] leading-snug text-[#111111]">{item.summary}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {showPickStart ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePickAndStart(item.issueKey)}
                      className="btn btn-xs"
                      title="Chuyển sang In Progress trên Jira và đưa vào Kế hoạch hôm nay"
                    >
                      {busy ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} strokeWidth={1.5} />}
                      <span>Pick & Start</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onOpenTask(item.issueKey)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[#E2E2E2] bg-white text-[#52525B] hover:bg-[#F5F5F5] hover:text-[#111111]"
                    title={`Mở ${item.issueKey} trong Task Workspace`}
                    aria-label={`Mở ${item.issueKey} trong Task Workspace`}
                  >
                    <Box size={14} strokeWidth={1.5} />
                  </button>
                </div>
              </div>
              {fallbackTransitions && fallbackTransitions.length > 0 ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#F4F4F5] pl-6 pt-2">
                  <span className="text-[11px] text-[#71717A]">Chọn transition:</span>
                  {fallbackTransitions.map((tr) => (
                    <button
                      key={tr.id}
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePickAndStart(item.issueKey, tr.id)}
                      className="btn btn-xs btn-soft"
                    >
                      {tr.name}
                      {tr.toName && tr.toName !== tr.name ? ` → ${tr.toName}` : ''}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="scroll-stable h-full overflow-y-auto bg-white">
      <div className="mx-auto max-w-[1280px] space-y-5 px-6 py-6 lg:px-8">
        {/* Header */}
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[#EBEBEB] pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <ClipboardList size={20} strokeWidth={1.5} className="text-[#111111]" />
              <h1 className="text-[20px] font-semibold tracking-tight text-[#111111]">Morning Daily Report</h1>
              <span className="rounded-full bg-[#F5F5F5] px-2.5 py-0.5 text-[11.5px] font-medium text-[#52525B]">
                {activeConfig.teamName} · {activeConfig.moduleName}
              </span>
              {savingDraftState === 'saving' ? (
                <span className="text-[11.5px] text-[#71717A]">Đang lưu nháp...</span>
              ) : savingDraftState === 'saved' ? (
                <span className="text-[11.5px] text-[#71717A]">Đã lưu nháp</span>
              ) : null}
            </div>
            <p className="text-[12.5px] text-[#71717A]">
              Tổng hợp Jira + Git hôm qua và pick task/bug cho hôm nay — chỉ đọc Jira/Git, không tự ghi lên Confluence.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-[12px] text-[#52525B]">
              <span>Hôm nay</span>
              <DatePicker
                value={reportDate}
                variant="pill"
                ariaLabel="Chọn ngày báo cáo"
                onChange={(nextDate) => {
                  if (!nextDate) return
                  setReportDate(nextDate)
                  setPreviousDateOverride('')
                }}
              />
            </div>
            <div className="flex items-center gap-1.5 text-[12px] text-[#52525B]">
              <span>Hôm qua</span>
              <DatePicker
                value={previousDateOverride || report?.previousDate || ''}
                variant="pill"
                ariaLabel="Chọn ngày đối chiếu hôm qua"
                onChange={(nextPrev) => {
                  if (!nextPrev) return
                  setPreviousDateOverride(nextPrev)
                }}
              />
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadReport()}
              className="btn"
            >
              <RefreshCw size={14} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
              <span>Quét lại Jira + Git</span>
            </button>
            {safeConfluenceReportUrl ? (
              <a
                href={safeConfluenceReportUrl}
                target="_blank"
                rel="noreferrer"
                className="btn no-underline"
              >
                <span>Mở Confluence 12.2026</span>
                <ExternalLink size={13} strokeWidth={1.5} />
              </a>
            ) : null}
            <button
              type="button"
              onClick={() => setConfigOpen((open) => !open)}
              className={`btn btn-xs ${configOpen ? 'btn-soft' : ''}`}
              title="Chỉnh tiền tố / Module / URL Confluence"
            >
              <Settings2 size={13} strokeWidth={1.5} />
              <span>{activeConfig.reporterPrefix} · {activeConfig.moduleName}</span>
            </button>
          </div>
        </header>

        {/* Inline Config Editor */}
        {configOpen && configDraft ? (
          <section className="rounded-[14px] bg-[#F5F5F5] p-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="space-y-1">
                <span className="label">Tên tiền tố dòng</span>
                <input
                  value={configDraft.reporterPrefix}
                  onChange={(event) => setConfigDraft({ ...configDraft, reporterPrefix: event.target.value })}
                  className="field"
                  placeholder="Alex"
                />
              </label>
              <label className="space-y-1">
                <span className="label">Team</span>
                <input
                  value={configDraft.teamName}
                  onChange={(event) => setConfigDraft({ ...configDraft, teamName: event.target.value })}
                  className="field"
                  placeholder="DEV"
                />
              </label>
              <label className="space-y-1">
                <span className="label">Module</span>
                <input
                  value={configDraft.moduleName}
                  onChange={(event) => setConfigDraft({ ...configDraft, moduleName: event.target.value })}
                  className="field"
                  placeholder="Core Module"
                />
              </label>
              <label className="space-y-1">
                <span className="label">Link trang Confluence</span>
                <input
                  value={configDraft.confluenceReportUrl}
                  onChange={(event) => setConfigDraft({ ...configDraft, confluenceReportUrl: event.target.value })}
                  className="field"
                  placeholder="https://confluence..."
                />
              </label>
            </div>
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" className="btn btn-xs" onClick={() => setConfigOpen(false)}>
                Đóng
              </button>
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void handleSaveConfig()}
                className="btn btn-xs btn-primary"
              >
                {savingConfig ? 'Đang lưu...' : 'Lưu cấu hình'}
              </button>
            </div>
          </section>
        ) : null}

        {/* Warnings / Errors */}
        {error ? (
          <div className="rounded-[14px] border border-[var(--badge-danger-border)] bg-[var(--badge-danger-bg)] px-4 py-3 text-[13px] text-[var(--badge-danger-text)]">
            {error}
          </div>
        ) : null}
        {report && report.warnings.length > 0 ? (
          <div className="rounded-[14px] border border-[#EBEBEB] bg-[#F5F5F5] px-4 py-2.5 text-[12px] text-[#52525B]">
            <span className="font-medium text-[#111111]">Lưu ý nguồn quét:</span> {report.warnings.join(' · ')}
          </div>
        ) : null}

        {loading && !report ? (
          <div className="flex items-center gap-2 py-12 text-[13px] text-[#71717A]">
            <Loader2 size={16} className="animate-spin" />
            <span>Đang tổng hợp Jira & Git...</span>
          </div>
        ) : report ? (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.22fr)_minmax(0,1fr)] lg:items-start">
            {/* LEFT COLUMN: Sources & Pick */}
            <div className="space-y-5">
              {/* Card 1: Yesterday Done */}
              <section className="rounded-[14px] bg-[#F5F5F5] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-[14px] font-semibold text-[#111111]">
                      1. Đã làm hôm qua ({shortDayLabel(report.previousDate)})
                    </h2>
                    <span className="rounded-full bg-[#EAEAEA] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525B]">
                      {selectedYesterdayItems.length}/{report.yesterdayItems.length}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        markDraftDirty()
                        setYesterdayKeys(report.yesterdayItems.map((item) => item.issueKey))
                      }}
                      className="btn btn-xs btn-ghost"
                    >
                      Chọn hết
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        markDraftDirty()
                        setYesterdayKeys(
                          report.yesterdayItems.filter((item) => item.defaultIncluded).map((item) => item.issueKey),
                        )
                      }}
                      className="btn btn-xs btn-ghost"
                    >
                      Mặc định
                    </button>
                  </div>
                </div>

                <div className="mt-3 space-y-2">
                  {report.yesterdayItems.length === 0 ? (
                    <p className="text-[12.5px] text-[#71717A]">
                      Chưa ghi nhận issue Jira DONE/Chờ kiểm hoặc commit Git nào trong ngày{' '}
                      <span className="tabular-nums">{shortDayLabel(report.previousDate)}</span>.
                    </p>
                  ) : null}

                  {report.yesterdayItems.map((item) => {
                    const checked = selectedYesterdaySet.has(item.issueKey)
                    const commitsExpanded = expandedCommitKeys.has(item.issueKey)
                    const safeJiraUrl = toSafeHttpUrl(item.jiraUrl)
                    return (
                      <div key={item.issueKey} className="rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-2.5">
                        <div className="flex items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleYesterdayKey(item.issueKey)}
                            aria-label={`Đưa ${item.issueKey} vào Cột 1`}
                            className="mt-1 h-4 w-4 shrink-0 cursor-pointer accent-[#18181B]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {safeJiraUrl ? (
                                <a
                                  href={safeJiraUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-[12.5px] font-semibold text-[#111111] hover:underline"
                                >
                                  {item.issueKey}
                                </a>
                              ) : (
                                <span className="text-[12.5px] font-semibold text-[#111111]">{item.issueKey}</span>
                              )}
                              <StatusBadge
                                tone={jiraStatusTone(item.statusName, item.statusCategory)}
                                surface="white"
                              >
                                {item.statusName || '—'}
                              </StatusBadge>
                              {item.sources.map((src) => {
                                const badge = sourceBadgeMeta(src, item)
                                return (
                                  <StatusBadge key={src} tier="neutral" tone={badge.tone} surface="white">
                                    {badge.label}
                                  </StatusBadge>
                                )
                              })}
                            </div>
                            <p className="mt-0.5 text-[13px] leading-snug text-[#111111]">{item.summary}</p>
                            {item.commits.length > 0 ? (
                              <div className="mt-1.5">
                                <button
                                  type="button"
                                  onClick={() => toggleCommitExpand(item.issueKey)}
                                  className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#52525B] hover:text-[#111111]"
                                >
                                  {commitsExpanded ? (
                                    <ChevronDown size={13} strokeWidth={1.5} />
                                  ) : (
                                    <ChevronRight size={13} strokeWidth={1.5} />
                                  )}
                                  <GitCommitHorizontal size={13} strokeWidth={1.5} />
                                  <span>
                                    {commitsExpanded ? 'Ẩn' : 'Xem'} {item.commits.length} commit hôm qua
                                  </span>
                                </button>
                                {commitsExpanded ? (
                                  <ul className="mt-1.5 space-y-1 rounded-lg bg-[#F5F5F5] px-2.5 py-2 text-[11.5px] text-[#3F3F46]">
                                    {item.commits.map((commit, idx) => (
                                      <li key={`${commit.hash}-${idx}`} className="flex items-start gap-1.5">
                                        {commit.hash ? (
                                          <code className="shrink-0 text-[11px] text-[#71717A]">{commit.hash}</code>
                                        ) : null}
                                        {commit.repo ? (
                                          <span className="shrink-0 rounded bg-white px-1.5 py-0.2 text-[10.5px] font-medium text-[#52525B]">
                                            {commit.repo}
                                          </span>
                                        ) : null}
                                        <span className="min-w-0 break-words">{commit.subject}</span>
                                      </li>
                                    ))}
                                  </ul>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Dev Notes done yesterday */}
                {report.yesterdayNotes.length > 0 ? (
                  <div className="mt-3 border-t border-[#E5E5E5] pt-3">
                    <button
                      type="button"
                      onClick={() => setNotesOpen((open) => !open)}
                      className="flex w-full items-center gap-1.5 text-left text-[12px] font-medium text-[#52525B] hover:text-[#111111]"
                    >
                      {notesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      <span>
                        Ghi chú Dev Notes đã xong hôm qua ({report.yesterdayNotes.length})
                      </span>
                    </button>
                    {notesOpen ? (
                      <div className="mt-2 space-y-1.5">
                        {report.yesterdayNotes.map((note) => {
                          const suggested = note.linkedIssueKey
                            ? `${note.linkedIssueKey} - ${note.title}`
                            : note.title
                          return (
                            <div
                              key={note.id}
                              className="flex items-center justify-between gap-2 rounded-lg border border-[#EBEBEB] bg-white px-3 py-1.5 text-[12px]"
                            >
                              <span className="min-w-0 flex-1 truncate text-[#111111]">
                                {note.linkedIssueKey ? (
                                  <strong className="mr-1.5 font-semibold">{note.linkedIssueKey}</strong>
                                ) : null}
                                {note.title}
                              </span>
                              <button
                                type="button"
                                onClick={() => addYesterdayCustomLine(suggested)}
                                className="btn btn-xs btn-soft shrink-0"
                              >
                                <Plus size={12} strokeWidth={1.5} />
                                <span>Thêm dòng text vào Cột 1</span>
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>

              {/* Card 2: Today Triage Queue */}
              <section className="rounded-[14px] bg-[#F5F5F5] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-[14px] font-semibold text-[#111111]">
                      2. Pick Task & Bug cho hôm nay
                    </h2>
                    <span className="rounded-full bg-[#EAEAEA] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525B]">
                      Đã chọn {selectedTodayItems.length}
                    </span>
                  </div>
                </div>

                {/* Group 1: In Progress */}
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-[var(--badge-info-dot)]" />
                    <h3 className="text-[12.5px] font-semibold text-[#111111]">
                      Đang thực hiện (In Progress)
                    </h3>
                    <span className="rounded-full bg-[#EAEAEA] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525B]">
                      {report.triage.inProgress.length}
                    </span>
                    <span className="text-[11.5px] text-[#71717A]">tự tick sẵn để tịnh tiến</span>
                  </div>
                  {renderTriageList(report.triage.inProgress, false)}
                </div>

                {/* Group 2: Bugs & Re-open */}
                <div className="space-y-2 border-t border-[#E5E5E5] pt-3">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-[var(--badge-danger-dot)]" />
                    <h3 className="text-[12.5px] font-semibold text-[#111111]">
                      Bug & Re-open cần ưu tiên
                    </h3>
                    <span className="rounded-full bg-[#EAEAEA] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525B]">
                      {report.triage.bugsAndReopen.length}
                    </span>
                  </div>
                  {renderTriageList(report.triage.bugsAndReopen, true)}
                </div>

                {/* Group 3: To Do Sprint */}
                <div className="space-y-2 border-t border-[#E5E5E5] pt-3">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-[var(--badge-neutral-dot)]" />
                    <h3 className="text-[12.5px] font-semibold text-[#111111]">
                      Task tồn trong Sprint (To Do)
                    </h3>
                    <span className="rounded-full bg-[#EAEAEA] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525B]">
                      {report.triage.todoSprint.length}
                    </span>
                  </div>
                  {renderTriageList(report.triage.todoSprint, true)}
                </div>
              </section>
            </div>

            {/* RIGHT COLUMN: Sticky Confluence Preview & Copy */}
            <aside className="rounded-[14px] border border-[#EBEBEB] bg-white p-5 space-y-5 lg:sticky lg:top-6">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EBEBEB] pb-3">
                <div>
                  <p className="text-[11.5px] font-medium text-[#71717A]">Xem trước ô bảng Confluence 9.2.1</p>
                  <p className="text-[14px] font-semibold text-[#111111]">
                    {activeConfig.teamName} · {activeConfig.moduleName}
                  </p>
                </div>
                <StatusBadge tier="neutral" tone="neutral" dot={false} surface="white">
                  Prefix: {activeConfig.reporterPrefix}
                </StatusBadge>
              </div>

              {/* Column 1 Preview */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-[#111111]">
                    Cột 1 — Đã làm ({shortDayLabel(report.previousDate)})
                  </h3>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[#52525B]">
                    <input
                      type="checkbox"
                      checked={includeCommitBullets}
                      onChange={(event) => void handleToggleIncludeCommits(event.target.checked)}
                      className="h-3.5 w-3.5 accent-[#18181B]"
                    />
                    <span>Kèm tóm tắt commit</span>
                  </label>
                </div>

                <div className="rounded-[10px] border border-[#EBEBEB] bg-[#FAFAFA] p-3 space-y-1.5 text-[12.5px]">
                  {selectedYesterdayItems.length === 0 && yesterdayCustomLines.length === 0 ? (
                    <p className="text-[#71717A]">Chưa có mục nào cho Cột 1.</p>
                  ) : null}

                  {selectedYesterdayItems.map((item) => {
                    const safeJiraUrl = toSafeHttpUrl(item.jiraUrl)
                    return (
                    <div key={item.issueKey} className="group flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="leading-snug text-[#111111]">
                          <span>{activeConfig.reporterPrefix} - </span>
                          {safeJiraUrl ? (
                            <a
                              href={safeJiraUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="font-medium text-[#1D4ED8] underline decoration-[#BFDBFE] hover:decoration-[#1D4ED8]"
                            >
                              {item.issueKey} - {item.summary}
                            </a>
                          ) : (
                            <span className="font-medium text-[#111111]">
                              {item.issueKey} - {item.summary}
                            </span>
                          )}
                          {item.statusName ? (
                            <span className="ml-1 font-semibold uppercase text-[#111111]">· {item.statusName}</span>
                          ) : null}
                        </p>
                        {includeCommitBullets && item.commits.length > 0 ? (
                          <ul className="mt-0.5 list-disc pl-5 text-[11.5px] text-[#52525B]">
                            {item.commits.slice(0, 4).map((commit, idx) => (
                              <li key={`${commit.hash}-${idx}`} className="truncate">
                                {commit.subject}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() => void copySingleLineUrl(item, `y-${item.issueKey}`)}
                        title={`Copy URL thuần: ${activeConfig.reporterPrefix} - ${item.jiraUrl}`}
                        aria-label={`Copy URL ${item.issueKey}`}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#71717A] hover:bg-[#EAEAEA] hover:text-[#111111]"
                      >
                        {copiedId === `y-${item.issueKey}` ? (
                          <Check size={12} className="text-[#22C55E]" />
                        ) : (
                          <Copy size={12} strokeWidth={1.5} />
                        )}
                      </button>
                    </div>
                    )
                  })}

                  {yesterdayCustomLines.map((line, idx) => (
                    <div key={`${line}-${idx}`} className="flex items-center justify-between gap-2 text-[#111111]">
                      <p className="min-w-0 flex-1 break-words">
                        {withReporterPrefix(line, activeConfig.reporterPrefix)}
                      </p>
                      <button
                        type="button"
                        onClick={() => removeYesterdayCustomLine(idx)}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#71717A] hover:bg-[#EAEAEA] hover:text-[#111111]"
                        aria-label="Xóa dòng"
                      >
                        <Trash2 size={12} strokeWidth={1.5} />
                      </button>
                    </div>
                  ))}
                </div>

                <form
                  className="flex gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault()
                    addYesterdayCustomLine(newYesterdayLine)
                    setNewYesterdayLine('')
                  }}
                >
                  <input
                    value={newYesterdayLine}
                    onChange={(event) => setNewYesterdayLine(event.target.value)}
                    placeholder={`Thêm dòng tự do (vd: Hỗ trợ debug staging)`}
                    className="field !h-8 flex-1 text-[12px]"
                  />
                  <button type="submit" className="btn btn-xs btn-soft">
                    <Plus size={12} strokeWidth={1.5} />
                    <span>Thêm</span>
                  </button>
                </form>

                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => void copyColumnRich('yesterday')} className="btn btn-xs btn-primary">
                    {copiedId === 'rich-yesterday' ? <Check size={12} /> : <ClipboardCopy size={12} strokeWidth={1.5} />}
                    <span>Copy dán Confluence</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyColumnPlainUrls('yesterday')}
                    className="btn btn-xs btn-soft"
                  >
                    {copiedId === 'url-yesterday' ? <Check size={12} /> : <Link2 size={12} strokeWidth={1.5} />}
                    <span>Copy URL thuần (Auto-Macro)</span>
                  </button>
                </div>
              </div>

              {/* Column 2 Preview */}
              <div className="space-y-2.5 border-t border-[#EBEBEB] pt-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-[#111111]">
                    Cột 2 — Kế hoạch hôm nay ({shortDayLabel(report.reportDate)})
                  </h3>
                  <span className="text-[11.5px] tabular-nums text-[#71717A]">
                    {selectedTodayItems.length + todayCustomLines.length} dòng
                  </span>
                </div>

                <div className="rounded-[10px] border border-[#EBEBEB] bg-[#FAFAFA] p-3 space-y-1.5 text-[12.5px]">
                  {selectedTodayItems.length === 0 && todayCustomLines.length === 0 ? (
                    <p className="text-[#71717A]">Tick task/bug ở cột bên trái để thêm vào Kế hoạch hôm nay.</p>
                  ) : null}

                  {selectedTodayItems.map((item) => {
                    const safeJiraUrl = toSafeHttpUrl(item.jiraUrl)
                    return (
                    <div key={item.issueKey} className="group flex items-start justify-between gap-2">
                      <p className="min-w-0 flex-1 leading-snug text-[#111111]">
                        <span>{activeConfig.reporterPrefix} - </span>
                        {safeJiraUrl ? (
                          <a
                            href={safeJiraUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-[#1D4ED8] underline decoration-[#BFDBFE] hover:decoration-[#1D4ED8]"
                          >
                            {item.issueKey} - {item.summary}
                          </a>
                        ) : (
                          <span className="font-medium text-[#111111]">
                            {item.issueKey} - {item.summary}
                          </span>
                        )}
                      </p>
                      <button
                        type="button"
                        onClick={() => void copySingleLineUrl(item, `t-${item.issueKey}`)}
                        title={`Copy URL thuần: ${activeConfig.reporterPrefix} - ${item.jiraUrl}`}
                        aria-label={`Copy URL ${item.issueKey}`}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#71717A] hover:bg-[#EAEAEA] hover:text-[#111111]"
                      >
                        {copiedId === `t-${item.issueKey}` ? (
                          <Check size={12} className="text-[#22C55E]" />
                        ) : (
                          <Copy size={12} strokeWidth={1.5} />
                        )}
                      </button>
                    </div>
                    )
                  })}

                  {todayCustomLines.map((line, idx) => (
                    <div key={`${line}-${idx}`} className="flex items-center justify-between gap-2 text-[#111111]">
                      <p className="min-w-0 flex-1 break-words">
                        {withReporterPrefix(line, activeConfig.reporterPrefix)}
                      </p>
                      <button
                        type="button"
                        onClick={() => removeTodayCustomLine(idx)}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#71717A] hover:bg-[#EAEAEA] hover:text-[#111111]"
                        aria-label="Xóa dòng"
                      >
                        <Trash2 size={12} strokeWidth={1.5} />
                      </button>
                    </div>
                  ))}
                </div>

                <form
                  className="flex gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault()
                    addTodayCustomLine(newTodayLine)
                    setNewTodayLine('')
                  }}
                >
                  <input
                    value={newTodayLine}
                    onChange={(event) => setNewTodayLine(event.target.value)}
                    placeholder="Thêm kế hoạch tự do (vd: Review PR staging)"
                    className="field !h-8 flex-1 text-[12px]"
                  />
                  <button type="submit" className="btn btn-xs btn-soft">
                    <Plus size={12} strokeWidth={1.5} />
                    <span>Thêm</span>
                  </button>
                </form>

                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => void copyColumnRich('today')} className="btn btn-xs btn-primary">
                    {copiedId === 'rich-today' ? <Check size={12} /> : <ClipboardCopy size={12} strokeWidth={1.5} />}
                    <span>Copy dán Confluence</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyColumnPlainUrls('today')}
                    className="btn btn-xs btn-soft"
                  >
                    {copiedId === 'url-today' ? <Check size={12} /> : <Link2 size={12} strokeWidth={1.5} />}
                    <span>Copy URL thuần (Auto-Macro)</span>
                  </button>
                </div>

                {todayOpenNotes.length > 0 ? (
                  <div className="border-t border-[#EBEBEB] pt-2.5">
                    <p className="mb-1.5 text-[11px] font-medium text-[#71717A]">
                      Chèn nhanh từ Dev Notes hôm nay ({todayOpenNotes.length})
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {todayOpenNotes.slice(0, 6).map((note) => {
                        const label = note.linkedIssueKey ? `${note.linkedIssueKey} - ${note.title}` : note.title
                        return (
                          <button
                            key={note.id}
                            type="button"
                            onClick={() => addTodayCustomLine(label)}
                            className="inline-flex max-w-[240px] items-center gap-1 rounded-full border border-[#E4E4E7] bg-[#FAFAFA] px-2.5 py-0.5 text-[11px] text-[#27272A] hover:border-[#111111] hover:bg-white"
                            title={label}
                          >
                            <Plus size={11} className="shrink-0" />
                            <span className="truncate">{label}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Column 3 Blocker */}
              <div className="space-y-2 border-t border-[#EBEBEB] pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-[#111111]">Cột 3 — Khó khăn / Cần hỗ trợ</h3>
                  {report.waitingNotes.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        for (const note of report.waitingNotes) {
                          const label = note.linkedIssueKey ? `${note.linkedIssueKey}: ${note.title}` : note.title
                          insertWaitingNoteToBlocker(label)
                        }
                      }}
                      className="btn btn-xs btn-soft"
                    >
                      <Plus size={12} strokeWidth={1.5} />
                      <span>Chèn tất cả ({report.waitingNotes.length})</span>
                    </button>
                  ) : null}
                </div>
                {report.waitingNotes.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {report.waitingNotes.map((note) => {
                      const label = note.linkedIssueKey ? `${note.linkedIssueKey}: ${note.title}` : note.title
                      return (
                        <button
                          key={note.id}
                          type="button"
                          onClick={() => insertWaitingNoteToBlocker(label)}
                          className="inline-flex max-w-[250px] items-center gap-1 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-0.5 text-[11px] text-[#92400E] hover:bg-[#FEF3C7]"
                          title={label}
                        >
                          <Plus size={11} className="shrink-0" />
                          <span className="truncate">{label}</span>
                        </button>
                      )
                    })}
                  </div>
                ) : null}
                <textarea
                  rows={3}
                  value={blockerText}
                  onChange={(event) => {
                    markDraftDirty()
                    setBlockerText(event.target.value)
                  }}
                  placeholder="Không có / Chờ BA confirm nghiệp vụ..."
                  className="field text-[12.5px]"
                />
              </div>

              {/* Combined Standup Copy */}
              <div className="border-t border-[#EBEBEB] pt-4">
                <button type="button" onClick={() => void copyFullStandup()} className="btn btn-soft w-full">
                  {copiedId === 'standup' ? <Check size={14} /> : <Copy size={14} strokeWidth={1.5} />}
                  <span>Copy Standup tổng hợp</span>
                </button>
              </div>
            </aside>
          </div>
        ) : null}
      </div>
    </div>
  )
}
