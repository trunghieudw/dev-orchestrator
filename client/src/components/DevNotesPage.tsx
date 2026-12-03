import { Ban, CircleCheck, CircleDashed, Copy, NotebookPen, Pause, Pin, Play } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createNote, deleteNote, errorText, getStandup, listNotes, patchNote, postNoteTimer, queueNoteWorklog } from '../api/client'
import { formatNoteClock, liveNoteSeconds, NOTE_CATEGORY_LABEL } from '../notes'
import { noteCategoryMeta } from '../semantic'
import { parseJiraStarted } from '../../../server/src/utils/jira-time'
import type { DevNote, NoteCategory } from '../types'
import { todayIso } from './DailyLogworkPage'
import { ConfirmModal } from './ConfirmModal'
import { DateTimePicker } from './DatePicker'
import { StatusBadge } from './StatusBadge'

type Filter = 'all' | NoteCategory

type Props = {
  notesTick: number
  onNotesChanged: () => void
  onOpenDaily: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'Tất cả' },
  { id: 'urgent', label: 'Gấp' },
  { id: 'todo', label: 'Việc cần làm' },
  { id: 'waiting', label: 'Chờ phản hồi' },
  { id: 'tech', label: 'Ghi chú kỹ thuật' },
]

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function remindValue(value: string | null): string {
  if (!value) return ''
  const date = parseJiraStarted(value)
  if (!date) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function DevNotesPage({ notesTick, onNotesChanged, onOpenDaily, onNotify }: Props) {
  const [notes, setNotes] = useState<DevNote[]>([])
  const [filter, setFilter] = useState<Filter>('all')
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [itemDraft, setItemDraft] = useState<Record<string, string>>({})
  const [now, setNow] = useState(() => Date.now())
  const [showClosed, setShowClosed] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<DevNote | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [queuingId, setQueuingId] = useState<string | null>(null)
  const today = todayIso()

  const load = useCallback(async () => {
    try {
      setNotes((await listNotes({ includeClosed: true })).notes)
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }, [onNotify])

  useEffect(() => {
    void load()
  }, [load, notesTick])

  const anyRunning = notes.some((note) => note.runningSince != null)
  useEffect(() => {
    if (!anyRunning) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [anyRunning])

  const visible = useMemo(
    () => notes.filter((note) => {
      if (filter !== 'all' && note.category !== filter) return false
      if (!showClosed && (note.status === 'done' || note.status === 'skipped')) return false
      return true
    }),
    [notes, filter, showClosed],
  )

  async function run(action: () => Promise<unknown>, ok?: string) {
    try {
      await action()
      if (ok) onNotify(ok, 'ok')
      onNotesChanged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function saveCapture() {
    const text = draft.trim()
    if (!text || saving) return
    setSaving(true)
    try {
      await createNote({ rawInput: text, category: filter === 'all' ? undefined : filter })
      setDraft('')
      onNotesChanged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function copyStandup() {
    try {
      const data = await getStandup(today)
      if (!data.summary.trim()) {
        onNotify('Hôm nay chưa có mục standup', 'err')
        return
      }
      await navigator.clipboard.writeText(data.summary)
      onNotify('Đã copy standup', 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function copyText(note: DevNote) {
    try {
      await navigator.clipboard.writeText(note.body.trim() || note.title)
      onNotify('Đã copy', 'ok')
    } catch {
      onNotify('Không copy được clipboard', 'err')
    }
  }

  async function handleQueueToDaily(note: DevNote) {
    if (queuingId) return
    setQueuingId(note.id)
    try {
      const res = await queueNoteWorklog(note.id)
      onNotesChanged()
      onNotify(`Đã đưa ghi chú sang Logwork 9h (${res.issueKey})`, 'ok')
      onOpenDaily()
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setQueuingId(null)
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-white">
      <div className="mx-auto flex max-w-[1040px] flex-col gap-4 px-8 py-8">
        <section className="rounded-[14px] bg-[#f5f5f5] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="flex items-center gap-2 text-[14px] font-medium text-[#111]">
              <NotebookPen size={18} strokeWidth={1.5} className="text-[#52525B]" />
              Dev Notes
            </h1>
            <button type="button" className="btn" onClick={() => void copyStandup()}>
              <Copy size={16} strokeWidth={1.5} />
              Copy Standup
            </button>
          </div>
          <form
            className="mt-3"
            onSubmit={(event) => {
              event.preventDefault()
              void saveCapture()
            }}
          >
            <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Ghi nhanh rồi Enter" className="field" autoComplete="off" />
          </form>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id)}
                className={`h-7 rounded-full px-3 text-[12px] ${filter === item.id ? 'bg-[#18181b] text-white' : 'border border-[#ebebeb] bg-white text-[#52525B]'}`}
              >
                {item.label}
              </button>
            ))}
            <label className="ml-auto flex items-center gap-2 text-[12px] text-[#71717a]">
              <input type="checkbox" checked={showClosed} onChange={(event) => setShowClosed(event.target.checked)} />
              Hiện đã đóng
            </label>
          </div>
        </section>

        {visible.length === 0 ? <p className="text-[12px] text-[#71717a]">Không có ghi chú khớp bộ lọc.</p> : null}
        <ul className="space-y-3">
          {visible.map((note) => {
            const seconds = liveNoteSeconds(note, now)
            const catMeta = noteCategoryMeta(note.category)
            return (
              <li key={note.id} className="rounded-[14px] bg-[#f5f5f5] p-4">
                <div className="flex flex-wrap items-center gap-2">
                  {note.status === 'done' ? (
                    <CircleCheck size={16} strokeWidth={1.5} className="text-[#22C55E]" />
                  ) : note.status === 'skipped' ? (
                    <Ban size={16} strokeWidth={1.5} className="text-[#A1A1AA]" />
                  ) : (
                    <CircleDashed size={16} strokeWidth={1.5} className="text-[#71717A]" />
                  )}
                  <StatusBadge tier={catMeta.tier} tone={catMeta.tone}>
                    {NOTE_CATEGORY_LABEL[note.category]}
                  </StatusBadge>
                  {note.pinned ? (
                    <StatusBadge tier="neutral" tone="info" dot={false}>
                      Ghim
                    </StatusBadge>
                  ) : null}
                  {note.overdueDays > 0 && note.status !== 'done' && note.status !== 'skipped' ? (
                    <StatusBadge tier={catMeta.tier === 'tinted' ? 'neutral' : 'tinted'} tone="warning">
                      Tồn {note.overdueDays} ngày
                    </StatusBadge>
                  ) : null}
                  <span className="ml-auto text-[12px] tabular-nums text-[#71717a]">{formatNoteClock(seconds)}</span>
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm border-0 bg-white text-[#52525B]"
                    title={note.running ? 'Tạm dừng' : 'Bắt đầu'}
                    aria-label={note.running ? `Tạm dừng timer ${note.title}` : `Bắt đầu timer ${note.title}`}
                    onClick={() => void run(() => postNoteTimer(note.id, note.running ? 'pause' : 'start'))}
                  >
                    {note.running ? <Pause size={16} strokeWidth={1.5} /> : <Play size={16} strokeWidth={1.5} />}
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm border-0 bg-white text-[#52525B]"
                    title={note.pinned ? 'Bỏ ghim' : 'Ghim'}
                    aria-label={note.pinned ? `Bỏ ghim ${note.title}` : `Ghim ${note.title}`}
                    onClick={() => void run(() => patchNote(note.id, { pinned: !note.pinned }))}
                  >
                    <Pin size={16} strokeWidth={1.5} />
                  </button>
                  {note.category === 'tech' ? (
                    <button type="button" className="btn btn-xs" onClick={() => void copyText(note)}>
                      <Copy size={16} strokeWidth={1.5} />
                      Copy
                    </button>
                  ) : null}
                </div>
                <p className={`mt-2 text-[14px] ${note.status === 'done' ? 'text-[#71717a] line-through' : 'text-[#111]'}`}>{note.title}</p>
                <textarea
                  key={`${note.id}:${note.body}`}
                  defaultValue={note.body}
                  rows={note.category === 'tech' ? 4 : 2}
                  placeholder={note.category === 'tech' ? 'Nội dung để copy' : 'Nội dung'}
                  className="field mt-2"
                  onBlur={(event) => {
                    if (event.target.value !== note.body) void run(() => patchNote(note.id, { body: event.target.value }))
                  }}
                />
                <div className="mt-2 grid gap-2 md:grid-cols-2">
                  <div className="text-[12px] text-[#71717a]">
                    Nhắc lúc
                    <DateTimePicker
                      value={remindValue(note.remindAt)}
                      allowClear
                      placeholder="Chưa đặt nhắc"
                      ariaLabel={`Nhắc lúc cho ${note.title}`}
                      className="mt-1"
                      onChange={(next) => {
                        if (next !== remindValue(note.remindAt)) {
                          void run(() => patchNote(note.id, { remindAt: next || null }))
                        }
                      }}
                    />
                  </div>
                  <label className="text-[12px] text-[#71717a]">
                    Issue
                    <input
                      defaultValue={note.linkedIssueKey ?? ''}
                      key={`${note.id}:${note.linkedIssueKey ?? ''}`}
                      placeholder="ACME-1042"
                      className="field mt-1 uppercase"
                      onBlur={(event) => {
                        const next = event.target.value.trim().toUpperCase()
                        if (next !== (note.linkedIssueKey ?? '')) void run(() => patchNote(note.id, { linkedIssueKey: next || null }))
                      }}
                    />
                  </label>
                </div>
                {note.checklist.length > 0 ? (
                  <ul className="mt-2 space-y-1">
                    {note.checklist.map((item) => (
                      <li key={item.id}>
                        <label className="flex items-center gap-2 text-[12px]">
                          <input
                            type="checkbox"
                            checked={item.done}
                            onChange={() => void run(() => patchNote(note.id, { checklist: note.checklist.map((entry) => (entry.id === item.id ? { ...entry, done: !entry.done } : entry)) }))}
                          />
                          {item.done ? <CircleCheck size={16} strokeWidth={1.5} className="text-[#22C55E]" /> : <CircleDashed size={16} strokeWidth={1.5} className="text-[#71717A]" />}
                          <span className={item.done ? 'text-[#71717a] line-through' : ''}>{item.text}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <form
                  className="mt-2 flex gap-2"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const text = (itemDraft[note.id] ?? '').trim()
                    if (!text) return
                    void run(async () => {
                      await patchNote(note.id, { checklist: [...note.checklist, { text, done: false }] })
                      setItemDraft((current) => ({ ...current, [note.id]: '' }))
                    })
                  }}
                >
                  <input
                    value={itemDraft[note.id] ?? ''}
                    onChange={(event) => setItemDraft((current) => ({ ...current, [note.id]: event.target.value }))}
                    placeholder="Thêm mục checklist"
                    className="field"
                  />
                  <button type="submit" className="btn">Thêm</button>
                </form>
                <div className="mt-3 flex flex-wrap gap-2">
                  {note.status !== 'done' ? <button type="button" className="btn btn-xs" onClick={() => void run(() => patchNote(note.id, { status: 'done' }))}>Xong</button> : null}
                  {note.status !== 'skipped' ? <button type="button" className="btn btn-xs" onClick={() => void run(() => patchNote(note.id, { status: 'skipped' }))}>Bỏ qua</button> : null}
                  <button
                    type="button"
                    disabled={queuingId === note.id}
                    className="btn btn-xs"
                    onClick={() => void handleQueueToDaily(note)}
                  >
                    {queuingId === note.id ? 'Đang đưa...' : 'Đưa sang Logwork 9h'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => setPendingDelete(note)}
                  >
                    Xóa
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      </div>

      <ConfirmModal
        open={Boolean(pendingDelete)}
        title="Xóa ghi chú"
        message={pendingDelete ? `Xóa "${pendingDelete.title}"?` : ''}
        confirmLabel="Xóa"
        busy={deleting}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (!pendingDelete) return
          const target = pendingDelete
          setDeleting(true)
          void run(() => deleteNote(target.id), 'Đã xóa ghi chú').finally(() => {
            setDeleting(false)
            setPendingDelete(null)
          })
        }}
      />
    </div>
  )
}
