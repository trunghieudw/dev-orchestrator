import { NotebookPen, Pause, Pin, Play } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createNote, errorText, listNotes, patchNote, postNoteTimer } from '../api/client'
import { formatNoteClock, liveNoteSeconds, parseQuickNoteInput, showInTodayDrawer } from '../notes'
import type { DevNote } from '../types'
import { todayIso } from './DailyLogworkPage'
import { StatusBadge } from './StatusBadge'

type Props = {
  open: boolean
  notesTick: number
  onClose: () => void
  onNotesChanged: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

export function QuickNoteDrawer({ open, notesTick, onClose, onNotesChanged, onNotify }: Props) {
  const [draft, setDraft] = useState('')
  const [notes, setNotes] = useState<DevNote[]>([])
  const [saving, setSaving] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const inputRef = useRef<HTMLInputElement>(null)
  const today = todayIso()
  const preview = draft.trim() ? parseQuickNoteInput(draft) : null

  const load = useCallback(async () => {
    try {
      setNotes((await listNotes()).notes)
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }, [onNotify])

  useEffect(() => {
    if (!open) return
    void load()
    inputRef.current?.focus()
  }, [open, load, notesTick])

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const items = useMemo(() => notes.filter((note) => showInTodayDrawer(note, today)), [notes, today])
  const anyRunning = items.some((note) => note.runningSince != null)
  useEffect(() => {
    if (!anyRunning) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [anyRunning])

  if (!open) return null

  async function save() {
    const text = draft.trim()
    if (!text || saving) return
    setSaving(true)
    try {
      await createNote({ rawInput: text })
      setDraft('')
      onNotesChanged()
      inputRef.current?.focus()
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function run(action: () => Promise<unknown>) {
    try {
      await action()
      onNotesChanged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end" onClick={onClose}>
      <aside role="dialog" aria-label="Ghi chú nhanh" className="flex h-full w-[400px] flex-col border-l border-[#ebebeb] bg-white" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-[#ebebeb] px-4 py-3">
          <NotebookPen size={18} strokeWidth={1.5} className="text-[#52525B]" />
          <h2 className="text-[14px] font-medium text-[#111]">Ghi nhanh</h2>
          <button type="button" onClick={onClose} className="btn btn-ghost ml-auto">Đóng</button>
        </div>
        <div className="scroll-stable min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <input ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="! Gọi #ACME-1042 @14:30" className="field" autoComplete="off" />
          </form>
          {preview ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[#52525B]">
              {preview.category === 'urgent' ? <StatusBadge tone="danger" surface="white">Gấp</StatusBadge> : null}
              {preview.linkedIssueKey ? (
                <StatusBadge tier="neutral" tone="neutral" dot={false}>
                  #{preview.linkedIssueKey}
                </StatusBadge>
              ) : null}
              {preview.remindAt ? (
                <StatusBadge tier="neutral" tone="info">
                  {preview.remindAt.slice(11, 16)}
                </StatusBadge>
              ) : null}
              <span className="min-w-0 truncate text-[#111]">{preview.title || '…'}</span>
            </div>
          ) : (
            <p className="text-[12px] text-[#71717a]">! gấp · #ACME-1042 gắn task · @14:30 nhắc hôm nay. Enter để lưu.</p>
          )}
          <h3 className="text-[14px] font-medium text-[#111]">Hôm nay</h3>
          {items.length === 0 ? <p className="text-[12px] text-[#71717a]">Chưa có việc mở cho hôm nay.</p> : null}
          <ul className="space-y-2">
            {items.map((note) => {
              const seconds = liveNoteSeconds(note, now)
              return (
                <li key={note.id} className="rounded-[8px] border border-[#e4e4e7] bg-white p-2">
                  <div className="flex items-center gap-2">
                    <input type="checkbox" checked={false} title="Xong" aria-label={`Xong ${note.title}`} onChange={() => void run(() => patchNote(note.id, { status: 'done' }))} />
                    <span className="min-w-0 flex-1 truncate text-[13px]" title={note.title}>{note.title}</span>
                    {note.category === 'urgent' ? <StatusBadge tone="danger">Gấp</StatusBadge> : null}
                    {note.overdueDays > 0 ? (
                      <StatusBadge tier={note.category === 'urgent' ? 'neutral' : 'tinted'} tone="warning">
                        Tồn {note.overdueDays} ngày
                      </StatusBadge>
                    ) : null}
                    <button type="button" className="icon-btn icon-btn-sm border-0 text-[#52525B]" title={note.pinned ? 'Bỏ ghim' : 'Ghim'} onClick={() => void run(() => patchNote(note.id, { pinned: !note.pinned }))}>
                      <Pin size={16} strokeWidth={1.5} />
                    </button>
                    <button type="button" className="icon-btn icon-btn-sm border-0 text-[#52525B]" title={note.running ? 'Tạm dừng' : 'Bắt đầu'} onClick={() => void run(() => postNoteTimer(note.id, note.running ? 'pause' : 'start'))}>
                      {note.running ? <Pause size={16} strokeWidth={1.5} /> : <Play size={16} strokeWidth={1.5} />}
                    </button>
                    <span className="text-[11px] tabular-nums text-[#71717a]">{formatNoteClock(seconds)}</span>
                  </div>
                  {note.linkedIssueKey ? (
                    <div className="mt-1.5">
                      <StatusBadge tier="neutral" tone="neutral" dot={false}>
                        #{note.linkedIssueKey}
                      </StatusBadge>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      </aside>
    </div>
  )
}
