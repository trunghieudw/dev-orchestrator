import { Pause, Play } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { errorText } from '../api/client'
import { useNotesContext } from '../contexts/NotesContext'
import { formatNoteClock, liveNoteSeconds } from '../notes'
import type { DevNote } from '../types'

type Props = {
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onOpen: () => void
}

export function PinnedNotesStrip({ onNotify, onOpen }: Props) {
  const { openNotes, editNote, toggleNoteTimer } = useNotesContext()
  const [now, setNow] = useState(() => Date.now())

  const visible = useMemo(
    () => openNotes.filter((note) => note.pinned || note.category === 'urgent').slice(0, 3),
    [openNotes],
  )
  const anyRunning = visible.some((note) => note.runningSince != null)

  useEffect(() => {
    if (!anyRunning) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [anyRunning])

  if (visible.length === 0) return null

  async function complete(note: DevNote) {
    try {
      await editNote(note.id, { status: 'done' })
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function toggleTimer(note: DevNote) {
    try {
      await toggleNoteTimer(note.id, note.running ? 'pause' : 'start')
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-[#ebebeb] bg-white px-4 py-2 dark:border-zinc-800 dark:bg-zinc-950">
      {visible.map((note) => {
        const seconds = liveNoteSeconds(note, now)
        return (
          <div
            key={note.id}
            className="flex max-w-sm shrink-0 items-center gap-1.5 rounded-full border border-[#e4e4e7] bg-white px-2.5 py-1 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{
                background:
                  note.kind === 'breadcrumb'
                    ? '#1D8BF1'
                    : note.category === 'urgent'
                      ? 'var(--badge-danger-dot)'
                      : 'var(--badge-warning-dot)',
              }}
            />
            <span className="max-w-[14rem] truncate text-[12px] text-[#27272a] dark:text-zinc-200" title={note.title}>
              {note.kind === 'breadcrumb' ? 'WIP: ' : ''}
              {note.title}
            </span>
            <button type="button" className="btn btn-xs" onClick={() => void complete(note)}>
              Xong
            </button>
            <button
              type="button"
              className="icon-btn icon-btn-sm border-0 text-[#52525B]"
              title={note.running ? 'Tạm dừng' : 'Bắt đầu'}
              onClick={() => void toggleTimer(note)}
            >
              {note.running ? <Pause size={16} strokeWidth={1.5} /> : <Play size={16} strokeWidth={1.5} />}
            </button>
            {seconds > 0 || note.running ? (
              <span className="text-[11px] tabular-nums text-[#71717a]">{formatNoteClock(seconds)}</span>
            ) : null}
          </div>
        )
      })}
      <button type="button" className="btn btn-xs" onClick={onOpen}>
        Mở
      </button>
    </div>
  )
}
