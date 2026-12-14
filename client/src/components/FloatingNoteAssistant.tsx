import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Bell,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  Clock,
  Copy,
  GitBranch,
  GripVertical,
  Maximize2,
  Minimize2,
  Minus,
  Pause,
  Pin,
  Play,
  Plus,
  ShieldAlert,
  Sparkles,
  Terminal,
} from 'lucide-react'
import { DevNotesIcon } from './DevNotesIcon'
import { errorText, getStandup } from '../api/client'
import { useNotesContext } from '../contexts/NotesContext'
import { detectSecrets, formatNoteClock, liveNoteSeconds, parseSmartNoteCapture, showInTodayDrawer } from '../notes'
import type { DevNote, SchedulerStatus } from '../types'
import { SlidingTabs } from './SlidingTabs'
import { StatusBadge } from './StatusBadge'

type Props = {
  dueNotes: SchedulerStatus['dueNotes']
  activeIssueKey: string | null
  contextKeys: string[]
  onRemindersAcked: () => void
  onWorklogQueued: () => void
  onOpenFullNotes: (noteId?: string) => void
  onOpenTask: (key: string) => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

type WidgetTab = 'today' | 'context' | 'pinned' | 'all'
type WidgetMode = 'collapsed' | 'open' | 'hud'
type DockSide = 'left' | 'right' | null
type AnchorPos = { right: number; bottom: number; dockSide: DockSide }
type FocusSession = { noteId: string; endAtMs: number; minutes: number }

const POS_STORAGE_KEY = 'orchestrator-note-widget-pos'
const DEFAULT_POS: AnchorPos = { right: 20, bottom: 64, dockSide: null }
const EDGE_SNAP_PX = 28

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function loadSavedPos(): AnchorPos {
  try {
    const raw = localStorage.getItem(POS_STORAGE_KEY)
    if (!raw) return DEFAULT_POS
    const parsed = JSON.parse(raw) as { right?: unknown; bottom?: unknown; dockSide?: unknown }
    if (typeof parsed.right === 'number' && typeof parsed.bottom === 'number') {
      const dockSide: DockSide = parsed.dockSide === 'left' || parsed.dockSide === 'right' ? parsed.dockSide : null
      return {
        right: clamp(parsed.right, 12, Math.max(12, window.innerWidth - 180)),
        bottom: clamp(parsed.bottom, 12, Math.max(12, window.innerHeight - 64)),
        dockSide,
      }
    }
  } catch {
    // Ignore invalid localStorage
  }
  return DEFAULT_POS
}

function savePos(pos: AnchorPos): void {
  try {
    localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(pos))
  } catch {
    // Ignore localStorage quota error
  }
}

export function FloatingNoteAssistant({
  dueNotes,
  activeIssueKey,
  contextKeys,
  onRemindersAcked,
  onWorklogQueued,
  onOpenFullNotes,
  onOpenTask,
  onNotify,
}: Props) {
  const {
    activeNotes: notes,
    openNotes,
    runningNote,
    today,
    openAssistantTick,
    refreshNotes,
    addNote,
    editNote,
    toggleNoteTimer,
    ackReminder: ackNoteReminderAction,
    snoozeReminder: snoozeNoteReminderAction,
    clearDone,
    queueWorklog,
    saveCheckpoint,
    reorder,
    setOptimisticNotes,
  } = useNotesContext()

  const [mode, setMode] = useState<WidgetMode>('collapsed')
  const [tab, setTab] = useState<WidgetTab>('today')
  const [showClosed, setShowClosed] = useState(false)
  const [draft, setDraft] = useState('')
  const [maskDraftSecrets, setMaskDraftSecrets] = useState(false)
  const [saving, setSaving] = useState(false)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  const [queueKeyPromptId, setQueueKeyPromptId] = useState<string | null>(null)
  const [queueKeyDraft, setQueueKeyDraft] = useState('')
  const [checkpointOpen, setCheckpointOpen] = useState(false)
  const [checkpointDraft, setCheckpointDraft] = useState('')
  const [checkpointSaving, setCheckpointSaving] = useState(false)
  const [focusSession, setFocusSession] = useState<FocusSession | null>(null)
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [bubbleDragging, setBubbleDragging] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [pos, setPos] = useState<AnchorPos>(loadSavedPos)

  const lastOpenTickRef = useRef(openAssistantTick)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const dragState = useRef<{
    startX: number
    startY: number
    origRight: number
    origBottom: number
    moved: boolean
  } | null>(null)

  const isSlashMode = draft.trimStart().startsWith('/')
  const smartPreview = !isSlashMode && draft.trim() ? parseSmartNoteCapture(draft) : null
  const draftSecrets = useMemo(() => (draft.trim() ? detectSecrets(draft) : []), [draft])

  useEffect(() => {
    if (openAssistantTick === lastOpenTickRef.current) return
    lastOpenTickRef.current = openAssistantTick
    setMode((cur) => (cur === 'open' ? 'collapsed' : 'open'))
  }, [openAssistantTick])

  useEffect(() => {
    if (tab === 'context' && !activeIssueKey) {
      setTab('today')
    }
  }, [activeIssueKey, tab])

  useEffect(() => {
    if (mode !== 'open') return
    inputRef.current?.focus()
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setMode('collapsed')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode])

  useEffect(() => {
    function onResize() {
      setPos((current) => ({
        ...current,
        right: clamp(current.right, 12, Math.max(12, window.innerWidth - 180)),
        bottom: clamp(current.bottom, 12, Math.max(12, window.innerHeight - 64)),
      }))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const urgentCount = useMemo(() => openNotes.filter((note) => note.category === 'urgent').length, [openNotes])
  const overdueCount = useMemo(() => openNotes.filter((note) => note.overdueDays > 0).length, [openNotes])

  useEffect(() => {
    if (!runningNote && !focusSession) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [runningNote, focusSession])

  useEffect(() => {
    if (mode === 'hud' && !runningNote && !focusSession) {
      setMode('collapsed')
    }
  }, [focusSession, mode, runningNote])

  useEffect(() => {
    if (!focusSession) return
    if (now < focusSession.endAtMs) return
    const mins = focusSession.minutes
    setFocusSession(null)
    onNotify(`Hoàn tất phiên Focus ${mins} phút!`, 'ok')
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification('Dev Orchestrator · Focus', { body: `Đã hết phiên tập trung ${mins} phút.` })
      } catch {
        // Ignore blocked browser notification
      }
    }
  }, [focusSession, now, onNotify])

  const filteredNotes = useMemo(() => {
    const base = showClosed ? notes : openNotes
    if (tab === 'today') {
      return base.filter((note) =>
        showClosed ? note.targetDate === today || note.overdueDays > 0 : showInTodayDrawer(note, today),
      )
    }
    if (tab === 'context' && activeIssueKey) {
      return base.filter((note) => note.linkedIssueKey === activeIssueKey)
    }
    if (tab === 'pinned') {
      return base.filter((note) => note.pinned || note.category === 'urgent')
    }
    return base
  }, [activeIssueKey, notes, openNotes, showClosed, tab, today])

  const todayContextCounts = useMemo(() => {
    if (!activeIssueKey) return 0
    return openNotes.filter((note) => note.linkedIssueKey === activeIssueKey).length
  }, [activeIssueKey, openNotes])

  async function runAction(action: () => Promise<unknown>) {
    try {
      await action()
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function runSlashCommand(rawCommand: string): Promise<boolean> {
    const cmd = rawCommand.trim()
    if (/^\/standup\b/i.test(cmd)) {
      await copyStandup()
      setDraft('')
      return true
    }
    if (/^\/clear\b/i.test(cmd)) {
      const res = await clearDone()
      setDraft('')
      setShowClosed(false)
      onNotify(
        res.clearedCount > 0 ? `Đã dọn ${res.clearedCount} việc đã xong vào Lưu trữ` : 'Không có việc đã Done cần dọn',
        'ok',
      )
      return true
    }
    const focusMatch = /^\/focus(?:\s+(\d+)m?)?(?:\s+(.+))?$/i.exec(cmd)
    if (focusMatch) {
      const minutes = Math.max(1, Math.min(180, Number(focusMatch[1] || 25)))
      const inlineTitle = (focusMatch[2] ?? '').trim()
      let target: DevNote | null = null
      if (inlineTitle) {
        target = await addNote({ rawInput: inlineTitle })
      } else {
        target = runningNote ?? filteredNotes.find((n) => n.status !== 'done' && n.status !== 'skipped') ?? openNotes[0] ?? null
      }
      if (!target) {
        onNotify('Chưa có việc nào để Focus. Gõ `/focus 25m Tên việc` để tạo và chạy luôn.', 'err')
        return true
      }
      await toggleNoteTimer(target.id, 'start')
      setDraft('')
      setFocusSession({ noteId: target.id, endAtMs: Date.now() + minutes * 60_000, minutes })
      setMode('hud')
      onNotify(`Focus ${minutes}m: ${target.title}`, 'ok')
      return true
    }
    if (cmd.startsWith('/')) {
      onNotify('Lệnh hỗ trợ: /standup · /clear · /focus 25m', 'err')
      return true
    }
    return false
  }

  async function submitQuickNote() {
    const text = draft
    if (!text.trim() || saving) return
    setSaving(true)
    try {
      if (text.trimStart().startsWith('/')) {
        await runSlashCommand(text)
        return
      }
      await addNote({ rawInput: text, maskSecrets: maskDraftSecrets })
      setDraft('')
      setMaskDraftSecrets(false)
      inputRef.current?.focus()
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function ackReminder(id: string) {
    try {
      await ackNoteReminderAction(id)
      onRemindersAcked()
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function snoozeReminder(id: string, minutes: number) {
    try {
      await snoozeNoteReminderAction(id, minutes)
      onRemindersAcked()
      onNotify(`Đã hoãn nhắc thêm ${minutes >= 60 ? `${minutes / 60} giờ` : `${minutes} phút`}`, 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function queueTo9h(note: DevNote, keyOverride?: string) {
    try {
      const res = await queueWorklog(note.id, keyOverride)
      setQueueKeyPromptId(null)
      setQueueKeyDraft('')
      onWorklogQueued()
      onNotify(`Đã nạp vào Daily Logwork (${res.issueKey})`, 'ok')
    } catch (error) {
      const msg = errorText(error)
      if (!keyOverride && !note.linkedIssueKey) {
        setQueueKeyPromptId(note.id)
        setQueueKeyDraft(activeIssueKey ?? '')
      } else {
        onNotify(msg, 'err')
      }
    }
  }

  async function submitCheckpoint() {
    const text = checkpointDraft.trim()
    if (!text || checkpointSaving) return
    setCheckpointSaving(true)
    try {
      const created = await saveCheckpoint({
        title: text,
        linkedIssueKey: /#[A-Z0-9]+-\d+/i.test(text) ? undefined : activeIssueKey,
      })
      setCheckpointDraft('')
      setCheckpointOpen(false)
      onNotify(`Đã chốt sang ${created.targetDate} (ghim sẵn)`, 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setCheckpointSaving(false)
    }
  }

  async function copyTextContent(text: string, message = 'Đã copy nội dung') {
    try {
      await navigator.clipboard.writeText(text)
      onNotify(message, 'ok')
    } catch {
      onNotify('Không copy được clipboard', 'err')
    }
  }

  async function copyStandup() {
    try {
      const data = await getStandup(today)
      if (!data.summary.trim()) {
        onNotify('Hôm nay chưa có mục standup', 'err')
        return
      }
      await copyTextContent(data.summary, 'Đã copy standup hôm nay')
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  function appendContextKey(key: string) {
    const token = `#${key}`
    if (draft.toUpperCase().includes(token.toUpperCase())) return
    const next = draft.trim() ? `${draft.replace(/\s+$/, '')} ${token}` : `${token} `
    setDraft(next)
    inputRef.current?.focus()
  }

  function toggleExpand(noteId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(noteId)) next.delete(noteId)
      else next.add(noteId)
      return next
    })
  }

  function startDragBubble(event: React.PointerEvent<HTMLElement>) {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('[data-no-drag="true"]')) return
    dragState.current = {
      startX: event.clientX,
      startY: event.clientY,
      origRight: pos.dockSide === 'right' ? 0 : pos.dockSide === 'left' ? window.innerWidth - 150 : pos.right,
      origBottom: pos.bottom,
      moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function onDragMoveBubble(event: React.PointerEvent<HTMLElement>) {
    const state = dragState.current
    if (!state) return
    const dx = event.clientX - state.startX
    const dy = event.clientY - state.startY
    if (!state.moved && Math.hypot(dx, dy) < 5) return
    state.moved = true
    setBubbleDragging(true)

    const width = window.innerWidth
    const nextRight = clamp(state.origRight - dx, 0, Math.max(0, width - 140))
    const nextBottom = clamp(state.origBottom - dy, 12, Math.max(12, window.innerHeight - 64))
    let dockSide: DockSide = null
    if (nextRight <= EDGE_SNAP_PX) dockSide = 'right'
    else if (width - nextRight - 140 <= EDGE_SNAP_PX || event.clientX <= EDGE_SNAP_PX + 24) dockSide = 'left'

    setPos({
      right: dockSide ? (dockSide === 'right' ? 12 : Math.max(12, width - 170)) : clamp(nextRight, 12, Math.max(12, width - 170)),
      bottom: nextBottom,
      dockSide,
    })
  }

  function endDragBubble(event: React.PointerEvent<HTMLElement>, fallbackOnClick: () => void) {
    const state = dragState.current
    dragState.current = null
    setBubbleDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (!state) return
    if (state.moved) {
      savePos(pos)
      return
    }
    fallbackOnClick()
  }

  const canReorder = tab === 'today' && !showClosed && filteredNotes.length > 1

  async function handleDropReorder(targetId: string) {
    if (!draggedId || draggedId === targetId || !canReorder) {
      setDraggedId(null)
      setDragOverId(null)
      return
    }
    const visibleIds = filteredNotes.map((item) => item.id)
    const fromIdx = visibleIds.indexOf(draggedId)
    const toIdx = visibleIds.indexOf(targetId)
    if (fromIdx < 0 || toIdx < 0) return

    const reorderedVisibleIds = [...visibleIds]
    const [movedId] = reorderedVisibleIds.splice(fromIdx, 1)
    reorderedVisibleIds.splice(toIdx, 0, movedId!)

    const visibleSet = new Set(reorderedVisibleIds)
    const tailIds = notes.filter((n) => !visibleSet.has(n.id)).map((n) => n.id)
    const fullOrder = [...reorderedVisibleIds, ...tailIds]

    setDraggedId(null)
    setDragOverId(null)

    const orderIndex = new Map(fullOrder.map((id, idx) => [id, idx]))
    setOptimisticNotes((prev) => [...prev].sort((l, r) => (orderIndex.get(l.id) ?? 999) - (orderIndex.get(r.id) ?? 999)))

    try {
      await reorder(fullOrder)
    } catch (error) {
      onNotify(errorText(error), 'err')
      void refreshNotes()
    }
  }

  const dueReminders = dueNotes
  const isOpen = mode === 'open'
  const runningClock = runningNote ? formatNoteClock(liveNoteSeconds(runningNote, now)) : null
  const focusRemainingSec = focusSession ? Math.max(0, Math.ceil((focusSession.endAtMs - now) / 1000)) : null

  const availableContextChips = contextKeys.filter((key) => !draft.toUpperCase().includes(`#${key.toUpperCase()}`)).slice(0, 2)

  const cardStyle: React.CSSProperties =
    pos.dockSide === 'left'
      ? { left: 16, bottom: clamp(pos.bottom, 12, Math.max(12, window.innerHeight - 560)) }
      : { right: clamp(pos.dockSide === 'right' ? 16 : pos.right, 12, Math.max(12, window.innerWidth - 404)), bottom: clamp(pos.bottom, 12, Math.max(12, window.innerHeight - 560)) }

  if (mode === 'hud' && (runningNote || focusSession)) {
    const hudNote = runningNote ?? notes.find((n) => n.id === focusSession?.noteId) ?? null
    return (
      <div
        onPointerDown={startDragBubble}
        onPointerMove={onDragMoveBubble}
        onPointerUp={(event) => endDragBubble(event, () => setMode('open'))}
        style={
          pos.dockSide === 'left'
            ? { left: 16, bottom: pos.bottom }
            : { right: clamp(pos.dockSide === 'right' ? 16 : pos.right, 12, Math.max(12, window.innerWidth - 340)), bottom: pos.bottom }
        }
        className="fixed z-40 inline-flex h-10 max-w-[calc(100vw-24px)] cursor-grab select-none items-center gap-2 rounded-full border border-[#E5DFD3] bg-[#FFFDF8] px-3 shadow-[0_10px_28px_rgba(17,17,17,0.12),0_1px_4px_rgba(17,17,17,0.06)] active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
      >
        <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#1D8BF1]" />
        <span className="shrink-0 font-mono text-[12px] font-semibold tabular-nums text-[#1D4ED8] dark:text-sky-400">
          {focusRemainingSec != null ? `${formatNoteClock(focusRemainingSec)}` : runningClock}
        </span>
        <span className="max-w-[180px] truncate text-[12.5px] font-medium text-[#111111] dark:text-zinc-100" title={hudNote?.title}>
          {hudNote?.title ?? 'Đang tập trung'}
        </span>
        {hudNote ? (
          <div className="flex items-center gap-1" data-no-drag="true">
            <button
              type="button"
              onClick={() => void runAction(() => toggleNoteTimer(hudNote.id, hudNote.running ? 'pause' : 'start'))}
              title={hudNote.running ? 'Tạm dừng' : 'Tiếp tục'}
              aria-label={hudNote.running ? 'Tạm dừng đồng hồ' : 'Tiếp tục đồng hồ'}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#EFE9DC] text-[#111111] hover:bg-[#E4DEC9] dark:bg-zinc-800 dark:text-zinc-100"
            >
              {hudNote.running ? <Pause size={12} strokeWidth={1.5} /> : <Play size={12} strokeWidth={1.5} />}
            </button>
            <button
              type="button"
              onClick={() => {
                setFocusSession(null)
                void runAction(() => editNote(hudNote.id, { status: 'done' }))
                setMode('collapsed')
              }}
              title="Hoàn thành ngay"
              aria-label="Hoàn thành ghi chú ngay"
              className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#F0FDF4] text-[#166534] hover:bg-[#DCFCE7]"
            >
              <Check size={13} strokeWidth={1.5} />
            </button>
          </div>
        ) : null}
        <button
          type="button"
          data-no-drag="true"
          onClick={() => setMode('open')}
          title="Mở Quick Note"
          aria-label="Mở Quick Note"
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#71717A] hover:bg-[#EFE9DC] hover:text-[#111111] dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <Maximize2 size={12} strokeWidth={1.5} />
        </button>
      </div>
    )
  }

  if (mode === 'open') {
    return (
      <section
        role="dialog"
        aria-label="Quick Note"
        style={cardStyle}
        className="fixed z-40 flex max-h-[552px] w-[400px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[16px] border border-[#E5DFD3] bg-[#FFFDF8] shadow-[0_18px_44px_rgba(17,17,17,0.12),0_2px_8px_rgba(17,17,17,0.05)] dark:border-zinc-700 dark:bg-zinc-950"
      >
        <div className="h-[3px] w-full bg-gradient-to-r from-[#18181B] via-[#1D8BF1] to-[#E5DFD3]" />

        <header className="flex items-center gap-2 border-b border-[#EFE9DC] bg-[#FAF6EC] px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EFE9DC] text-[#111111] dark:bg-zinc-800 dark:text-zinc-100">
            <DevNotesIcon size={16} strokeWidth={1.5} active={isOpen} hasAlert={dueReminders.length > 0} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">Quick Note</h2>
              <span className="rounded-full bg-[#EFE9DC] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                {openNotes.length}
              </span>
            </div>
            <p className="truncate text-[11px] text-[#71717A] dark:text-zinc-400">
              {activeIssueKey ? `Ngữ cảnh hiện tại: ${activeIssueKey}` : 'Dev Notes · Ghi chú & Nhắc việc'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setMode('collapsed')
              onOpenFullNotes()
            }}
            title="Mở trang Dev Notes đầy đủ"
            className="inline-flex h-7 items-center gap-1 rounded-full bg-[#EFE9DC] px-2.5 text-[11.5px] font-medium text-[#111111] transition-colors hover:bg-[#E5DEC9] dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
          >
            <span>Đầy đủ</span>
            <ArrowUpRight size={13} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={() => setMode('collapsed')}
            aria-label="Thu gọn Quick Note"
            title="Thu gọn (Esc)"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#71717A] transition-colors hover:bg-[#EFE9DC] hover:text-[#111111] dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <Minus size={15} strokeWidth={1.75} />
          </button>
        </header>

        {dueNotes.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2 text-[12px] text-[#92400E]">
            <Bell size={14} strokeWidth={1.75} className="shrink-0 text-[#D97706]" />
            <span className="min-w-0 flex-1 truncate font-medium" title={dueNotes[0]!.title}>
              {dueNotes[0]!.title}
              {dueNotes.length > 1 ? ` (+${dueNotes.length - 1})` : ''}
            </span>
            <button
              type="button"
              onClick={() => void snoozeReminder(dueNotes[0]!.id, 15)}
              title="Hoãn nhắc 15 phút"
              className="btn btn-xs border-[#FDE68A] bg-white px-2 text-[#92400E] hover:bg-[#FEF3C7]"
            >
              +15p
            </button>
            <button
              type="button"
              onClick={() => void snoozeReminder(dueNotes[0]!.id, 60)}
              title="Hoãn nhắc 1 giờ"
              className="btn btn-xs border-[#FDE68A] bg-white px-2 text-[#92400E] hover:bg-[#FEF3C7]"
            >
              +1h
            </button>
            <button
              type="button"
              onClick={() => void ackReminder(dueNotes[0]!.id)}
              className="btn btn-xs border-[#FDE68A] bg-white px-2 text-[#92400E] hover:bg-[#FEF3C7]"
            >
              Đã xem
            </button>
          </div>
        ) : runningNote ? (
          <div className="flex items-center gap-2 border-b border-[#BFDBFE] bg-[#EFF6FF] px-4 py-2 text-[12px] text-[#1D4ED8]">
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[#1D8BF1]" />
            <span className="min-w-0 flex-1 truncate font-medium">{runningNote.title}</span>
            <span className="shrink-0 font-mono text-[11.5px] font-semibold tabular-nums">
              {focusRemainingSec != null ? `Focus ${formatNoteClock(focusRemainingSec)}` : runningClock}
            </span>
            <button
              type="button"
              onClick={() => setMode('hud')}
              title="Thu gọn thành thanh Focus HUD 1 dòng"
              className="btn btn-xs border-[#BFDBFE] bg-white px-2 text-[#1D4ED8]"
            >
              <Minimize2 size={11} strokeWidth={1.75} />
              <span>HUD</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setFocusSession(null)
                void runAction(() => toggleNoteTimer(runningNote.id, 'pause'))
              }}
              className="btn btn-xs border-[#BFDBFE] bg-white px-2 text-[#1D4ED8]"
            >
              Dừng
            </button>
          </div>
        ) : urgentCount > 0 || overdueCount > 0 ? (
          <div className="flex items-center gap-2 border-b border-[#EFE9DC] bg-[#F7F3E8] px-4 py-1.5 text-[11.5px] text-[#52525B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
            <Sparkles size={13} strokeWidth={1.5} className="shrink-0 text-[#D97706]" />
            <span>
              Ưu tiên:{' '}
              {[urgentCount > 0 ? `${urgentCount} gấp` : null, overdueCount > 0 ? `${overdueCount} tồn ngày` : null]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        ) : null}

        <div className="border-b border-[#EFE9DC] bg-[#FFFDF8] px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-950">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void submitQuickNote()
            }}
            className="flex items-start gap-2"
          >
            <textarea
              ref={inputRef}
              rows={draft.includes('\n') ? Math.min(4, draft.split('\n').length) : 1}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void submitQuickNote()
                }
              }}
              placeholder="Ghi nhanh (#KEY-123 · #tag · @14:30) / dán code · /standup"
              className="field min-h-[34px] flex-1 resize-none border-[#E5DFD3] bg-white py-1.5 text-[12.5px] leading-5 dark:border-zinc-700 dark:bg-zinc-900"
            />
            <button
              type="submit"
              disabled={!draft.trim() || saving}
              className="btn btn-primary h-[34px] shrink-0 rounded-full px-3"
              title="Lưu ghi chú (Enter)"
            >
              <Plus size={14} strokeWidth={1.75} />
            </button>
          </form>

          {isSlashMode ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
              <Terminal size={12} strokeWidth={1.6} className="text-[#52525B]" />
              {(
                [
                  { cmd: '/standup', label: '/standup' },
                  { cmd: '/clear', label: '/clear' },
                  { cmd: '/focus 25m', label: '/focus 25m' },
                ] as const
              ).map((entry) => (
                <button
                  key={entry.cmd}
                  type="button"
                  onClick={() => void runSlashCommand(entry.cmd)}
                  className="rounded-full border border-[#E5DFD3] bg-[#FAF6EC] px-2 py-0.5 font-mono text-[11px] text-[#3F3F46] hover:border-[#18181B] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                >
                  {entry.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {availableContextChips.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => appendContextKey(key)}
                  className="inline-flex items-center gap-1 rounded-full border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[#1D4ED8] hover:bg-[#DBEAFE]"
                >
                  + #{key}
                </button>
              ))}
              {smartPreview ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {smartPreview.category === 'urgent' ? (
                    <StatusBadge tone="danger" surface="white">Gấp</StatusBadge>
                  ) : smartPreview.category === 'tech' ? (
                    <StatusBadge tone="info" surface="white">Tech ({smartPreview.body.split('\n').length} dòng)</StatusBadge>
                  ) : null}
                  {smartPreview.linkedIssueKey ? (
                    <StatusBadge tier="neutral" tone="neutral" dot={false}>
                      #{smartPreview.linkedIssueKey}
                    </StatusBadge>
                  ) : null}
                  {smartPreview.tags.map((tag) => (
                    <span key={tag} className="rounded-full bg-[#EFE9DC] px-1.5 py-0.5 font-mono text-[10px] text-[#52525B]">
                      #{tag}
                    </span>
                  ))}
                  {smartPreview.remindAt ? (
                    <StatusBadge tier="neutral" tone="info">
                      {smartPreview.remindAt.slice(11, 16)}
                    </StatusBadge>
                  ) : null}
                </div>
              ) : null}
              {draftSecrets.length > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 text-[10.5px] text-[#92400E]">
                  <ShieldAlert size={11} />
                  <span>{draftSecrets[0]!.label}</span>
                  <button
                    type="button"
                    onClick={() => setMaskDraftSecrets((v) => !v)}
                    className="font-semibold underline"
                  >
                    {maskDraftSecrets ? 'Sẽ che' : 'Che token'}
                  </button>
                </span>
              ) : null}
            </div>
          )}

          <div className="mt-2.5 flex items-center justify-between gap-2">
            <SlidingTabs
              variant="pill"
              value={tab}
              onChange={setTab}
              ariaLabel="Lọc ghi chú nhanh"
              className="!bg-[#EFE9DC] dark:!bg-zinc-900"
              options={[
                { id: 'today', label: 'Hôm nay' },
                ...(activeIssueKey ? [{ id: 'context' as const, label: `Task (${todayContextCounts})` }] : []),
                { id: 'pinned', label: 'Ghim' },
                { id: 'all', label: 'Tất cả' },
              ]}
            />
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#71717A]">
              <input
                type="checkbox"
                checked={showClosed}
                onChange={(event) => setShowClosed(event.target.checked)}
              />
              <span>Đã xong</span>
            </label>
          </div>
        </div>

        <ul key={tab} className="scroll-stable panel-enter min-h-0 flex-1 divide-y divide-[#F0EBE0] overflow-y-auto px-4 py-1 dark:divide-zinc-800">
          {filteredNotes.length === 0 ? (
            <li className="py-8 text-center text-[12.5px] text-[#71717A]">
              {tab === 'context' && activeIssueKey
                ? `Chưa có ghi chú nào gắn với #${activeIssueKey}.`
                : tab === 'pinned'
                  ? 'Chưa có ghi chú ghim hoặc Gấp.'
                  : 'Chưa có ghi chú nào. Gõ hoặc dán nhiều dòng rồi Enter.'}
            </li>
          ) : (
            filteredNotes.map((note) => {
              const seconds = liveNoteSeconds(note, now)
              const closed = note.status === 'done' || note.status === 'skipped'
              const expanded = expandedIds.has(note.id)
              const hasDetails =
                Boolean(note.body.trim()) ||
                note.checklist.length > 0 ||
                note.category === 'tech' ||
                Boolean(note.gitContext)
              const eligibleWorklog = !note.loggedToWorklog && (note.status === 'done' || seconds > 0)
              const isDropTarget = dragOverId === note.id && draggedId !== note.id
              return (
                <li
                  key={note.id}
                  draggable={canReorder}
                  onDragStart={() => setDraggedId(note.id)}
                  onDragOver={(event) => {
                    if (!canReorder) return
                    event.preventDefault()
                    if (dragOverId !== note.id) setDragOverId(note.id)
                  }}
                  onDragLeave={() => {
                    if (dragOverId === note.id) setDragOverId(null)
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    void handleDropReorder(note.id)
                  }}
                  onDragEnd={() => {
                    setDraggedId(null)
                    setDragOverId(null)
                  }}
                  className={`group py-2.5 transition-colors ${isDropTarget ? 'border-t-2 border-t-[#1D8BF1] bg-[#FAF6EC]' : ''}`}
                >
                  <div className="flex items-center gap-1.5">
                    {canReorder ? (
                      <span
                        title="Kéo thả sắp xếp thứ tự"
                        className="inline-flex cursor-grab text-[#D4CFC2] opacity-60 group-hover:opacity-100 hover:text-[#71717A] active:cursor-grabbing"
                      >
                        <GripVertical size={13} />
                      </span>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => void runAction(() => editNote(note.id, { status: note.status === 'done' ? 'todo' : 'done' }))}
                      title={note.status === 'done' ? 'Mở lại' : 'Hoàn thành'}
                      className="inline-flex shrink-0 text-[#71717A] hover:text-[#111111]"
                    >
                      {note.status === 'done' ? (
                        <CircleCheck size={16} strokeWidth={1.75} className="text-[#22C55E]" />
                      ) : (
                        <CircleDashed size={16} strokeWidth={1.5} />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => (hasDetails ? toggleExpand(note.id) : undefined)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span
                        className={`block truncate text-[13px] font-medium ${
                          note.status === 'done' ? 'text-[#9CA3AF] line-through' : 'text-[#111111] dark:text-zinc-100'
                        }`}
                        title={note.title}
                      >
                        {note.title}
                      </span>
                    </button>

                    {note.secretWarnings && note.secretWarnings.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => void runAction(() => editNote(note.id, { maskSecrets: true }))}
                        title="Phát hiện token — bấm để Che token"
                        className="inline-flex items-center gap-0.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] font-medium text-[#92400E]"
                      >
                        <ShieldAlert size={10} />
                        <span>Che</span>
                      </button>
                    ) : null}
                    {!closed && note.category === 'urgent' ? <StatusBadge tone="danger">Gấp</StatusBadge> : null}
                    {!closed && note.overdueDays > 0 && note.category !== 'urgent' ? (
                      <StatusBadge tone="warning">Tồn {note.overdueDays}d</StatusBadge>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => void runAction(() => editNote(note.id, { pinned: !note.pinned }))}
                      title={note.pinned ? 'Bỏ ghim' : 'Ghim'}
                      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors ${
                        note.pinned ? 'bg-[#EFF6FF] text-[#1D8BF1]' : 'text-[#9CA3AF] hover:bg-[#EFE9DC] hover:text-[#52525B]'
                      }`}
                    >
                      <Pin size={13} strokeWidth={1.6} />
                    </button>

                    {!closed ? (
                      <button
                        type="button"
                        onClick={() => void runAction(() => toggleNoteTimer(note.id, note.running ? 'pause' : 'start'))}
                        title={note.running ? 'Tạm dừng' : 'Bấm giờ'}
                        className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] tabular-nums transition-colors ${
                          note.running ? 'bg-[#EFF6FF] font-medium text-[#1D4ED8]' : 'text-[#71717A] hover:bg-[#EFE9DC] hover:text-[#111111]'
                        }`}
                      >
                        {note.running ? <Pause size={12} strokeWidth={1.75} /> : <Play size={12} strokeWidth={1.75} />}
                        {seconds > 0 || note.running ? <span>{formatNoteClock(seconds)}</span> : null}
                      </button>
                    ) : seconds > 0 ? (
                      <span className="shrink-0 text-[11px] tabular-nums text-[#71717A]">{formatNoteClock(seconds)}</span>
                    ) : null}

                    {hasDetails ? (
                      <button
                        type="button"
                        onClick={() => toggleExpand(note.id)}
                        aria-label={expanded ? 'Thu gọn chi tiết' : 'Mở rộng chi tiết'}
                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[#9CA3AF] hover:text-[#111111]"
                      >
                        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </button>
                    ) : null}
                  </div>

                  {note.linkedIssueKey ||
                  note.kind === 'breadcrumb' ||
                  note.tags.length > 0 ||
                  note.remindAt ||
                  eligibleWorklog ||
                  note.queuedForWorklog ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-6">
                      {note.kind === 'breadcrumb' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#EFF6FF] px-1.5 py-0.5 text-[10px] font-medium text-[#1D4ED8]">
                          <GitBranch size={10} />
                          <span>WIP</span>
                        </span>
                      ) : null}
                      {note.linkedIssueKey ? (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenTask(note.linkedIssueKey!)
                            setMode('collapsed')
                          }}
                          title={`Mở ${note.linkedIssueKey} trong Task Workspace`}
                          className="inline-flex items-center rounded border border-[#E5DFD3] bg-white px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[#3F3F46] hover:border-[#1D8BF1] hover:text-[#1D4ED8] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                        >
                          #{note.linkedIssueKey}
                        </button>
                      ) : null}
                      {note.tags.slice(0, 3).map((tag) => (
                        <span key={tag} className="rounded-full bg-[#EFE9DC] px-1.5 py-0.5 font-mono text-[10px] text-[#52525B] dark:bg-zinc-800 dark:text-zinc-400">
                          #{tag}
                        </span>
                      ))}
                      {note.remindAt && !closed ? (
                        <span className="inline-flex items-center gap-1 text-[10.5px] tabular-nums text-[#71717A]">
                          <Clock size={10} />
                          <span>{note.remindAt.slice(11, 16)}</span>
                        </span>
                      ) : null}
                      {note.queuedForWorklog && !note.loggedToWorklog ? (
                        <button
                          type="button"
                          onClick={() => void runAction(() => editNote(note.id, { queuedForWorklog: false })).then(onWorklogQueued)}
                          title="Đã nạp vào danh sách Daily Logwork (bấm để hủy)"
                          className="inline-flex items-center gap-1 rounded-full border border-[#BBF7D0] bg-[#F0FDF4] px-2 py-0.5 text-[10.5px] font-medium text-[#166534]"
                        >
                          <Check size={10} strokeWidth={2} />
                          <span>Đã nạp 9h</span>
                        </button>
                      ) : eligibleWorklog ? (
                        <button
                          type="button"
                          onClick={() => void queueTo9h(note)}
                          className="inline-flex items-center rounded-full border border-[#E5DFD3] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#3F3F46] hover:border-[#18181B] hover:text-[#111111] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                        >
                          + Vào 9h
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {queueKeyPromptId === note.id ? (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault()
                        if (!queueKeyDraft.trim()) return
                        void queueTo9h(note, queueKeyDraft)
                      }}
                      className="mt-1.5 flex items-center gap-1.5 pl-6"
                    >
                      <input
                        value={queueKeyDraft}
                        onChange={(event) => setQueueKeyDraft(event.target.value.toUpperCase())}
                        placeholder="ACME-1042"
                        className="field h-6 w-28 bg-white font-mono text-[11px] uppercase"
                        autoFocus
                      />
                      <button type="submit" className="btn btn-xs btn-primary">Nạp</button>
                      <button type="button" onClick={() => setQueueKeyPromptId(null)} className="btn btn-xs btn-ghost">Hủy</button>
                    </form>
                  ) : null}

                  {expanded ? (
                    <div className="ml-6 mt-2 space-y-2 rounded-[10px] border border-[#EFE9DC] bg-white p-2.5 text-[12px] text-[#52525B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                      {note.gitContext ? (
                        <p className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#1D4ED8] dark:text-sky-400">
                          <GitBranch size={11} />
                          <span>{note.gitContext.branch}</span>
                        </p>
                      ) : null}
                      {note.body.trim() ? (
                        note.category === 'tech' ? (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] text-[#71717A]">
                              <span className="font-medium">Code / Log</span>
                              <button
                                type="button"
                                onClick={() => void copyTextContent(note.body, 'Đã copy đoạn code/log')}
                                className="btn btn-xs bg-[#FAF6EC]"
                              >
                                <Copy size={11} strokeWidth={1.5} />
                                <span>Copy</span>
                              </button>
                            </div>
                            <pre className="max-h-36 overflow-auto rounded-lg border border-[#EFE9DC] bg-[#FBF8F1] p-2 font-mono text-[11px] leading-4 text-[#18181B] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100">
                              {note.body}
                            </pre>
                          </div>
                        ) : (
                          <p className="whitespace-pre-wrap leading-5">{note.body.trim()}</p>
                        )
                      ) : null}
                      {note.checklist.length > 0 ? (
                        <ul className="space-y-1">
                          {note.checklist.map((item) => (
                            <li key={item.id}>
                              <label className="inline-flex cursor-pointer items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={item.done}
                                  onChange={() =>
                                    void runAction(() =>
                                      editNote(note.id, {
                                        checklist: note.checklist.map((entry) =>
                                          entry.id === item.id ? { ...entry, done: !entry.done } : entry,
                                        ),
                                      }),
                                    )
                                  }
                                />
                                <span className={item.done ? 'text-[#9CA3AF] line-through' : 'text-[#27272A] dark:text-zinc-200'}>{item.text}</span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      <div className="flex items-center justify-between gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setMode('collapsed')
                            onOpenFullNotes(note.id)
                          }}
                          className="text-[11px] font-medium text-[#1D8BF1] hover:underline"
                        >
                          Mở chi tiết trong Sổ
                        </button>
                        {!closed ? (
                          <button
                            type="button"
                            onClick={() => void runAction(() => editNote(note.id, { status: 'done' }))}
                            className="btn btn-xs btn-soft"
                          >
                            <Check size={12} strokeWidth={1.75} />
                            <span>Xong</span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </li>
              )
            })
          )}
        </ul>

        {checkpointOpen ? (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void submitCheckpoint()
            }}
            className="border-t border-[#EFE9DC] bg-[#FAF6EC] px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-medium text-[#3F3F46] dark:text-zinc-300">
              <span>Chốt điểm dừng cho sáng mai</span>
              {activeIssueKey ? <span className="font-mono text-[#1D4ED8]">#{activeIssueKey}</span> : null}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                value={checkpointDraft}
                onChange={(event) => setCheckpointDraft(event.target.value)}
                placeholder="Đang dở chỗ nào, sáng mai mở máy làm gì trước..."
                className="field h-8 flex-1 border-[#E5DFD3] bg-white text-[12px]"
                autoFocus
              />
              <button type="submit" disabled={!checkpointDraft.trim() || checkpointSaving} className="btn btn-xs btn-primary">
                Lưu
              </button>
              <button type="button" onClick={() => setCheckpointOpen(false)} className="btn btn-xs btn-ghost">
                Hủy
              </button>
            </div>
          </form>
        ) : null}

        <footer className="flex items-center justify-between gap-2 border-t border-[#EFE9DC] bg-[#FAF6EC] px-4 py-2 text-[11.5px] text-[#71717A] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => void copyStandup()} className="btn btn-xs bg-white">
              <Copy size={12} strokeWidth={1.5} />
              <span>Copy Standup</span>
            </button>
            <button
              type="button"
              onClick={() => setCheckpointOpen((v) => !v)}
              title="Lưu điểm dừng cuối ngày sang ngày làm việc tiếp theo"
              className="btn btn-xs bg-white"
            >
              <BookmarkCheck size={12} strokeWidth={1.5} />
              <span>Chốt ngày</span>
            </button>
          </div>
          <span className="truncate text-[10.5px]">Alt+N mở/đóng · Esc thu gọn</span>
        </footer>
      </section>
    )
  }

  if (pos.dockSide === 'right' || pos.dockSide === 'left') {
    const isRight = pos.dockSide === 'right'
    return (
      <button
        type="button"
        onPointerDown={startDragBubble}
        onPointerMove={onDragMoveBubble}
        onPointerUp={(event) => endDragBubble(event, () => setMode('open'))}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setMode('open')
          }
        }}
        style={isRight ? { right: 0, bottom: pos.bottom } : { left: 0, bottom: pos.bottom }}
        aria-label="Mở Quick Note"
        title="Quick Note (Alt+N · Bấm để mở · Kéo vào giữa để tháo ghim cạnh)"
        className={`fixed z-40 inline-flex h-9 cursor-grab select-none items-center gap-1.5 border border-[#E5DFD3] bg-[#FFFDF8] text-[12.5px] font-medium text-[#111111] shadow-[0_6px_18px_rgba(17,17,17,0.09)] transition-transform hover:bg-[#FAF6EC] active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 ${
          isRight ? 'rounded-l-full border-r-0 pl-3 pr-2.5 hover:-translate-x-0.5' : 'rounded-r-full border-l-0 pl-2.5 pr-3 hover:translate-x-0.5'
        }`}
      >
        <span className="relative inline-flex items-center justify-center text-[#111111] dark:text-zinc-100">
          <DevNotesIcon size={14} strokeWidth={1.5} active={isOpen} dragging={bubbleDragging} hasAlert={dueReminders.length > 0} />
        </span>
        <span>Quick Note</span>
        <span className="text-[11px] tabular-nums text-[#71717A] dark:text-zinc-400">
          {runningClock ?? (openNotes.length > 0 ? `· ${openNotes.length}` : '')}
        </span>
      </button>
    )
  }

  return (
    <button
      type="button"
      onPointerDown={startDragBubble}
      onPointerMove={onDragMoveBubble}
      onPointerUp={(event) => endDragBubble(event, () => setMode('open'))}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setMode('open')
        }
      }}
      style={{ right: pos.right, bottom: pos.bottom }}
      aria-label="Mở Quick Note"
      title="Quick Note (Alt+N · Bấm để mở · Kéo sát mép để ghim cạnh)"
      className="fixed z-40 inline-flex h-10 cursor-grab select-none items-center gap-2 rounded-full border border-[#E5DFD3] bg-[#FFFDF8] px-3.5 text-[13px] font-medium text-[#111111] shadow-[0_8px_24px_rgba(17,17,17,0.09),0_1px_3px_rgba(17,17,17,0.05)] transition-colors hover:border-[#D6CEBC] hover:bg-[#FAF6EC] active:cursor-grabbing dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
    >
      <span className="relative flex h-6 w-6 items-center justify-center rounded-full bg-[#EFE9DC] text-[#111111] dark:bg-zinc-800 dark:text-zinc-100">
        <DevNotesIcon size={14} strokeWidth={1.5} active={isOpen} dragging={bubbleDragging} hasAlert={dueReminders.length > 0} />
      </span>
      <span>Quick Note</span>
      {runningClock ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-[#EFF6FF] px-2 py-0.5 text-[11.5px] font-medium tabular-nums text-[#1D4ED8]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#1D8BF1]" />
          {runningClock}
        </span>
      ) : openNotes.length > 0 ? (
        <span className="rounded-full bg-[#EFE9DC] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
          {openNotes.length}
        </span>
      ) : null}
    </button>
  )
}
