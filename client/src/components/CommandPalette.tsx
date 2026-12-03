import { useEffect, useMemo, useState } from 'react'
import { Archive, Box, ChartNoAxesColumn, ClipboardList, Clock, GitCompareArrows, House, Moon, NotebookPen, Search, Settings } from 'lucide-react'
import { listNotes } from '../api/client'
import type { AppView } from './Sidebar'
import type { DevNote, TaskSummary } from '../types'

type Props = {
  open: boolean
  issues: TaskSummary[]
  onClose: () => void
  onNavigate: (view: AppView) => void
  onOpenTask: (key: string) => void
  onOpenContextSwitch?: () => void
  onOpenConflictCheck?: () => void
  onOpenShutdown?: () => void
}

const PAGES: Array<{ id: AppView; label: string; icon: typeof House }> = [
  { id: 'overview', label: 'Tổng quan', icon: House },
  { id: 'workspace', label: 'Task Workspace', icon: Box },
  { id: 'notes', label: 'Dev Notes', icon: NotebookPen },
  { id: 'daily-report', label: 'Daily Report', icon: ClipboardList },
  { id: 'daily', label: 'Daily Logwork (9h)', icon: Clock },
  { id: 'report', label: 'Kiểm tra & Sprint', icon: ChartNoAxesColumn },
  { id: 'settings', label: 'Cấu hình Auto 9h', icon: Settings },
]

const KEY_RE = /^[A-Za-z][A-Za-z0-9]+-\d+$/

export function CommandPalette({ open, issues, onClose, onNavigate, onOpenTask, onOpenContextSwitch, onOpenConflictCheck, onOpenShutdown }: Props) {
  const [query, setQuery] = useState('')
  const [notes, setNotes] = useState<DevNote[]>([])

  useEffect(() => {
    if (!open) return
    setQuery('')
    void listNotes()
      .then((data) => setNotes(data.notes))
      .catch(() => setNotes([]))
  }, [open])

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const needle = query.trim().toLowerCase()
  const key = query.trim().toUpperCase()
  const taskHits = useMemo(() => {
    const list = needle
      ? issues.filter((issue) => issue.key.toLowerCase().includes(needle) || issue.summary.toLowerCase().includes(needle))
      : issues.slice(0, 6)
    return list.slice(0, 8)
  }, [issues, needle])
  const noteHits = useMemo(() => {
    const list = needle ? notes.filter((note) => note.title.toLowerCase().includes(needle) || (note.linkedIssueKey ?? '').toLowerCase().includes(needle)) : notes.slice(0, 5)
    return list.slice(0, 6)
  }, [notes, needle])
  const pages = PAGES.filter((page) => !needle || page.label.toLowerCase().includes(needle))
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

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-white/70 px-4 pt-[12vh]" onClick={onClose}>
      <div role="dialog" aria-label="Tìm kiếm" className="w-full max-w-lg rounded-[14px] border border-[#ebebeb] bg-white" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-[#ebebeb] px-3">
          <Search size={16} strokeWidth={1.5} className="text-[#52525B]" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Trang, ACME-1042, ghi chú"
            className="h-11 w-full bg-transparent text-[14px] outline-none"
          />
        </div>
        <div className="max-h-[360px] overflow-y-auto p-2">
          {KEY_RE.test(key) ? (
            <button
              type="button"
              className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-[#ececec]"
              onClick={() => {
                onOpenTask(key)
                onClose()
              }}
            >
              <Box size={16} strokeWidth={1.5} className="text-[#52525B]" />
              Mở {key}
            </button>
          ) : null}
          {pages.map((page) => (
            <button
              key={page.id}
              type="button"
              className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-[#ececec]"
              onClick={() => {
                onNavigate(page.id)
                onClose()
              }}
            >
              <page.icon size={16} strokeWidth={1.5} className="text-[#52525B]" />
              {page.label}
            </button>
          ))}
          {quickActions.map((action) => (
            <button
              key={action.id}
              type="button"
              className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-[#ececec]"
              onClick={() => {
                action.run()
                onClose()
              }}
            >
              <action.icon size={16} strokeWidth={1.5} className="text-[#52525B]" />
              {action.label}
            </button>
          ))}
          {taskHits.map((issue) => (
            <button
              key={issue.key}
              type="button"
              className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-[#ececec]"
              onClick={() => {
                onOpenTask(issue.key)
                onClose()
              }}
            >
              <Box size={16} strokeWidth={1.5} className="text-[#52525B]" />
              <span className="shrink-0 tabular-nums text-[#71717a]">{issue.key}</span>
              <span className="min-w-0 truncate">{issue.summary}</span>
            </button>
          ))}
          {noteHits.map((note) => (
            <button
              key={note.id}
              type="button"
              className="flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] hover:bg-[#ececec]"
              onClick={() => {
                onNavigate('notes')
                onClose()
              }}
            >
              <NotebookPen size={16} strokeWidth={1.5} className="text-[#52525B]" />
              <span className="min-w-0 truncate">{note.title}</span>
            </button>
          ))}
          {pages.length === 0 && quickActions.length === 0 && taskHits.length === 0 && noteHits.length === 0 && !KEY_RE.test(key) ? (
            <p className="px-2 py-3 text-[12px] text-[#71717a]">Không thấy kết quả.</p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
