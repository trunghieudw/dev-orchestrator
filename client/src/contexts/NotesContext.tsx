import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ackNoteReminder,
  clearDoneNotes,
  createCheckpointNote,
  createDebugRecipeNote,
  createNote,
  deleteNote,
  listNotes,
  patchNote,
  postNoteTimer,
  promoteNote,
  queueNoteWorklog,
  reorderNotes,
  snoozeNoteReminder,
} from '../api/client'
import type { DevNote, NoteCategory, NoteKind, NotePatch, NoteScope } from '../types'

type NotesContextValue = {
  notes: DevNote[]
  openNotes: DevNote[]
  activeNotes: DevNote[]
  archivedNotes: DevNote[]
  runningNote: DevNote | null
  today: string
  loading: boolean
  notesTick: number
  noteCounts: { open: number; urgent: number; running: boolean }
  selectedNoteId: string | null
  setSelectedNoteId: (id: string | null) => void
  openAssistantTick: number
  triggerOpenAssistant: () => void
  refreshNotes: () => Promise<void>
  bumpNotes: () => void
  addNote: (body: Parameters<typeof createNote>[0]) => Promise<DevNote>
  editNote: (id: string, patch: NotePatch) => Promise<DevNote>
  removeNote: (id: string) => Promise<void>
  toggleNoteTimer: (id: string, action: 'start' | 'pause' | 'reset') => Promise<DevNote>
  promoteNoteScope: (body: {
    id: string
    scope: NoteScope
    linkedIssueKey?: string | null
    category?: NoteCategory
    pinned?: boolean
    archived?: boolean
  }) => Promise<DevNote>
  saveDebugRecipe: (body: Parameters<typeof createDebugRecipeNote>[0]) => Promise<DevNote>
  ackReminder: (id: string) => Promise<DevNote>
  snoozeReminder: (id: string, minutes: number) => Promise<DevNote>
  reorder: (orderedIds: string[]) => Promise<void>
  clearDone: () => Promise<{ clearedCount: number }>
  queueWorklog: (id: string, issueKey?: string | null) => Promise<{ note: DevNote; issueKey: string }>
  saveCheckpoint: (body: { title: string; body?: string; linkedIssueKey?: string | null }) => Promise<DevNote>
  setOptimisticNotes: React.Dispatch<React.SetStateAction<DevNote[]>>
}

const NotesContext = createContext<NotesContextValue | null>(null)

function localTodayIso(now = new Date()): string {
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function NotesProvider({
  children,
  notesTickExternal = 0,
  onExternalBump,
  onDesktopNotesBroadcast,
}: {
  children: ReactNode
  notesTickExternal?: number
  onExternalBump?: () => void
  onDesktopNotesBroadcast?: () => void
}) {
  const [notes, setNotes] = useState<DevNote[]>([])
  const [today, setToday] = useState<string>(() => localTodayIso())
  const [loading, setLoading] = useState<boolean>(false)
  const [internalTick, setInternalTick] = useState<number>(0)
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null)
  const [openAssistantTick, setOpenAssistantTick] = useState<number>(0)

  const refreshInFlightRef = useRef<Promise<void> | null>(null)

  const refreshNotes = useCallback(async () => {
    if (refreshInFlightRef.current) {
      return refreshInFlightRef.current
    }
    const run = (async () => {
      setLoading(true)
      try {
        const res = await listNotes({ includeClosed: true, includeArchived: true })
        setNotes(res.notes)
        if (res.today) setToday(res.today)
      } catch {
        // Keep last valid snapshot if backend is booting
      } finally {
        setLoading(false)
        refreshInFlightRef.current = null
      }
    })()
    refreshInFlightRef.current = run
    return run
  }, [])

  const bumpNotes = useCallback(() => {
    setInternalTick((c) => c + 1)
    onExternalBump?.()
    onDesktopNotesBroadcast?.()
  }, [onDesktopNotesBroadcast, onExternalBump])

  const triggerOpenAssistant = useCallback(() => {
    setOpenAssistantTick((c) => c + 1)
  }, [])

  useEffect(() => {
    void refreshNotes()
  }, [internalTick, notesTickExternal, refreshNotes])

  const withSync = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      const result = await fn()
      setInternalTick((c) => c + 1)
      onExternalBump?.()
      onDesktopNotesBroadcast?.()
      return result
    },
    [onDesktopNotesBroadcast, onExternalBump],
  )

  const addNote = useCallback((body: Parameters<typeof createNote>[0]) => withSync(() => createNote(body)), [withSync])
  const editNote = useCallback((id: string, patch: NotePatch) => withSync(() => patchNote(id, patch)), [withSync])
  const removeNote = useCallback(
    async (id: string) => {
      await withSync(() => deleteNote(id))
    },
    [withSync],
  )
  const toggleNoteTimer = useCallback(
    (id: string, action: 'start' | 'pause' | 'reset') => withSync(() => postNoteTimer(id, action)),
    [withSync],
  )
  const promoteNoteScope = useCallback(
    (body: {
      id: string
      scope: NoteScope
      linkedIssueKey?: string | null
      category?: NoteCategory
      pinned?: boolean
      archived?: boolean
    }) => withSync(() => promoteNote(body)),
    [withSync],
  )
  const saveDebugRecipe = useCallback(
    (body: Parameters<typeof createDebugRecipeNote>[0]) => withSync(() => createDebugRecipeNote(body)),
    [withSync],
  )
  const ackReminderAction = useCallback((id: string) => withSync(() => ackNoteReminder(id)), [withSync])
  const snoozeReminderAction = useCallback(
    (id: string, minutes: number) => withSync(() => snoozeNoteReminder(id, minutes)),
    [withSync],
  )
  const reorder = useCallback(
    async (orderedIds: string[]) => {
      await withSync(() => reorderNotes(orderedIds))
    },
    [withSync],
  )
  const clearDone = useCallback(() => withSync(() => clearDoneNotes()), [withSync])
  const queueWorklog = useCallback(
    (id: string, issueKey?: string | null) => withSync(() => queueNoteWorklog(id, issueKey)),
    [withSync],
  )
  const saveCheckpoint = useCallback(
    (body: { title: string; body?: string; linkedIssueKey?: string | null }) =>
      withSync(() => createCheckpointNote(body)),
    [withSync],
  )

  const activeNotes = useMemo(() => notes.filter((n) => !n.archived), [notes])
  const archivedNotes = useMemo(() => notes.filter((n) => Boolean(n.archived)), [notes])
  const openNotes = useMemo(
    () => activeNotes.filter((n) => n.status !== 'done' && n.status !== 'skipped'),
    [activeNotes],
  )
  const runningNote = useMemo(() => openNotes.find((n) => n.runningSince != null) ?? null, [openNotes])
  const noteCounts = useMemo(() => {
    const activeTodo = activeNotes.filter((n) => n.status === 'todo' || n.status === 'in_progress')
    return {
      open: activeTodo.length,
      urgent: activeTodo.filter((n) => n.category === 'urgent').length,
      running: activeTodo.some((n) => n.running),
    }
  }, [activeNotes])

  const value = useMemo<NotesContextValue>(
    () => ({
      notes,
      openNotes,
      activeNotes,
      archivedNotes,
      runningNote,
      today,
      loading,
      notesTick: internalTick + notesTickExternal,
      noteCounts,
      selectedNoteId,
      setSelectedNoteId,
      openAssistantTick,
      triggerOpenAssistant,
      refreshNotes,
      bumpNotes,
      addNote,
      editNote,
      removeNote,
      toggleNoteTimer,
      promoteNoteScope,
      saveDebugRecipe,
      ackReminder: ackReminderAction,
      snoozeReminder: snoozeReminderAction,
      reorder,
      clearDone,
      queueWorklog,
      saveCheckpoint,
      setOptimisticNotes: setNotes,
    }),
    [
      ackReminderAction,
      activeNotes,
      addNote,
      archivedNotes,
      bumpNotes,
      clearDone,
      editNote,
      internalTick,
      loading,
      noteCounts,
      notes,
      notesTickExternal,
      openAssistantTick,
      openNotes,
      promoteNoteScope,
      queueWorklog,
      refreshNotes,
      removeNote,
      reorder,
      runningNote,
      saveCheckpoint,
      saveDebugRecipe,
      selectedNoteId,
      snoozeReminderAction,
      today,
      toggleNoteTimer,
      triggerOpenAssistant,
    ],
  )

  return <NotesContext.Provider value={value}>{children}</NotesContext.Provider>
}

export function useNotesContext(): NotesContextValue {
  const ctx = useContext(NotesContext)
  if (!ctx) throw new Error('useNotesContext must be used within NotesProvider')
  return ctx
}

export type { NoteKind, NoteScope }
