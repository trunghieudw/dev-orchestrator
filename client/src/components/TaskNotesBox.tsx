import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, ChevronDown, ChevronRight, GitBranch, Link2, ShieldAlert, Trash2 } from 'lucide-react'
import { DevNotesIcon } from './DevNotesIcon'
import { errorText } from '../api/client'
import { useNotesContext } from '../contexts/NotesContext'
import { NOTE_CATEGORY_LABEL, NOTE_SCOPE_LABEL } from '../notes'
import { noteCategoryMeta } from '../semantic'
import type { DevNote } from '../types'
import { findIssueBacklinks } from '../utils/smart-intake'
import { StatusBadge } from './StatusBadge'

type Props = {
  issueKey: string
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onOpenInNotebook?: (noteId: string) => void
}

export function TaskNotesBox({ issueKey, onNotify, onOpenInNotebook }: Props) {
  const { activeNotes, addNote, editNote, removeNote } = useNotesContext()
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const notes = useMemo(() => {
    const clean = issueKey.trim().toUpperCase()
    return activeNotes.filter((item) => item.linkedIssueKey === clean)
  }, [activeNotes, issueKey])

  const backlinks = useMemo(() => findIssueBacklinks(activeNotes, issueKey), [activeNotes, issueKey])

  useEffect(() => {
    setExpanded(notes.some((item) => item.status !== 'done') || backlinks.length > 0)
  }, [issueKey, notes.length, backlinks.length])

  async function add() {
    const text = draft.trim()
    if (!text || saving) return
    setSaving(true)
    try {
      await addNote({ rawInput: text, linkedIssueKey: issueKey, scope: 'task' })
      setDraft('')
      setExpanded(true)
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function complete(note: DevNote) {
    try {
      await editNote(note.id, { status: note.status === 'done' ? 'todo' : 'done' })
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function remove(note: DevNote) {
    try {
      await removeNote(note.id)
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  const openCount = notes.filter((n) => n.status !== 'done').length

  return (
    <section className="mx-4 mt-2.5 shrink-0 rounded-[14px] bg-[#f5f5f5] px-3 py-2 dark:bg-zinc-900">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[13px] font-medium text-[#111] dark:text-zinc-100"
        >
          {expanded ? (
            <ChevronDown size={15} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
          ) : (
            <ChevronRight size={15} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
          )}
          <DevNotesIcon size={15} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
          <span className="truncate">Ghi chú cho {issueKey}</span>
          {notes.length > 0 || backlinks.length > 0 ? (
            <span className="rounded-full bg-[#EAEAEA] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
              {[
                notes.length > 0 ? (openCount > 0 ? `${openCount} chưa xong` : `${notes.length} đã xong`) : null,
                backlinks.length > 0 ? `${backlinks.length} backlink` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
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
              placeholder={`Ghi nhanh cho ${issueKey} (#tag · !gap · Enter để lưu)`}
              className="field"
              autoComplete="off"
            />
            <button type="submit" className="btn" disabled={saving || !draft.trim()}>
              {saving ? 'Đang lưu...' : 'Thêm'}
            </button>
          </form>
          <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto">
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
                  <button
                    type="button"
                    onClick={() => onOpenInNotebook?.(note.id)}
                    className={`min-w-0 flex-1 truncate text-left text-[12px] hover:underline ${
                      note.status === 'done' ? 'text-[#71717a] line-through' : ''
                    }`}
                    title={note.title}
                  >
                    {note.title}
                  </button>
                  {note.kind === 'breadcrumb' ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#EFF6FF] px-1.5 py-0.5 text-[10px] font-medium text-[#1D4ED8]">
                      <GitBranch size={10} />
                      WIP
                    </span>
                  ) : null}
                  {note.secretWarnings && note.secretWarnings.length > 0 ? (
                    <span title="Có token nhạy cảm">
                      <ShieldAlert size={13} className="text-[#D97706]" />
                    </span>
                  ) : null}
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
          {backlinks.length > 0 ? (
            <div className="mt-2.5 border-t border-[#E4E4E7] pt-2 dark:border-zinc-800">
              <p className="flex items-center gap-1.5 text-[11px] font-medium text-[#71717A] dark:text-zinc-400">
                <Link2 size={12} strokeWidth={1.5} />
                <span>Được nhắc tới (Backlinks · [[{issueKey.trim().toUpperCase()}]])</span>
              </p>
              <ul className="mt-1.5 max-h-24 space-y-1 overflow-y-auto">
                {backlinks.map((item) => (
                  <li key={item.id} className="flex items-center gap-2 py-0.5">
                    <span className="shrink-0 rounded-full bg-[#EAEAEA] px-1.5 py-0.5 text-[10px] font-medium text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                      {NOTE_SCOPE_LABEL[item.scope] ?? item.scope}
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenInNotebook?.(item.id)}
                      className="flex min-w-0 flex-1 items-center gap-1 truncate text-left text-[12px] text-[#111111] hover:text-[#1D8BF1] hover:underline dark:text-zinc-200 dark:hover:text-sky-400"
                      title={`Mở "${item.title}" trong Dev Notes`}
                    >
                      <span className="truncate">{item.title}</span>
                      <ArrowUpRight size={11} strokeWidth={1.5} className="shrink-0 opacity-70" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
