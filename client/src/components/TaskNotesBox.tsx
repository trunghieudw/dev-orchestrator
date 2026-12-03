import { useEffect, useState } from 'react'
import { NotebookPen } from 'lucide-react'
import { createNote, errorText, listNotes, patchNote } from '../api/client'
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

  useEffect(() => {
    let cancelled = false
    void listNotes({ linkedIssueKey: issueKey, includeClosed: true })
      .then((data) => {
        if (!cancelled) setNotes(data.notes)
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

  return (
    <section className="mx-4 mt-3 shrink-0 rounded-[14px] bg-[#f5f5f5] p-3">
      <h3 className="flex items-center gap-2 text-[14px] font-medium text-[#111]">
        <NotebookPen size={18} strokeWidth={1.5} className="text-[#52525B]" />
        Ghi chú cá nhân cho {issueKey}
      </h3>
      <form
        className="mt-2 flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={`Ghi nhanh cho ${issueKey}`} className="field" autoComplete="off" />
        <button type="submit" className="btn" disabled={saving || !draft.trim()}>Thêm</button>
      </form>
      <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto">
        {notes.length === 0 ? <li className="text-[12px] text-[#71717a]">Chưa có ghi chú cho task này.</li> : null}
        {notes.map((note) => {
          const catMeta = noteCategoryMeta(note.category)
          return (
            <li key={note.id} className="flex items-center gap-2 py-0.5">
              <input type="checkbox" checked={note.status === 'done'} title="Xong" onChange={() => void complete(note)} />
              <span className={`min-w-0 flex-1 truncate text-[12px] ${note.status === 'done' ? 'text-[#71717a] line-through' : ''}`} title={note.title}>{note.title}</span>
              <StatusBadge tier={catMeta.tier} tone={catMeta.tone}>
                {NOTE_CATEGORY_LABEL[note.category]}
              </StatusBadge>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
