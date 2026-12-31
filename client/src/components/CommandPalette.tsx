import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { Archive, Bot, Box, ChartNoAxesColumn, ClipboardList, Clock, GitCompareArrows, House, Moon, Plug, Radar, Rocket, Search, Settings, Users } from 'lucide-react'
import { DevNotesIcon } from './DevNotesIcon'
import { useNotesContext } from '../contexts/NotesContext'
import type { AppView } from './Sidebar'
import type { TaskSummary } from '../types'

type Props = {
  open: boolean
  issues: TaskSummary[]
  leaderEnabled?: boolean
  releaseEnabled?: boolean
  googleHubEnabled?: boolean
  agentLoopEnabled?: boolean
  onClose: () => void
  onNavigate: (view: AppView) => void
  onOpenTask: (key: string) => void
  onOpenNote?: (noteId: string) => void
  onOpenContextSwitch?: () => void
  onOpenConflictCheck?: () => void
  onOpenShutdown?: () => void
}

type IconComp = ComponentType<{ size?: string | number; strokeWidth?: string | number; className?: string }>

type PaletteItem =
  | { id: string; kind: 'direct'; issueKey: string; run: () => void }
  | { id: string; kind: 'page'; label: string; icon: IconComp; run: () => void }
  | { id: string; kind: 'action'; label: string; icon: IconComp; run: () => void }
  | { id: string; kind: 'task'; issueKey: string; summary: string; run: () => void }
  | { id: string; kind: 'note'; title: string; run: () => void }

const PAGES: Array<{ id: AppView; label: string; icon: IconComp }> = [
  { id: 'overview', label: 'Tổng quan', icon: House },
  { id: 'workspace', label: 'Task Workspace', icon: Box },
  { id: 'notes', label: 'Dev Notes', icon: DevNotesIcon },
  { id: 'daily-report', label: 'Daily Report', icon: ClipboardList },
  { id: 'daily', label: 'Daily Logwork (9h)', icon: Clock },
  { id: 'report', label: 'Kiểm tra & Sprint', icon: ChartNoAxesColumn },
  { id: 'leader', label: 'Team Hub (Leader Board)', icon: Users },
  { id: 'radar', label: 'Theo dõi Task (Live Task Radar)', icon: Radar },
  { id: 'release', label: 'Release & Hotfix (PROD DoR)', icon: Rocket },
  { id: 'google-hub', label: 'PO/PM Hub (Google Workspace Bridge)', icon: Plug },
  { id: 'agent-loop', label: 'Agent Loop (MCP & Worktree Orchestrator)', icon: Bot },
  { id: 'settings', label: 'Cấu hình Auto 9h', icon: Settings },
]

const KEY_RE = /^[A-Za-z][A-Za-z0-9]+-\d+$/

export function CommandPalette({ open, issues, leaderEnabled = false, releaseEnabled = false, googleHubEnabled = false, agentLoopEnabled = false, onClose, onNavigate, onOpenTask, onOpenNote, onOpenContextSwitch, onOpenConflictCheck, onOpenShutdown }: Props) {
  const { activeNotes: notes } = useNotesContext()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActiveIndex(0)
  }, [open])

  const needle = query.trim().toLowerCase()
  const key = query.trim().toUpperCase()
  const taskHits = useMemo(() => {
    const list = needle
      ? issues.filter((issue) => issue.key.toLowerCase().includes(needle) || issue.summary.toLowerCase().includes(needle))
      : issues.slice(0, 6)
    return list.slice(0, 8)
  }, [issues, needle])
  const noteHits = useMemo(() => {
    const list = needle
      ? notes.filter(
          (note) =>
            note.title.toLowerCase().includes(needle) ||
            note.body.toLowerCase().includes(needle) ||
            (note.linkedIssueKey ?? '').toLowerCase().includes(needle) ||
            (note.tags ?? []).some((t) => t.toLowerCase().includes(needle)),
        )
      : notes.slice(0, 5)
    return list.slice(0, 6)
  }, [notes, needle])

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = []
    if (KEY_RE.test(key)) {
      list.push({
        id: `direct-${key}`,
        kind: 'direct',
        issueKey: key,
        run: () => onOpenTask(key),
      })
    }
    for (const page of PAGES) {
      if (page.id === 'leader' && !leaderEnabled) continue
      if ((page.id === 'radar' || page.id === 'release') && !releaseEnabled) continue
      if (page.id === 'google-hub' && !googleHubEnabled) continue
      if (page.id === 'agent-loop' && !agentLoopEnabled) continue
      if (!needle || page.label.toLowerCase().includes(needle)) {
        list.push({
          id: `page-${page.id}`,
          kind: 'page',
          label: page.label,
          icon: page.icon,
          run: () => onNavigate(page.id),
        })
      }
    }
    const quickActions = [
      ...(onOpenConflictCheck
        ? [{ id: 'conflict-check', label: 'Kiểm tra Conflict trước khi Push', icon: GitCompareArrows, run: onOpenConflictCheck }]
        : []),
      ...(onOpenContextSwitch
        ? [{ id: 'wip', label: 'Tạm cất / Đổi việc gấp (WIP Context Switch)', icon: Archive, run: onOpenContextSwitch }]
        : []),
      ...(onOpenShutdown
        ? [{ id: 'shutdown', label: 'Đóng máy về nhà (Shutdown Check)', icon: Moon, run: onOpenShutdown }]
        : []),
    ].filter((action) => !needle || action.label.toLowerCase().includes(needle))
    for (const action of quickActions) {
      list.push({
        id: `action-${action.id}`,
        kind: 'action',
        label: action.label,
        icon: action.icon,
        run: action.run,
      })
    }
    for (const issue of taskHits) {
      list.push({
        id: `task-${issue.key}`,
        kind: 'task',
        issueKey: issue.key,
        summary: issue.summary,
        run: () => onOpenTask(issue.key),
      })
    }
    for (const note of noteHits) {
      list.push({
        id: `note-${note.id}`,
        kind: 'note',
        title: note.title,
        run: () => {
          if (onOpenNote) onOpenNote(note.id)
          else onNavigate('notes')
        },
      })
    }
    return list
  }, [agentLoopEnabled, googleHubEnabled, key, leaderEnabled, needle, noteHits, onNavigate, onOpenConflictCheck, onOpenContextSwitch, onOpenNote, onOpenShutdown, onOpenTask, releaseEnabled, taskHits])

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  useEffect(() => {
    setActiveIndex((prev) => (items.length === 0 ? 0 : Math.min(prev, items.length - 1)))
  }, [items.length])

  useEffect(() => {
    if (!open) return
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, open])

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (items.length > 0) setActiveIndex((prev) => (prev + 1) % items.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (items.length > 0) setActiveIndex((prev) => (prev - 1 + items.length) % items.length)
        return
      }
      if (event.key === 'Enter') {
        const active = items[activeIndex]
        if (!active) return
        event.preventDefault()
        active.run()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeIndex, items, open, onClose])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-white/70 px-4 pt-[12vh]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Tìm kiếm"
        className="w-full max-w-lg rounded-[14px] border border-[#ebebeb] bg-white"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[#ebebeb] px-3">
          <Search size={16} strokeWidth={1.5} className="text-[#52525B]" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Trang, ACME-1042, ghi chú"
            aria-label="Tìm nhanh trang, mã task hoặc ghi chú"
            className="h-11 w-full bg-transparent text-[14px] outline-none"
          />
        </div>
        <div role="listbox" aria-label="Kết quả tìm kiếm" className="max-h-[360px] overflow-y-auto p-2">
          {items.map((item, idx) => {
            const selected = idx === activeIndex
            return (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[idx] = el
                }}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setActiveIndex(idx)}
                className={`flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] ${
                  selected ? 'bg-[#ececec] text-[#111111]' : 'hover:bg-[#ececec]'
                }`}
                onClick={() => {
                  item.run()
                  onClose()
                }}
              >
                {item.kind === 'direct' ? (
                  <>
                    <Box size={16} strokeWidth={1.5} className="text-[#52525B]" />
                    <span>Mở {item.issueKey}</span>
                  </>
                ) : item.kind === 'page' || item.kind === 'action' ? (
                  <>
                    <item.icon size={16} strokeWidth={1.5} className="text-[#52525B]" />
                    <span className="min-w-0 truncate">{item.label}</span>
                  </>
                ) : item.kind === 'task' ? (
                  <>
                    <Box size={16} strokeWidth={1.5} className="text-[#52525B]" />
                    <span className="shrink-0 tabular-nums text-[#71717a]">{item.issueKey}</span>
                    <span className="min-w-0 truncate">{item.summary}</span>
                  </>
                ) : (
                  <>
                    <DevNotesIcon size={16} strokeWidth={1.5} className="text-[#52525B]" />
                    <span className="min-w-0 truncate">{item.title}</span>
                  </>
                )}
              </button>
            )
          })}
          {items.length === 0 ? (
            <p className="px-2 py-3 text-[12px] text-[#71717a]">Không thấy kết quả.</p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
