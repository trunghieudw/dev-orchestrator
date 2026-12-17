import {
  Archive,
  ArrowUpRight,
  Ban,
  Check,
  CircleCheck,
  CircleDashed,
  Code2,
  Copy,
  FilePlus2,
  GitBranch,
  Image as ImageIcon,
  ListChecks,
  Loader2,
  Pause,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Tag,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react'
import { appendNoteToTaskPack, errorText, getStandup } from '../api/client'
import { useNotesContext } from '../contexts/NotesContext'
import {
  NOTE_CATEGORY_LABEL,
  NOTE_KIND_LABEL,
  NOTE_TEMPLATES,
  detectSecrets,
  extractIssueReferences,
  formatNoteClock,
  liveNoteSeconds,
  normalizeNoteSearchText,
  redactText,
  type NoteTemplatePreset,
} from '../notes'
import { uploadClipboardImage, findClipboardImageFile } from '../utils/clipboard-image'
import { buildRedactedQaPayload } from '../utils/note-assistant'
import {
  SLASH_ACTION_COMMANDS,
  analyzePastedText,
  extractNoteAttachmentImages,
  formatChecklistMarkdown,
  formatStacktraceDebugTemplate,
  parseSlashAction,
  searchPlaybookNotes,
  type SmartIntakeAnalysis,
} from '../utils/smart-intake'
import { noteCategoryMeta } from '../semantic'
import { parseJiraStarted } from '../../../server/src/utils/jira-time'
import type { DevNote, NoteCategory, NoteScope } from '../types'
import { ConfirmModal } from './ConfirmModal'
import { DateTimePicker } from './DatePicker'
import { DevNotesIcon } from './DevNotesIcon'
import { SelectDropdown } from './SelectDropdown'
import { SlidingTabs } from './SlidingTabs'
import { StatusBadge } from './StatusBadge'

type ScopeTab = NoteScope | 'archive'

type Props = {
  activeIssueKey: string | null
  onOpenDaily: () => void
  onOpenTask: (key: string) => void
  onInjectToWorklog?: (payload: { issueKey: string; text: string; target: 'worklog' | 'qa' }) => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

const SCOPE_TABS: Array<{ id: ScopeTab; label: string }> = [
  { id: 'daybook', label: 'Hôm nay' },
  { id: 'task', label: 'Theo Task' },
  { id: 'playbook', label: 'Sổ tay' },
  { id: 'archive', label: 'Lưu trữ' },
]

const CATEGORY_FILTER_OPTIONS: Array<{ value: 'all' | NoteCategory; label: string }> = [
  { value: 'all', label: 'Mọi nhóm' },
  { value: 'urgent', label: 'Gấp' },
  { value: 'todo', label: 'Việc cần làm' },
  { value: 'waiting', label: 'Chờ phản hồi' },
  { value: 'tech', label: 'Kỹ thuật / Code' },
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

function extractFencedBlocks(markdown: string): string[] {
  const blocks: string[] = []
  const re = /```[^\n]*\n([\s\S]*?)```/g
  for (const m of markdown.matchAll(re)) {
    const content = (m[1] ?? '').trim()
    if (content) blocks.push(content)
  }
  return blocks
}

export function DevNotesPage({ activeIssueKey, onOpenDaily, onOpenTask, onInjectToWorklog, onNotify }: Props) {
  const {
    notes,
    today,
    selectedNoteId,
    setSelectedNoteId,
    addNote,
    editNote,
    removeNote,
    toggleNoteTimer,
    promoteNoteScope,
    queueWorklog,
    clearDone,
  } = useNotesContext()

  const [scopeTab, setScopeTab] = useState<ScopeTab>('daybook')
  const [categoryFilter, setCategoryFilter] = useState<'all' | NoteCategory>('all')
  const [tagFilter, setTagFilter] = useState<string>('')
  const [searchQuery, setSearchQuery] = useState('')
  const [showClosed, setShowClosed] = useState(false)

  const [draft, setDraft] = useState('')
  const [maskDraftSecrets, setMaskDraftSecrets] = useState(false)
  const [savingDraft, setSavingDraft] = useState(false)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [draftIntake, setDraftIntake] = useState<{ analysis: SmartIntakeAnalysis; pastedText: string } | null>(null)
  const [bodyIntake, setBodyIntake] = useState<{ analysis: SmartIntakeAnalysis; pastedText: string } | null>(null)
  const [slashLogPending, setSlashLogPending] = useState<{ noteId: string | null; text: string } | null>(null)
  const [slashLogKeyDraft, setSlashLogKeyDraft] = useState('')

  const [titleDraft, setTitleDraft] = useState('')
  const [bodyDraft, setBodyDraft] = useState('')
  const [issueDraft, setIssueDraft] = useState('')
  const [tagsDraft, setTagsDraft] = useState('')
  const [checklistInput, setChecklistInput] = useState('')

  const [packTarget, setPackTarget] = useState<'spec.md' | 'kickoff-prompt.md'>('spec.md')
  const [appendingPack, setAppendingPack] = useState(false)
  const [queuingId, setQueuingId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<DevNote | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const captureTextareaRef = useRef<HTMLTextAreaElement>(null)
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null)

  const anyRunning = notes.some((note) => note.runningSince != null)
  useEffect(() => {
    if (!anyRunning) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [anyRunning])

  const allTags = useMemo(() => {
    const set = new Set<string>()
    for (const note of notes) {
      for (const t of note.tags ?? []) set.add(t)
    }
    return [...set].sort()
  }, [notes])

  const scopeCounts = useMemo(() => {
    const counts: Record<ScopeTab, number> = { daybook: 0, task: 0, playbook: 0, archive: 0 }
    for (const n of notes) {
      if (n.archived) {
        counts.archive += 1
        continue
      }
      if (!showClosed && n.scope !== 'playbook' && (n.status === 'done' || n.status === 'skipped')) continue
      counts[n.scope ?? 'daybook'] += 1
    }
    return counts
  }, [notes, showClosed])

  const visibleNotes = useMemo(() => {
    const qNorm = normalizeNoteSearchText(searchQuery)
    return notes.filter((note) => {
      if (scopeTab === 'archive') {
        if (!note.archived) return false
      } else {
        if (note.archived) return false
        if ((note.scope ?? 'daybook') !== scopeTab) return false
        if (!showClosed && scopeTab !== 'playbook' && (note.status === 'done' || note.status === 'skipped')) {
          return false
        }
      }
      if (categoryFilter !== 'all' && note.category !== categoryFilter) return false
      if (tagFilter && !(note.tags ?? []).includes(tagFilter)) return false
      if (qNorm) {
        const hay = normalizeNoteSearchText(
          [
            note.title,
            note.body,
            note.linkedIssueKey ?? '',
            note.targetMemberUsername ?? '',
            ...(note.tags ?? []),
            ...(note.checklist ?? []).map((c) => c.text),
            note.gitContext?.branch ?? '',
          ].join(' '),
        )
        if (!hay.includes(qNorm)) return false
      }
      return true
    })
  }, [categoryFilter, notes, scopeTab, searchQuery, showClosed, tagFilter])

  const selectedNote = useMemo(() => {
    if (selectedNoteId) {
      const exact = notes.find((n) => n.id === selectedNoteId)
      if (exact) return exact
    }
    return visibleNotes[0] ?? null
  }, [notes, selectedNoteId, visibleNotes])

  // Switch tab automatically when CommandPalette jumps directly to a note in another scope/archive
  useEffect(() => {
    if (!selectedNoteId) return
    const target = notes.find((n) => n.id === selectedNoteId)
    if (!target) return
    if (target.archived) {
      setScopeTab('archive')
    } else if (target.scope && target.scope !== scopeTab) {
      setScopeTab(target.scope)
    }
    if ((target.status === 'done' || target.status === 'skipped') && !target.archived) {
      setShowClosed(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNoteId])

  useEffect(() => {
    if (!selectedNote) {
      setTitleDraft('')
      setBodyDraft('')
      setIssueDraft('')
      setTagsDraft('')
      return
    }
    setTitleDraft(selectedNote.title)
    setBodyDraft(selectedNote.body)
    setIssueDraft(selectedNote.linkedIssueKey ?? '')
    setTagsDraft((selectedNote.tags ?? []).join(', '))
  }, [selectedNote?.id, selectedNote?.updatedAt])

  const draftSecretWarnings = useMemo(() => (draft.trim() ? detectSecrets(draft) : []), [draft])
  const liveBodySecrets = useMemo(
    () => detectSecrets(`${titleDraft}\n${bodyDraft}`),
    [bodyDraft, titleDraft],
  )
  const effectiveSecretWarnings =
    selectedNote?.secretWarnings && selectedNote.secretWarnings.length > 0
      ? selectedNote.secretWarnings
      : liveBodySecrets

  const issueRefs = useMemo(
    () => extractIssueReferences(`${titleDraft}\n${bodyDraft}`),
    [bodyDraft, titleDraft],
  )

  const codeBlocks = useMemo(() => extractFencedBlocks(bodyDraft), [bodyDraft])
  const bodyAttachments = useMemo(() => extractNoteAttachmentImages(bodyDraft), [bodyDraft])
  const isSlashDraft = draft.trimStart().startsWith('/')
  const parsedSlashDraft = useMemo(() => (isSlashDraft ? parseSlashAction(draft) : null), [draft, isSlashDraft])
  const slashFindHits = useMemo(() => {
    if (parsedSlashDraft?.type !== 'find') return []
    return searchPlaybookNotes(notes, parsedSlashDraft.query, 5)
  }, [notes, parsedSlashDraft])

  const run = useCallback(
    async (action: () => Promise<unknown>, okMsg?: string) => {
      try {
        await action()
        if (okMsg) onNotify(okMsg, 'ok')
      } catch (error) {
        onNotify(errorText(error), 'err')
      }
    },
    [onNotify],
  )

  async function applyTemplate(preset: NoteTemplatePreset) {
    setSavingDraft(true)
    try {
      const targetScope: NoteScope =
        scopeTab === 'archive' ? preset.scope : scopeTab
      const linked = targetScope === 'task' && activeIssueKey ? activeIssueKey : undefined
      const created = await addNote({
        title: `${preset.defaultTitle}${linked ? linked : 'Mới'}`,
        body: preset.body,
        category: preset.category,
        scope: targetScope,
        kind: preset.kind,
        linkedIssueKey: linked ?? null,
        tags: preset.tags,
      })
      setSelectedNoteId(created.id)
      onNotify(`Đã tạo ghi chú từ mẫu "${preset.label}"`, 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSavingDraft(false)
    }
  }

  async function executeSlashLog(noteId: string | null, text: string, issueKey: string | null) {
    setSavingDraft(true)
    try {
      let targetNoteId = noteId
      let resolvedKey = issueKey || activeIssueKey || null
      if (!targetNoteId && text.trim()) {
        const created = await addNote({
          rawInput: text,
          linkedIssueKey: resolvedKey,
          scope: resolvedKey ? 'task' : scopeTab === 'archive' ? 'daybook' : scopeTab,
          maskSecrets: maskDraftSecrets,
        })
        targetNoteId = created.id
        resolvedKey = created.linkedIssueKey || resolvedKey
        setSelectedNoteId(created.id)
      } else if (!targetNoteId && selectedNote) {
        targetNoteId = selectedNote.id
        resolvedKey = resolvedKey || selectedNote.linkedIssueKey
      }

      if (!targetNoteId) {
        onNotify('Chọn 1 ghi chú hoặc gõ `/log KEY-123 Nội dung` để nạp vào Logwork 9h', 'err')
        return
      }

      try {
        const res = await queueWorklog(targetNoteId, resolvedKey)
        setSlashLogPending(null)
        setSlashLogKeyDraft('')
        setDraft('')
        setDraftIntake(null)
        onNotify(`Đã nạp ghi chú vào Mục B Logwork 9h (${res.issueKey})`, 'ok')
      } catch (error) {
        if (!resolvedKey) {
          setSlashLogPending({ noteId: targetNoteId, text })
          setSlashLogKeyDraft(activeIssueKey ?? '')
          onNotify('Nhập mã issue (vd: ACME-1042) để hoàn tất /log', 'err')
        } else {
          onNotify(errorText(error), 'err')
        }
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSavingDraft(false)
    }
  }

  async function saveCapture(overrideRaw?: string) {
    const raw = overrideRaw ?? draft
    const trimmed = raw.trim()
    if (!trimmed || savingDraft) return

    const slash = parseSlashAction(trimmed)
    if (slash) {
      if (slash.type === 'template') {
        setDraft('')
        setDraftIntake(null)
        const preset = NOTE_TEMPLATES.find((t) => t.id === slash.templateId) ?? NOTE_TEMPLATES[0]!
        await applyTemplate(preset)
        return
      }
      if (slash.type === 'clear') {
        setDraft('')
        setDraftIntake(null)
        const res = await clearDone()
        onNotify(`Đã đưa ${res.clearedCount} ghi chú hoàn thành vào Lưu trữ`, 'ok')
        return
      }
      if (slash.type === 'standup') {
        setDraft('')
        await copyStandup()
        return
      }
      if (slash.type === 'find') {
        const firstHit = searchPlaybookNotes(notes, slash.query, 1)[0]
        if (!firstHit) {
          onNotify('Không tìm thấy snippet / Root Cause khớp trong Sổ tay', 'err')
          return
        }
        await copyText(firstHit.insertText, `Đã copy từ Sổ tay: ${firstHit.note.title}`)
        setDraft('')
        return
      }
      if (slash.type === 'log') {
        await executeSlashLog(slash.text ? null : selectedNote?.id ?? null, slash.text, slash.issueKey)
        return
      }
      if (slash.type === 'qa') {
        const targetKey = slash.issueKey || selectedNote?.linkedIssueKey || activeIssueKey
        if (!targetKey) {
          onNotify('Cần mã task (vd: `/qa ACME-1042`) hoặc chọn ghi chú đã gắn task', 'err')
          return
        }
        if (!onInjectToWorklog) {
          onNotify('Không thể mở Phiếu QA từ chế độ hiện tại', 'err')
          return
        }
        const sourceNote = slash.text
          ? { title: slash.text, body: '', checklist: [] }
          : selectedNote
            ? { title: titleDraft || selectedNote.title, body: bodyDraft, checklist: selectedNote.checklist }
            : null
        if (!sourceNote) {
          onNotify('Chọn 1 ghi chú hoặc gõ `/qa KEY-123 Nội dung`', 'err')
          return
        }
        const qa = buildRedactedQaPayload(sourceNote)
        onInjectToWorklog({ issueKey: targetKey, target: 'qa', text: qa.text })
        setDraft('')
        setDraftIntake(null)
        onNotify(
          `Đã đổ sang Phiếu QA (${targetKey})${qa.secretsRedacted ? ' · Secret Guard đã che token' : ''}`,
          'ok',
        )
        return
      }
      if (slash.type === 'pack') {
        const targetKey = slash.issueKey || selectedNote?.linkedIssueKey || activeIssueKey
        if (!targetKey) {
          onNotify('Cần mã task (vd: `/pack ACME-1042`) để nối vào .ai/tasks/', 'err')
          return
        }
        const title = slash.text || titleDraft || selectedNote?.title || ''
        const body = slash.text ? '' : bodyDraft || selectedNote?.body || ''
        if (!title.trim()) {
          onNotify('Chọn 1 ghi chú hoặc gõ `/pack KEY-123 Nội dung`', 'err')
          return
        }
        setAppendingPack(true)
        try {
          const res = await appendNoteToTaskPack({
            folderKey: targetKey,
            targetFile: slash.targetFile,
            title,
            body,
          })
          setDraft('')
          setDraftIntake(null)
          onNotify(
            `Đã nối vào .ai/tasks/${res.folderKey}/${res.targetFile}${res.secretsRedacted ? ' (Secret Guard đã che secret)' : ''}`,
            'ok',
          )
        } catch (error) {
          onNotify(errorText(error), 'err')
        } finally {
          setAppendingPack(false)
        }
        return
      }
    }

    let finalInput = raw
    let extraBody: string | undefined
    if (slash?.type === 'code') {
      finalInput = slash.text || 'Snippet kỹ thuật'
      extraBody = '```ts\n// Dán mã / log vào đây\n```'
    } else if (slash?.type === 'todo') {
      finalInput = slash.text || 'Checklist thực thi'
    } else if (slash?.type === 'callout') {
      finalInput = slash.text || 'Lưu ý quan trọng'
      extraBody = '> [!IMPORTANT]\n> Ghi chú lưu ý quan trọng'
    }

    setSavingDraft(true)
    try {
      const targetScope: NoteScope = scopeTab === 'archive' ? 'daybook' : scopeTab
      const created = await addNote({
        rawInput: finalInput,
        body: extraBody,
        scope: targetScope,
        linkedIssueKey: targetScope === 'task' && activeIssueKey ? activeIssueKey : undefined,
        category: categoryFilter === 'all' ? (slash?.type === 'code' ? 'tech' : undefined) : categoryFilter,
        checklist: slash?.type === 'todo' ? [{ text: finalInput, done: false }] : undefined,
        maskSecrets: maskDraftSecrets,
      })
      setDraft('')
      setDraftIntake(null)
      setMaskDraftSecrets(false)
      setSelectedNoteId(created.id)
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSavingDraft(false)
    }
  }

  async function handlePasteInTarget(event: ClipboardEvent<HTMLTextAreaElement>, target: 'draft' | 'body') {
    const imageFile = findClipboardImageFile(event.clipboardData)
    if (imageFile) {
      event.preventDefault()
      if (uploadingImage) return
      setUploadingImage(true)
      try {
        const saved = await uploadClipboardImage(imageFile, {
          noteId: target === 'body' ? selectedNote?.id ?? null : null,
          alt: imageFile.name || 'screenshot',
        })
        if (target === 'draft') {
          setDraft((prev) => `${prev.trimEnd()}${prev.trim() ? '\n' : ''}${saved.markdown}\n`)
        } else if (selectedNote) {
          const next = `${bodyDraft.trimEnd()}${bodyDraft.trim() ? '\n\n' : ''}${saved.markdown}\n`
          setBodyDraft(next)
          await editNote(selectedNote.id, { body: next })
        }
        onNotify(`Đã dán ảnh đính kèm (${saved.filename})`, 'ok')
      } catch (error) {
        onNotify(errorText(error), 'err')
      } finally {
        setUploadingImage(false)
      }
      return
    }

    const pastedText = event.clipboardData?.getData('text/plain') ?? ''
    if (!pastedText.trim()) return
    const analysis = analyzePastedText(pastedText)
    if (analysis.hasSecrets || analysis.isStacktrace || analysis.shouldSuggestChecklist) {
      if (target === 'draft') setDraftIntake({ analysis, pastedText })
      else setBodyIntake({ analysis, pastedText })
    }
  }

  function applySmartIntakeChecklist(target: 'draft' | 'body') {
    const intake = target === 'draft' ? draftIntake : bodyIntake
    if (!intake) return
    const md = formatChecklistMarkdown(intake.analysis.checklistLines)
    if (target === 'draft') {
      setDraft(md)
      setDraftIntake(null)
      onNotify(`Đã chuyển ${intake.analysis.checklistLines.length} dòng thành checklist - [ ]`, 'ok')
    } else if (selectedNote) {
      const nextBody = bodyDraft.includes(intake.pastedText)
        ? bodyDraft.replace(intake.pastedText, md)
        : `${bodyDraft.trimEnd()}${bodyDraft.trim() ? '\n\n' : ''}${md}`
      setBodyDraft(nextBody)
      setBodyIntake(null)
      const nextItems = [
        ...selectedNote.checklist,
        ...intake.analysis.checklistLines.map((text) => ({ text, done: false })),
      ].slice(0, 30)
      void run(
        () => editNote(selectedNote.id, { body: nextBody, checklist: nextItems }),
        `Đã chuyển ${intake.analysis.checklistLines.length} dòng sang checklist`,
      )
    }
  }

  function applySmartIntakeDebug(target: 'draft' | 'body') {
    const intake = target === 'draft' ? draftIntake : bodyIntake
    if (!intake) return
    const formatted = formatStacktraceDebugTemplate(intake.pastedText, intake.analysis.stacktraceKind)
    if (target === 'draft') {
      setDraftIntake(null)
      void run(async () => {
        const created = await addNote({
          title: `Root Cause: ${intake.pastedText.split(/\r?\n/)[0]?.trim().slice(0, 72) || 'Stacktrace'}`,
          body: formatted,
          category: 'tech',
          scope: activeIssueKey ? 'task' : 'playbook',
          linkedIssueKey: activeIssueKey,
          tags: ['debug', 'root-cause'],
          maskSecrets: maskDraftSecrets,
        })
        setDraft('')
        setSelectedNoteId(created.id)
      }, 'Đã áp mẫu Debug / Root Cause từ stacktrace')
    } else if (selectedNote) {
      const nextBody = bodyDraft.includes(intake.pastedText)
        ? bodyDraft.replace(intake.pastedText, formatted)
        : `${bodyDraft.trimEnd()}${bodyDraft.trim() ? '\n\n' : ''}${formatted}`
      setBodyDraft(nextBody)
      setBodyIntake(null)
      void run(
        () => editNote(selectedNote.id, { body: nextBody, category: 'tech' }),
        'Đã áp mẫu Debug / Root Cause vào ghi chú',
      )
    }
  }

  function applySmartIntakeMask(target: 'draft' | 'body') {
    if (target === 'draft') {
      setDraft((prev) => redactText(prev))
      setMaskDraftSecrets(true)
      setDraftIntake(null)
      onNotify('Đã che toàn bộ token nhạy cảm trong nháp', 'ok')
    } else if (selectedNote) {
      const masked = redactText(bodyDraft)
      setBodyDraft(masked)
      setBodyIntake(null)
      void run(
        () => editNote(selectedNote.id, { body: masked, maskSecrets: true }),
        'Đã che toàn bộ token nhạy cảm',
      )
    }
  }

  function insertBodySnippet(kind: 'code' | 'todo' | 'callout') {
    if (!selectedNote) return
    const snippet =
      kind === 'code'
        ? '\n```ts\n// Code / SQL / Log\n```\n'
        : kind === 'callout'
          ? '\n> [!NOTE]\n> Lưu ý quan trọng...\n'
          : '\n- [ ] Bước tiếp theo\n'
    const next = `${bodyDraft.trimEnd()}${bodyDraft.trim() ? '\n' : ''}${snippet}`.trimStart()
    setBodyDraft(next)
    void run(() => editNote(selectedNote.id, { body: next }))
    window.setTimeout(() => bodyTextareaRef.current?.focus(), 20)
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

  async function copyText(text: string, msg = 'Đã copy') {
    try {
      await navigator.clipboard.writeText(text)
      onNotify(msg, 'ok')
    } catch {
      onNotify('Không copy được clipboard', 'err')
    }
  }

  async function handleQueueToDaily(note: DevNote) {
    if (queuingId) return
    setQueuingId(note.id)
    try {
      const res = await queueWorklog(note.id)
      onNotify(`Đã đưa ghi chú sang Logwork 9h (${res.issueKey})`, 'ok')
      onOpenDaily()
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setQueuingId(null)
    }
  }

  async function handleAppendToTaskPack(note: DevNote) {
    const key = note.linkedIssueKey || activeIssueKey
    if (!key) {
      onNotify('Gắn mã issue (#KEY-123) cho ghi chú trước khi đưa vào Task Pack', 'err')
      return
    }
    setAppendingPack(true)
    try {
      const res = await appendNoteToTaskPack({
        folderKey: key,
        targetFile: packTarget,
        title: note.title,
        body: bodyDraft,
      })
      onNotify(
        `Đã nối vào ${res.folderKey}/${res.targetFile}${res.secretsRedacted ? ' (đã tự động che secret)' : ''}`,
        'ok',
      )
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setAppendingPack(false)
    }
  }

  return (
    <div className="scroll-stable h-full overflow-y-auto bg-white dark:bg-zinc-950">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-4 px-8 py-7">
        {/* Header chuẩn Grok Build */}
        <header>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="flex items-center gap-2 text-[22px] font-medium tracking-tight text-[#09090B] dark:text-zinc-50">
                <DevNotesIcon size={20} strokeWidth={1.5} className="text-[#111111] dark:text-zinc-100" />
                <span>Dev Notes</span>
              </h1>
              <p className="mt-0.5 text-[12.5px] text-[#71717A] dark:text-zinc-400">
                Ghi chú thực thi theo vòng đời task, đồng bộ Markdown tức thì tại <code>data/notes/</code> và kiểm soát Secret Guard.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {NOTE_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  disabled={savingDraft}
                  onClick={() => void applyTemplate(tpl)}
                  title={tpl.description}
                  className="btn btn-soft btn-xs"
                >
                  <Sparkles size={12} strokeWidth={1.5} />
                  <span>{tpl.label}</span>
                </button>
              ))}
              <button type="button" className="btn btn-primary btn-xs" onClick={() => void copyStandup()}>
                <Copy size={13} strokeWidth={1.5} />
                <span>Copy Standup</span>
              </button>
            </div>
          </div>

          <SlidingTabs
            variant="underline"
            value={scopeTab}
            onChange={(next) => setScopeTab(next)}
            ariaLabel="Vòng đời ghi chú"
            className="mt-4"
            options={SCOPE_TABS.map((t) => ({
              id: t.id,
              label: t.label,
              badge: scopeCounts[t.id] > 0 ? scopeCounts[t.id] : null,
            }))}
          />
        </header>

        {/* Thanh tìm kiếm & Lọc */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Search size={14} strokeWidth={1.5} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#71717A]" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Tìm toàn văn (hỗ trợ gõ không dấu, mã task, #tag, nhánh Git...)"
              className="field pl-8"
            />
          </div>
          <div className="w-[170px]">
            <SelectDropdown
              value={categoryFilter}
              ariaLabel="Lọc theo phân loại"
              options={CATEGORY_FILTER_OPTIONS}
              onChange={(val) => setCategoryFilter(val as NoteCategory | 'all')}
            />
          </div>
          <div className="w-[165px]">
            <SelectDropdown
              value={tagFilter}
              ariaLabel="Lọc theo tag"
              options={[
                { value: '', label: 'Tất cả #tag' },
                ...allTags.map((t) => ({ value: t, label: `#${t}` })),
              ]}
              onChange={(val) => setTagFilter(val)}
            />
          </div>
          {scopeTab !== 'archive' && scopeTab !== 'playbook' ? (
            <label className="ml-auto inline-flex cursor-pointer items-center gap-2 text-[12px] text-[#71717A] dark:text-zinc-400">
              <input
                type="checkbox"
                checked={showClosed}
                onChange={(event) => setShowClosed(event.target.checked)}
              />
              <span>Hiện đã đóng</span>
            </label>
          ) : null}
        </div>

        {/* Thân 2 cột: Danh sách + Trình soạn Execution */}
        <div className="grid gap-4 lg:grid-cols-[minmax(320px,400px)_minmax(0,1fr)]">
          {/* Cột trái */}
          <div className="flex flex-col gap-3">
            <section className="rounded-[14px] bg-[#F5F5F5] p-3.5 dark:bg-zinc-900">
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void saveCapture()
                }}
              >
                <textarea
                  ref={captureTextareaRef}
                  rows={draft.includes('\n') ? Math.min(4, draft.split('\n').length) : 2}
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value)
                    if (!event.target.value.trim()) setDraftIntake(null)
                  }}
                  onPaste={(event) => void handlePasteInTarget(event, 'draft')}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      void saveCapture()
                    }
                  }}
                  placeholder={`Ghi nhanh vào ${SCOPE_TABS.find((t) => t.id === scopeTab)?.label ?? 'Sổ'} (! gấp · #KEY-123 · /log · /qa · /pack · /find · Ctrl+V dán ảnh)`}
                  className="field resize-none bg-white text-[12.5px] dark:bg-zinc-950"
                />
                {draftIntake ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[#E4E4E7] bg-white px-2.5 py-2 text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
                    <Sparkles size={12} className="shrink-0 text-[#1D8BF1]" />
                    <span className="font-medium text-[#111111] dark:text-zinc-100">Smart Intake:</span>
                    {draftIntake.analysis.hasSecrets ? (
                      <button
                        type="button"
                        onClick={() => applySmartIntakeMask('draft')}
                        className="inline-flex items-center gap-1 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 font-semibold text-[#92400E]"
                      >
                        <ShieldAlert size={11} />
                        <span>Che token ({draftIntake.analysis.secrets.length})</span>
                      </button>
                    ) : null}
                    {draftIntake.analysis.shouldSuggestChecklist ? (
                      <button
                        type="button"
                        onClick={() => applySmartIntakeChecklist('draft')}
                        className="inline-flex items-center gap-1 rounded-full border border-[#E4E4E7] bg-[#F5F5F5] px-2 py-0.5 font-medium text-[#111111] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                      >
                        <ListChecks size={11} />
                        <span>Chuyển thành - [ ] ({draftIntake.analysis.checklistLines.length})</span>
                      </button>
                    ) : null}
                    {draftIntake.analysis.isStacktrace ? (
                      <button
                        type="button"
                        onClick={() => applySmartIntakeDebug('draft')}
                        className="inline-flex items-center gap-1 rounded-full border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 font-medium text-[#1D4ED8]"
                      >
                        <Code2 size={11} />
                        <span>Áp mẫu Debug / Root Cause</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setDraftIntake(null)}
                      aria-label="Đóng gợi ý Smart Intake"
                      className="ml-auto text-[#71717A] hover:text-[#111111] dark:hover:text-zinc-100"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ) : null}
                {isSlashDraft ? (
                  <div className="mt-2 space-y-2 rounded-[10px] border border-[#E4E4E7] bg-white p-2.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Terminal size={12} className="text-[#52525B] dark:text-zinc-400" />
                      {SLASH_ACTION_COMMANDS.map((entry) => (
                        <button
                          key={entry.command}
                          type="button"
                          title={entry.description}
                          onClick={() => {
                            if (entry.command === '/find' || entry.command === '/log') {
                              setDraft(`${entry.command} `)
                              captureTextareaRef.current?.focus()
                            } else {
                              void saveCapture(entry.command)
                            }
                          }}
                          className="rounded-full border border-[#E4E4E7] bg-[#F5F5F5] px-2 py-0.5 font-mono text-[10.5px] text-[#111111] hover:border-[#18181B] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                        >
                          {entry.command}
                        </button>
                      ))}
                    </div>
                    {parsedSlashDraft?.type === 'find' ? (
                      <div className="space-y-1 border-t border-[#EBEBEB] pt-2 dark:border-zinc-800">
                        <p className="text-[10.5px] font-medium text-[#71717A]">
                          Sổ tay (Playbook) · {slashFindHits.length} kết quả
                        </p>
                        {slashFindHits.length === 0 ? (
                          <p className="text-[11px] text-[#71717A]">Không tìm thấy snippet khớp.</p>
                        ) : (
                          slashFindHits.map((hit) => (
                            <div
                              key={hit.note.id}
                              className="flex items-center gap-1.5 rounded-lg bg-[#F5F5F5] px-2 py-1.5 dark:bg-zinc-900"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="truncate font-medium text-[#111111] dark:text-zinc-100">{hit.note.title}</p>
                                <p className="truncate font-mono text-[10px] text-[#71717A]">{hit.snippet}</p>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  if (selectedNote) {
                                    const next = `${bodyDraft.trimEnd()}${bodyDraft.trim() ? '\n\n' : ''}${hit.insertText}`
                                    setBodyDraft(next)
                                    void run(() => editNote(selectedNote.id, { body: next }), `Đã chèn "${hit.note.title}"`)
                                  } else {
                                    setDraft(hit.insertText)
                                  }
                                }}
                                className="btn btn-xs bg-white"
                              >
                                Chèn
                              </button>
                              <button
                                type="button"
                                onClick={() => void copyText(hit.insertText, `Đã copy "${hit.note.title}"`)}
                                className="btn btn-xs btn-soft"
                              >
                                Copy
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedNoteId(hit.note.id)
                                  setDraft('')
                                }}
                                className="btn btn-xs btn-ghost"
                                title="Mở ghi chú trong Sổ tay"
                              >
                                <ArrowUpRight size={11} />
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {slashLogPending ? (
                  <div className="mt-2 flex items-center gap-1.5 rounded-[10px] border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-1.5 text-[11px]">
                    <span className="font-medium text-[#1D4ED8]">Mã task cho /log:</span>
                    <input
                      value={slashLogKeyDraft}
                      onChange={(e) => setSlashLogKeyDraft(e.target.value.toUpperCase())}
                      placeholder="ACME-1042"
                      className="field h-6 w-28 bg-white font-mono text-[11px] uppercase"
                      autoFocus
                    />
                    <button
                      type="button"
                      disabled={!slashLogKeyDraft.trim()}
                      onClick={() => void executeSlashLog(slashLogPending.noteId, slashLogPending.text, slashLogKeyDraft.trim().toUpperCase())}
                      className="btn btn-xs btn-primary"
                    >
                      Nạp 9h
                    </button>
                    <button type="button" onClick={() => setSlashLogPending(null)} className="btn btn-xs btn-ghost">
                      Hủy
                    </button>
                  </div>
                ) : null}
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1 text-[11px]">
                    {uploadingImage ? (
                      <span className="inline-flex items-center gap-1 text-[#1D8BF1]">
                        <Loader2 size={11} className="animate-spin" />
                        <span>Đang lưu ảnh đính kèm...</span>
                      </span>
                    ) : draftSecretWarnings.length > 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 text-[#92400E]">
                        <ShieldAlert size={11} />
                        <span>{draftSecretWarnings[0]!.label}</span>
                        <button
                          type="button"
                          onClick={() => setMaskDraftSecrets((v) => !v)}
                          className="font-semibold underline"
                        >
                          {maskDraftSecrets ? 'Sẽ che' : 'Che token'}
                        </button>
                      </span>
                    ) : (
                      <span className="text-[#71717A] dark:text-zinc-400">Enter để lưu · Shift+Enter xuống dòng · Ctrl+V dán ảnh</span>
                    )}
                  </div>
                  <button type="submit" disabled={!draft.trim() || savingDraft || uploadingImage} className="btn btn-primary btn-xs">
                    <Plus size={12} />
                    <span>Thêm</span>
                  </button>
                </div>
              </form>
            </section>

            <ul
              key={`${scopeTab}:${categoryFilter}:${tagFilter}`}
              className="scroll-stable panel-enter max-h-[620px] space-y-2 overflow-y-auto pr-1"
            >
              {visibleNotes.length === 0 ? (
                <li className="rounded-[14px] border border-dashed border-[#E4E4E7] p-6 text-center text-[12.5px] text-[#71717A] dark:border-zinc-800 dark:text-zinc-400">
                  Không có ghi chú khớp bộ lọc hiện tại.
                </li>
              ) : (
                visibleNotes.map((note) => {
                  const selected = selectedNote?.id === note.id
                  const seconds = liveNoteSeconds(note, now)
                  const catMeta = noteCategoryMeta(note.category)
                  return (
                    <li key={note.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedNoteId(note.id)}
                        className={`w-full rounded-[14px] border p-3.5 text-left transition-colors ${
                          selected
                            ? 'border-[#111111] bg-[#FFFFFF] shadow-sm dark:border-zinc-400 dark:bg-zinc-900'
                            : 'border-transparent bg-[#F5F5F5] hover:border-[#D4D4D8] dark:bg-zinc-900/70 dark:hover:border-zinc-700'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          {note.status === 'done' ? (
                            <CircleCheck size={14} strokeWidth={1.6} className="text-[#22C55E]" />
                          ) : note.status === 'skipped' ? (
                            <Ban size={14} strokeWidth={1.5} className="text-[#A1A1AA]" />
                          ) : (
                            <CircleDashed size={14} strokeWidth={1.5} className="text-[#71717A]" />
                          )}
                          <StatusBadge tier={catMeta.tier} tone={catMeta.tone}>
                            {NOTE_CATEGORY_LABEL[note.category]}
                          </StatusBadge>
                          {note.kind !== 'note' ? (
                            <span className="rounded-full bg-[#EFF6FF] px-1.5 py-0.5 text-[10px] font-medium text-[#1D4ED8]">
                              {NOTE_KIND_LABEL[note.kind]}
                            </span>
                          ) : null}
                          {note.pinned ? <Pin size={12} className="text-[#1D8BF1]" /> : null}
                          {note.secretWarnings && note.secretWarnings.length > 0 ? (
                            <ShieldAlert size={13} className="text-[#D97706]" />
                          ) : null}
                          <span className="ml-auto text-[11px] tabular-nums text-[#71717A] dark:text-zinc-400">
                            {seconds > 0 || note.running ? formatNoteClock(seconds) : note.targetDate}
                          </span>
                        </div>

                        <p
                          className={`mt-1.5 line-clamp-2 text-[13.5px] font-medium ${
                            note.status === 'done' ? 'text-[#71717A] line-through' : 'text-[#111111] dark:text-zinc-100'
                          }`}
                        >
                          {note.title}
                        </p>

                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {note.linkedIssueKey ? (
                            <span className="rounded border border-[#E4E4E7] bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-[#3F3F46] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                              #{note.linkedIssueKey}
                            </span>
                          ) : null}
                          {note.targetMemberUsername ? (
                            <span className="rounded-full bg-[#F3E8FF] px-1.5 py-0.5 text-[10.5px] text-[#6B21A8]">
                              @{note.targetMemberUsername}
                            </span>
                          ) : null}
                          {(note.tags ?? []).slice(0, 3).map((tag) => (
                            <span key={tag} className="rounded-full bg-[#EAEAEA] px-1.5 py-0.5 font-mono text-[10px] text-[#52525B] dark:bg-zinc-800 dark:text-zinc-400">
                              #{tag}
                            </span>
                          ))}
                          {note.overdueDays > 0 && note.status !== 'done' && note.status !== 'skipped' ? (
                            <StatusBadge tier="neutral" tone="warning">
                              Tồn {note.overdueDays}d
                            </StatusBadge>
                          ) : null}
                        </div>
                      </button>
                    </li>
                  )
                })
              )}
            </ul>
          </div>

          {/* Cột phải: Chi tiết & Thao tác thực thi */}
          <div className="rounded-[14px] bg-[#F5F5F5] p-5 dark:bg-zinc-900">
            {!selectedNote ? (
              <div className="flex min-h-[420px] flex-col items-center justify-center text-center text-[#71717A] dark:text-zinc-400">
                <DevNotesIcon size={28} strokeWidth={1.3} variant="stacked" className="mb-2 opacity-75" />
                <p className="text-[13.5px] font-medium text-[#111111] dark:text-zinc-100">Chọn một ghi chú để xem hoặc chỉnh sửa</p>
                <p className="mt-1 text-[12px]">Hoặc bấm một trong 3 mẫu dựng sẵn ở góc trên để bắt đầu ngay.</p>
              </div>
            ) : (
              <div key={selectedNote.id} className="panel-enter space-y-4">
                {/* Thanh hành động đầu ghi chú */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E4E4E7] pb-3 dark:border-zinc-800">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() =>
                        void run(() =>
                          editNote(selectedNote.id, { status: selectedNote.status === 'done' ? 'todo' : 'done' }),
                        )
                      }
                    >
                      {selectedNote.status === 'done' ? <RotateCcw size={12} /> : <Check size={12} />}
                      <span>{selectedNote.status === 'done' ? 'Mở lại' : 'Hoàn thành'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() =>
                        void run(() => toggleNoteTimer(selectedNote.id, selectedNote.running ? 'pause' : 'start'))
                      }
                    >
                      {selectedNote.running ? <Pause size={12} /> : <Play size={12} />}
                      <span className="tabular-nums">
                        {selectedNote.running
                          ? formatNoteClock(liveNoteSeconds(selectedNote, now))
                          : selectedNote.trackedSeconds > 0
                            ? formatNoteClock(selectedNote.trackedSeconds)
                            : 'Bấm giờ'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => void run(() => editNote(selectedNote.id, { pinned: !selectedNote.pinned }))}
                    >
                      <Pin size={12} className={selectedNote.pinned ? 'text-[#1D8BF1]' : ''} />
                      <span>{selectedNote.pinned ? 'Bỏ ghim' : 'Ghim'}</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="w-[140px]">
                      <SelectDropdown
                        value={selectedNote.scope ?? 'daybook'}
                        ariaLabel="Chuyển vòng đời ghi chú"
                        options={[
                          { value: 'daybook', label: 'Hôm nay' },
                          { value: 'task', label: 'Theo Task' },
                          { value: 'playbook', label: 'Sổ tay (Playbook)' },
                        ]}
                        onChange={(nextScope) =>
                          void run(
                            () => promoteNoteScope({ id: selectedNote.id, scope: nextScope as NoteScope }),
                            `Đã chuyển sang ${SCOPE_TABS.find((t) => t.id === nextScope)?.label ?? nextScope}`,
                          )
                        }
                      />
                    </div>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() =>
                        void run(
                          () => editNote(selectedNote.id, { archived: !selectedNote.archived }),
                          selectedNote.archived ? 'Đã khôi phục từ Lưu trữ' : 'Đã chuyển vào Lưu trữ',
                        )
                      }
                    >
                      <Archive size={12} />
                      <span>{selectedNote.archived ? 'Khôi phục' : 'Lưu trữ'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs text-[#DC2626]"
                      onClick={() => setPendingDelete(selectedNote)}
                      title="Xóa ghi chú"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                {/* Cảnh báo Secret Guard 2 mức */}
                {effectiveSecretWarnings.length > 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 text-[12px] text-[#92400E]">
                    <div className="flex min-w-0 items-center gap-2">
                      <ShieldAlert size={16} strokeWidth={1.6} className="shrink-0 text-[#D97706]" />
                      <div className="min-w-0">
                        <p className="font-medium">
                          Secret Guard phát hiện {effectiveSecretWarnings.length} chuỗi nhạy cảm (
                          {effectiveSecretWarnings.map((w) => w.label).slice(0, 2).join(', ')})
                        </p>
                        <p className="text-[11px] opacity-85">
                          Vẫn giữ nguyên khi lưu local; tự động che nếu đẩy sang Task Pack / Jira Comment / Diagnostics.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void run(() => editNote(selectedNote.id, { maskSecrets: true }), 'Đã che toàn bộ token nhạy cảm trong ghi chú')
                      }
                      className="btn btn-xs border-[#F59E0B] bg-white font-semibold text-[#92400E] hover:bg-[#FEF3C7]"
                    >
                      Che token
                    </button>
                  </div>
                ) : null}

                {/* Git Context / Debug Recipe banner */}
                {selectedNote.gitContext ? (
                  <div className="rounded-[10px] border border-[#E4E4E7] bg-white px-3 py-2 text-[12px] dark:border-zinc-800 dark:bg-zinc-950">
                    <div className="flex flex-wrap items-center gap-2">
                      <GitBranch size={13} className="text-[#1D8BF1]" />
                      <span className="font-mono font-medium text-[#111111] dark:text-zinc-100">
                        {selectedNote.gitContext.branch}
                      </span>
                      {selectedNote.gitContext.repoName ? (
                        <span className="text-[#71717A]">({selectedNote.gitContext.repoName})</span>
                      ) : null}
                    </div>
                    {selectedNote.gitContext.dirtyFiles && selectedNote.gitContext.dirtyFiles.length > 0 ? (
                      <p className="mt-1 truncate font-mono text-[11px] text-[#71717A]">
                        Files: {selectedNote.gitContext.dirtyFiles.join(', ')}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {selectedNote.debugRecipe ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#E4E4E7] bg-white px-3 py-2 text-[12px] dark:border-zinc-800 dark:bg-zinc-950">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusBadge tone={selectedNote.debugRecipe.status && selectedNote.debugRecipe.status >= 400 ? 'danger' : 'success'} surface="white">
                        {selectedNote.debugRecipe.method} {selectedNote.debugRecipe.status ?? ''}
                      </StatusBadge>
                      <span className="min-w-0 truncate font-mono text-[11.5px]">{selectedNote.debugRecipe.url}</span>
                    </div>
                    {selectedNote.debugRecipe.curl ? (
                      <button
                        type="button"
                        onClick={() => void copyText(selectedNote.debugRecipe!.curl!, 'Đã copy cURL (đã che auth)')}
                        className="btn btn-xs btn-soft shrink-0"
                      >
                        <Copy size={11} />
                        <span>Copy cURL</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {/* Tiêu đề & Nội dung */}
                <div>
                  <input
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={() => {
                      const trimmed = titleDraft.trim()
                      if (trimmed && trimmed !== selectedNote.title) {
                        void run(() => editNote(selectedNote.id, { title: trimmed }))
                      }
                    }}
                    className="w-full rounded-lg border border-transparent bg-transparent px-1 py-1 text-[16px] font-semibold text-[#111111] outline-none focus:border-[#D4D4D8] focus:bg-white dark:text-zinc-50 dark:focus:border-zinc-700 dark:focus:bg-zinc-950"
                  />

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <button type="button" onClick={() => insertBodySnippet('code')} className="btn btn-xs bg-white">
                      <Code2 size={12} />
                      <span>/code</span>
                    </button>
                    <button type="button" onClick={() => insertBodySnippet('todo')} className="btn btn-xs bg-white">
                      <CircleCheck size={12} />
                      <span>/todo</span>
                    </button>
                    <button type="button" onClick={() => insertBodySnippet('callout')} className="btn btn-xs bg-white">
                      <Sparkles size={12} />
                      <span>/callout</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDraft('/find ')
                        captureTextareaRef.current?.focus()
                      }}
                      className="btn btn-xs bg-white"
                      title="Tra cứu snippet / Root Cause từ Sổ tay"
                    >
                      <Search size={12} />
                      <span>/find</span>
                    </button>
                    {issueRefs.map((refKey) => (
                      <button
                        key={refKey}
                        type="button"
                        onClick={() => onOpenTask(refKey)}
                        className="inline-flex items-center gap-1 rounded-full border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 font-mono text-[11px] font-medium text-[#1D4ED8] hover:bg-[#DBEAFE]"
                      >
                        <span>[[{refKey}]]</span>
                        <ArrowUpRight size={11} />
                      </button>
                    ))}
                  </div>

                  {bodyIntake ? (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[#E4E4E7] bg-white px-2.5 py-2 text-[11.5px] dark:border-zinc-800 dark:bg-zinc-950">
                      <Sparkles size={12} className="shrink-0 text-[#1D8BF1]" />
                      <span className="font-medium text-[#111111] dark:text-zinc-100">Smart Intake:</span>
                      {bodyIntake.analysis.hasSecrets ? (
                        <button
                          type="button"
                          onClick={() => applySmartIntakeMask('body')}
                          className="inline-flex items-center gap-1 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 font-semibold text-[#92400E]"
                        >
                          <ShieldAlert size={11} />
                          <span>Che token</span>
                        </button>
                      ) : null}
                      {bodyIntake.analysis.shouldSuggestChecklist ? (
                        <button
                          type="button"
                          onClick={() => applySmartIntakeChecklist('body')}
                          className="inline-flex items-center gap-1 rounded-full border border-[#E4E4E7] bg-[#F5F5F5] px-2 py-0.5 font-medium text-[#111111] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                        >
                          <ListChecks size={11} />
                          <span>Chuyển thành checklist ({bodyIntake.analysis.checklistLines.length})</span>
                        </button>
                      ) : null}
                      {bodyIntake.analysis.isStacktrace ? (
                        <button
                          type="button"
                          onClick={() => applySmartIntakeDebug('body')}
                          className="inline-flex items-center gap-1 rounded-full border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 font-medium text-[#1D4ED8]"
                        >
                          <Code2 size={11} />
                          <span>Áp mẫu Debug / Root Cause</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setBodyIntake(null)}
                        aria-label="Đóng Smart Intake"
                        className="ml-auto text-[#71717A] hover:text-[#111111]"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ) : null}

                  <textarea
                    ref={bodyTextareaRef}
                    rows={selectedNote.category === 'tech' || selectedNote.scope === 'playbook' ? 10 : 7}
                    value={bodyDraft}
                    onChange={(e) => setBodyDraft(e.target.value)}
                    onPaste={(e) => void handlePasteInTarget(e, 'body')}
                    onBlur={() => {
                      if (bodyDraft !== selectedNote.body) {
                        void run(() => editNote(selectedNote.id, { body: bodyDraft }))
                      }
                    }}
                    placeholder="Nội dung chi tiết Markdown, SQL, JSON log, stacktrace, tham chiếu [[KEY-123]], hoặc Ctrl+V dán ảnh..."
                    className="field mt-2 font-mono text-[12.5px] leading-5 bg-white dark:bg-zinc-950"
                  />

                  {bodyAttachments.length > 0 ? (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {bodyAttachments.map((img) => (
                        <a
                          key={img.url}
                          href={img.url}
                          target="_blank"
                          rel="noreferrer"
                          title={`Mở ảnh: ${img.alt}`}
                          className="group relative overflow-hidden rounded-[10px] border border-[#E4E4E7] bg-white p-1 transition-colors hover:border-[#1D8BF1] dark:border-zinc-800 dark:bg-zinc-950"
                        >
                          <img
                            src={img.url}
                            alt={img.alt}
                            loading="lazy"
                            className="h-20 w-28 rounded-[7px] object-cover"
                          />
                          <span className="mt-1 flex items-center gap-1 truncate px-0.5 text-[10px] text-[#71717A]">
                            <ImageIcon size={10} />
                            <span className="max-w-[96px] truncate">{img.alt}</span>
                          </span>
                        </a>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* Khối Code trích xuất để Copy 1-click */}
                {codeBlocks.length > 0 ? (
                  <div className="space-y-2">
                    {codeBlocks.map((block, idx) => (
                      <div key={idx} className="rounded-[10px] border border-[#E4E4E7] bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
                        <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#71717A]">
                          <span className="font-medium">Khối code #{idx + 1}</span>
                          <button type="button" className="btn btn-xs btn-soft" onClick={() => void copyText(block, 'Đã copy khối code')}>
                            <Copy size={11} />
                            <span>Copy khối này</span>
                          </button>
                        </div>
                        <pre className="max-h-40 overflow-auto rounded bg-[#FAFAFA] p-2 font-mono text-[11.5px] dark:bg-zinc-900">
                          {block}
                        </pre>
                      </div>
                    ))}
                  </div>
                ) : null}

                {/* Thuộc tính & Liên kết */}
                <div className="grid gap-3 md:grid-cols-3">
                  <div className="text-[12px] text-[#71717A]">
                    Nhắc lúc
                    <DateTimePicker
                      value={remindValue(selectedNote.remindAt)}
                      allowClear
                      placeholder="Chưa đặt nhắc"
                      ariaLabel={`Nhắc lúc cho ${selectedNote.title}`}
                      className="mt-1"
                      onChange={(next) => {
                        if (next !== remindValue(selectedNote.remindAt)) {
                          void run(() => editNote(selectedNote.id, { remindAt: next || null }))
                        }
                      }}
                    />
                  </div>
                  <label className="text-[12px] text-[#71717A]">
                    Mã Task Jira
                    <input
                      value={issueDraft}
                      onChange={(e) => setIssueDraft(e.target.value.toUpperCase())}
                      placeholder="ACME-1042"
                      className="field mt-1 font-mono uppercase bg-white dark:bg-zinc-950"
                      onBlur={() => {
                        const next = issueDraft.trim().toUpperCase()
                        if (next !== (selectedNote.linkedIssueKey ?? '')) {
                          void run(() => editNote(selectedNote.id, { linkedIssueKey: next || null }))
                        }
                      }}
                    />
                  </label>
                  <label className="text-[12px] text-[#71717A]">
                    <span className="inline-flex items-center gap-1">
                      <Tag size={11} />
                      <span>Tags (cách bởi dấu phẩy)</span>
                    </span>
                    <input
                      value={tagsDraft}
                      onChange={(e) => setTagsDraft(e.target.value)}
                      placeholder="sql, cache, hotfix"
                      className="field mt-1 bg-white dark:bg-zinc-950"
                      onBlur={() => {
                        const parsed = tagsDraft
                          .split(',')
                          .map((t) => t.trim().replace(/^#/, '').toLowerCase())
                          .filter(Boolean)
                        if (parsed.join(',') !== (selectedNote.tags ?? []).join(',')) {
                          void run(() => editNote(selectedNote.id, { tags: parsed }))
                        }
                      }}
                    />
                  </label>
                </div>

                {/* Checklist */}
                <div className="rounded-[12px] border border-[#E4E4E7] bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
                  <p className="text-[12px] font-medium text-[#111111] dark:text-zinc-100">Checklist thực thi</p>
                  {selectedNote.checklist.length > 0 ? (
                    <ul className="mt-2 space-y-1.5">
                      {selectedNote.checklist.map((item) => (
                        <li key={item.id}>
                          <label className="flex cursor-pointer items-center gap-2 text-[12.5px]">
                            <input
                              type="checkbox"
                              checked={item.done}
                              onChange={() =>
                                void run(() =>
                                  editNote(selectedNote.id, {
                                    checklist: selectedNote.checklist.map((entry) =>
                                      entry.id === item.id ? { ...entry, done: !entry.done } : entry,
                                    ),
                                  }),
                                )
                              }
                            />
                            <span className={item.done ? 'text-[#71717A] line-through' : 'text-[#111111] dark:text-zinc-200'}>
                              {item.text}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <form
                    className="mt-2 flex gap-2"
                    onSubmit={(event) => {
                      event.preventDefault()
                      const text = checklistInput.trim()
                      if (!text) return
                      void run(async () => {
                        await editNote(selectedNote.id, { checklist: [...selectedNote.checklist, { text, done: false }] })
                        setChecklistInput('')
                      })
                    }}
                  >
                    <input
                      value={checklistInput}
                      onChange={(e) => setChecklistInput(e.target.value)}
                      placeholder="Thêm bước checklist..."
                      className="field"
                    />
                    <button type="submit" className="btn btn-soft">Thêm</button>
                  </form>
                </div>

                {/* Thanh hành động đầu ra (Logwork / Worklog Comment / Task Pack) */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E4E4E7] pt-3 dark:border-zinc-800">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={queuingId === selectedNote.id}
                      className="btn btn-xs bg-white"
                      onClick={() => void handleQueueToDaily(selectedNote)}
                    >
                      {queuingId === selectedNote.id ? 'Đang đưa...' : 'Đưa sang Logwork 9h'}
                    </button>
                    {onInjectToWorklog && (selectedNote.linkedIssueKey || activeIssueKey) ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-xs bg-white"
                          onClick={() =>
                            onInjectToWorklog({
                              issueKey: (selectedNote.linkedIssueKey || activeIssueKey)!,
                              target: 'worklog',
                              text: `${selectedNote.title}${bodyDraft.trim() ? `\n${bodyDraft.trim()}` : ''}`,
                            })
                          }
                        >
                          <Send size={11} />
                          <span>Đổ vào Worklog</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-xs bg-white"
                          onClick={() => {
                            const qa = buildRedactedQaPayload({
                              title: titleDraft || selectedNote.title,
                              body: bodyDraft,
                              checklist: selectedNote.checklist,
                            })
                            onInjectToWorklog({
                              issueKey: (selectedNote.linkedIssueKey || activeIssueKey)!,
                              target: 'qa',
                              text: qa.text,
                            })
                            if (qa.secretsRedacted) {
                              onNotify('Secret Guard đã tự động che token trước khi đổ vào Phiếu QA', 'ok')
                            }
                          }}
                        >
                          <Send size={11} />
                          <span>Đổ vào Phiếu QA</span>
                        </button>
                      </>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <div className="w-[140px]">
                      <SelectDropdown
                        value={packTarget}
                        ariaLabel="File Task Pack đích"
                        options={[
                          { value: 'spec.md', label: 'spec.md' },
                          { value: 'kickoff-prompt.md', label: 'kickoff-prompt.md' },
                        ]}
                        onChange={(v) => setPackTarget(v as 'spec.md' | 'kickoff-prompt.md')}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={appendingPack || (!selectedNote.linkedIssueKey && !activeIssueKey)}
                      onClick={() => void handleAppendToTaskPack(selectedNote)}
                      className="btn btn-xs btn-primary"
                      title="Nối nội dung (đã qua Secret Guard) vào Task Pack"
                    >
                      <FilePlus2 size={12} />
                      <span>{appendingPack ? 'Đang gắn...' : 'Gắn vào Task Pack'}</span>
                    </button>
                  </div>
                </div>

                {selectedNote.mdRelativePath ? (
                  <p className="text-[11px] font-mono text-[#71717A] dark:text-zinc-500">
                    Markdown sync: data/notes/{selectedNote.mdRelativePath}
                  </p>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(pendingDelete)}
        title="Xóa ghi chú"
        message={pendingDelete ? `Xóa "${pendingDelete.title}"? File Markdown liên kết cũng sẽ được xóa.` : ''}
        confirmLabel="Xóa"
        busy={deleting}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (!pendingDelete) return
          const target = pendingDelete
          setDeleting(true)
          void removeNote(target.id)
            .then(() => {
              setPendingDelete(null)
              if (selectedNoteId === target.id) setSelectedNoteId(null)
              onNotify('Đã xóa ghi chú', 'ok')
            })
            .catch((error) => onNotify(errorText(error), 'err'))
            .finally(() => setDeleting(false))
        }}
      />
    </div>
  )
}
