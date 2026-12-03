import { Pause, Play } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { errorText, listNotes, patchNote, postNoteTimer } from '../api/client'
import { formatNoteClock, liveNoteSeconds } from '../notes'
import type { DevNote } from '../types'

type Props = {
  notesTick: number
  onNotesChanged: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onOpen: () => void
}

export function PinnedNotesStrip({ notesTick, onNotesChanged, onNotify, onOpen }: Props) {
  const [notes, setNotes] = useState<DevNote[]>([])
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async () => {
    try {
      setNotes((await listNotes()).notes)
    } catch {
      // Giữ chip gần nhất nếu file local chưa đọc được.
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, notesTick])

  const visible = useMemo(
    () => notes.filter((note) => note.status !== 'done' && note.status !== 'skipped' && (note.pinned || note.category === 'urgent')).slice(0, 3),
    [notes],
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
      await patchNote(note.id, { status: 'done' })
      onNotesChanged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function toggleTimer(note: DevNote) {
    try {
      await postNoteTimer(note.id, note.running ? 'pause' : 'start')
      onNotesChanged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-[#ebebeb] bg-white px-4 py-2">
      {visible.map((note) => {
        const seconds = liveNoteSeconds(note, now)
        return (
          <div key={note.id} className="flex max-w-sm shrink-0 items-center gap-1.5 rounded-full border border-[#e4e4e7] bg-white px-2.5 py-1">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ background: note.category === 'urgent' ? 'var(--badge-danger-dot)' : 'var(--badge-warning-dot)' }}
            />
            <span className="max-w-[14rem] truncate text-[12px] text-[#27272a]" title={note.title}>{note.title}</span>
            <button type="button" className="btn btn-xs" onClick={() => void complete(note)}>Xong</button>
            <button type="button" className="icon-btn icon-btn-sm border-0 text-[#52525B]" title={note.running ? 'Tạm dừng' : 'Bắt đầu'} onClick={() => void toggleTimer(note)}>
              {note.running ? <Pause size={16} strokeWidth={1.5} /> : <Play size={16} strokeWidth={1.5} />}
            </button>
            {seconds > 0 || note.running ? <span className="text-[11px] tabular-nums text-[#71717a]">{formatNoteClock(seconds)}</span> : null}
          </div>
        )
      })}
      <button type="button" className="btn btn-xs" onClick={onOpen}>Mở</button>
    </div>
  )
}
