import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, NotebookPen, Trash2 } from 'lucide-react'
import { createNote, deleteNote, errorText, listNotes, patchNote } from '../api/client'
import { NOTE_CATEGORY_LABEL } from '../notes'
import { noteCategoryMeta } from '../semantic'
import type { DevNote } from '../types'
import { StatusBadge } from './StatusBadge'

type Props = {
  issueKey: string
  notesTick: number
  onNotesChanged: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

export function TaskNotesBox({ issueKey, notesTick, onNotesChanged, onNotify }: Props) {
  const [notes, setNotes] = useState<DevNote[]>([])
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    let cancelled = false
    void listNotes({ linkedIssueKey: issueKey, includeClosed: true })
      .then((data) => {
        if (cancelled) return
        setNotes(data.notes)
        setExpanded(data.notes.some((item) => item.status !== 'done'))
      })
      .catch(() => {
        if (!cancelled) setNotes([])
      })
    return () => {
      cancelled = true
    }
  }, [issueKey, notesTick])

  async function add() {
    const text = draft.trim()
    if (!text || saving) return
    setSaving(true)
    try {
      await createNote({ rawInput: text, linkedIssueKey: issueKey })
      setDraft('')
      setExpanded(true)
      onNotesChanged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function complete(note: DevNote) {
    try {
      await patchNote(note.id, { status: note.status === 'done' ? 'todo' : 'done' })
      onNotesChanged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function remove(note: DevNote) {
    try {
      await deleteNote(note.id)
      onNotesChanged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  const openCount = notes.filter((n) => n.status !== 'done').length

  return (
    <section className="mx-4 mt-2.5 shrink-0 rounded-[14px] bg-[#f5f5f5] px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[13px] font-medium text-[#111]"
        >
          {expanded ? (
            <ChevronDown size={15} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
          ) : (
            <ChevronRight size={15} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
          )}
          <NotebookPen size={15} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
          <span className="truncate">Ghi chú cho {issueKey}</span>
          {notes.length > 0 ? (
            <span className="rounded-full bg-[#EAEAEA] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525B]">
              {openCount > 0 ? `${openCount} chưa xong` : `${notes.length} đã xong`}
            </span>
          ) : (
            <span className="text-[11.5px] font-normal text-[#71717a]">Trống</span>
          )}
        </button>
        {!expanded ? (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="btn btn-xs shrink-0"
          >
            + Ghi nhanh
          </button>
        ) : null}
      </div>

      {expanded ? (
        <div className="mt-2">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void add()
            }}
          >
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={`Ghi nhanh cho ${issueKey} (nhấn Enter để lưu)`}
              className="field"
              autoComplete="off"
            />
            <button type="submit" className="btn" disabled={saving || !draft.trim()}>
              {saving ? 'Đang lưu...' : 'Thêm'}
            </button>
          </form>
          <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto">
            {notes.length === 0 ? (
              <li className="text-[12px] text-[#71717a]">Chưa có ghi chú cho task này.</li>
            ) : null}
            {notes.map((note) => {
              const catMeta = noteCategoryMeta(note.category)
              return (
                <li key={note.id} className="group flex items-center gap-2 py-0.5">
                  <input
                    type="checkbox"
                    checked={note.status === 'done'}
                    title="Đánh dấu xong"
                    onChange={() => void complete(note)}
                  />
                  <span
                    className={`min-w-0 flex-1 truncate text-[12px] ${note.status === 'done' ? 'text-[#71717a] line-through' : ''}`}
                    title={note.title}
                  >
                    {note.title}
                  </span>
                  <StatusBadge tier={catMeta.tier} tone={catMeta.tone}>
                    {NOTE_CATEGORY_LABEL[note.category]}
                  </StatusBadge>
                  <button
                    type="button"
                    onClick={() => void remove(note)}
                    className="text-[#A1A1AA] opacity-0 transition-opacity hover:text-[#DC2626] group-hover:opacity-100"
                    title="Xóa ghi chú"
                    aria-label="Xóa ghi chú"
                  >
                    <Trash2 size={13} strokeWidth={1.5} />
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
