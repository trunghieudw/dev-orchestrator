import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react'
import { AlertTriangle, Check, CircleCheck, CircleDashed, Code2, Image as ImageIcon, ListChecks, Loader2, Pause, Pin, Play, Plus, ShieldAlert, Sparkles, X } from 'lucide-react'
import { errorText } from '../api/client'
import { NotesProvider, useNotesContext } from '../contexts/NotesContext'
import { useDesktopBridge } from '../hooks/useDesktopBridge'
import { detectSecrets, formatNoteClock, liveNoteSeconds, parseSmartNoteCapture, redactText, showInTodayDrawer } from '../notes'
import { findClipboardImageFile, uploadClipboardImage } from '../utils/clipboard-image'
import {
  analyzePastedText,
  extractNoteAttachmentImages,
  formatChecklistMarkdown,
  formatStacktraceDebugTemplate,
  type SmartIntakeAnalysis,
} from '../utils/smart-intake'
import { DevNotesIcon } from './DevNotesIcon'
import { StatusBadge } from './StatusBadge'

function QuickCaptureInner() {
  const desktop = useDesktopBridge({
    onNotesChanged: () => {
      void refreshNotes()
    },
    onFocusQuickCapture: () => {
      window.setTimeout(() => inputRef.current?.focus(), 20)
    },
  })
  const { openNotes, today, addNote, editNote, toggleNoteTimer, refreshNotes } = useNotesContext()
  const [draft, setDraft] = useState('')
  const [maskSecrets, setMaskSecrets] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [pasteIntake, setPasteIntake] = useState<{ analysis: SmartIntakeAnalysis; pastedText: string } | null>(null)
  const [statusMsg, setStatusMsg] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const smartPreview = draft.trim() ? parseSmartNoteCapture(draft) : null
  const secretWarnings = useMemo(() => (draft.trim() ? detectSecrets(draft) : []), [draft])
  const draftAttachments = useMemo(() => extractNoteAttachmentImages(draft), [draft])
  const todayList = useMemo(() => openNotes.filter((n) => showInTodayDrawer(n, today)).slice(0, 6), [openNotes, today])
  const anyRunning = todayList.some((n) => n.runningSince != null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (pasteIntake) {
          setPasteIntake(null)
          inputRef.current?.focus()
          return
        }
        if (draft.trimStart().startsWith('/')) {
          setDraft('')
          inputRef.current?.focus()
          return
        }
        void desktop.hideQuickCapture()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [desktop, draft, pasteIntake])

  useEffect(() => {
    if (!anyRunning) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [anyRunning])

  async function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const imageFile = findClipboardImageFile(event.clipboardData)
    if (imageFile) {
      event.preventDefault()
      if (uploadingImage) return
      setUploadingImage(true)
      setStatusMsg(null)
      try {
        const saved = await uploadClipboardImage(imageFile, { alt: imageFile.name || 'screenshot' })
        setDraft((prev) => `${prev.trimEnd()}${prev.trim() ? '\n' : ''}${saved.markdown}\n`)
        await desktop.notifyNotesChanged()
        setStatusMsg({ text: `Đã dán ảnh (${saved.filename})`, tone: 'ok' })
      } catch (err) {
        setStatusMsg({ text: errorText(err), tone: 'err' })
      } finally {
        setUploadingImage(false)
      }
      return
    }

    const pastedText = event.clipboardData?.getData('text/plain') ?? ''
    if (!pastedText.trim()) return
    const analysis = analyzePastedText(pastedText)
    if (analysis.hasSecrets || analysis.isStacktrace || analysis.shouldSuggestChecklist) {
      setPasteIntake({ analysis, pastedText })
    }
  }

  async function submit() {
    const raw = draft
    if (!raw.trim() || saving) return
    setSaving(true)
    setStatusMsg(null)
    try {
      await addNote({ rawInput: raw, maskSecrets })
      setDraft('')
      setPasteIntake(null)
      setMaskSecrets(false)
      await desktop.notifyNotesChanged()
      setStatusMsg({ text: 'Đã lưu vào Dev Notes', tone: 'ok' })
      window.setTimeout(() => {
        setStatusMsg(null)
        inputRef.current?.focus()
      }, 900)
    } catch (err) {
      setStatusMsg({ text: errorText(err), tone: 'err' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden border border-[#E5DFD3] bg-[#FFFDF8] text-[#111111] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100">
      <div className="h-[3px] w-full shrink-0 bg-gradient-to-r from-[#18181B] via-[#1D8BF1] to-[#E5DFD3]" />

      <header
        className="flex shrink-0 items-center justify-between gap-2 border-b border-[#EFE9DC] bg-[#FAF6EC] px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[#EFE9DC] text-[#111111] dark:bg-zinc-800 dark:text-zinc-100">
            <DevNotesIcon size={14} strokeWidth={1.6} />
          </span>
          <span className="text-[12.5px] font-semibold">Quick Note</span>
          <span className="rounded-full bg-[#EFE9DC] px-1.5 py-0.5 text-[10.5px] tabular-nums text-[#52525B] dark:bg-zinc-800 dark:text-zinc-400">
            {openNotes.length}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void desktop.hideQuickCapture()}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          aria-label="Đóng Quick Capture"
          title="Ẩn và quay lại IDE (Esc)"
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#71717A] hover:bg-[#EFE9DC] hover:text-[#111111] dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <X size={14} strokeWidth={1.75} />
        </button>
      </header>

      <div className="border-b border-[#EFE9DC] px-4 py-2.5 dark:border-zinc-800">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
          className="flex items-start gap-2"
        >
          <textarea
            ref={inputRef}
            autoFocus
            rows={draft.includes('\n') ? Math.min(4, draft.split('\n').length) : 2}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              if (!e.target.value.trim()) setPasteIntake(null)
            }}
            onPaste={(e) => void handlePaste(e)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void submit()
              }
            }}
            placeholder="Ghi nhanh (! gấp · #KEY-123 · #tag · @14:30) hoặc Ctrl+V dán ảnh / code… (Enter lưu, Esc ẩn)"
            className="field min-h-[48px] flex-1 resize-none border-[#E5DFD3] bg-white py-1.5 text-[12.5px] leading-5 dark:border-zinc-700 dark:bg-zinc-900"
          />
          <button
            type="submit"
            disabled={!draft.trim() || saving || uploadingImage}
            className="btn btn-primary h-9 shrink-0 rounded-full px-3"
          >
            {uploadingImage ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} strokeWidth={1.75} />}
          </button>
        </form>

        {draftAttachments.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {draftAttachments.map((img) => (
              <div
                key={img.url}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#E5DFD3] bg-white px-1.5 py-0.5 text-[10.5px] dark:border-zinc-700 dark:bg-zinc-900"
              >
                <img src={img.url} alt={img.alt} className="h-5 w-7 rounded object-cover" />
                <ImageIcon size={10} className="text-[#71717A]" />
                <span className="max-w-[110px] truncate">{img.alt}</span>
              </div>
            ))}
          </div>
        ) : null}

        {pasteIntake ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[#E5DFD3] bg-[#FAF6EC] px-2 py-1 text-[10.5px] dark:border-zinc-800 dark:bg-zinc-900">
            <Sparkles size={11} className="shrink-0 text-[#1D8BF1]" />
            {pasteIntake.analysis.hasSecrets ? (
              <button
                type="button"
                onClick={() => {
                  setDraft((prev) => redactText(prev))
                  setMaskSecrets(true)
                  setPasteIntake(null)
                  setStatusMsg({ text: 'Đã che token nhạy cảm', tone: 'ok' })
                }}
                className="inline-flex items-center gap-1 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 font-semibold text-[#92400E]"
              >
                <ShieldAlert size={10} />
                <span>Che token</span>
              </button>
            ) : null}
            {pasteIntake.analysis.shouldSuggestChecklist ? (
              <button
                type="button"
                onClick={() => {
                  setDraft(formatChecklistMarkdown(pasteIntake.analysis.checklistLines))
                  setPasteIntake(null)
                }}
                className="inline-flex items-center gap-1 rounded-full border border-[#E5DFD3] bg-white px-2 py-0.5 font-medium text-[#111111] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              >
                <ListChecks size={10} />
                <span>- [ ] ({pasteIntake.analysis.checklistLines.length})</span>
              </button>
            ) : null}
            {pasteIntake.analysis.isStacktrace ? (
              <button
                type="button"
                onClick={() => {
                  const formatted = formatStacktraceDebugTemplate(
                    pasteIntake.pastedText,
                    pasteIntake.analysis.stacktraceKind,
                  )
                  setDraft(`Root Cause: ${pasteIntake.pastedText.split(/\r?\n/)[0]?.trim().slice(0, 60) || 'Stacktrace'}\n${formatted}`)
                  setPasteIntake(null)
                }}
                className="inline-flex items-center gap-1 rounded-full border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-0.5 font-medium text-[#1D4ED8]"
              >
                <Code2 size={10} />
                <span>Mẫu Debug</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setPasteIntake(null)}
              aria-label="Đóng Smart Intake"
              className="ml-auto text-[#71717A] hover:text-[#111111]"
            >
              <X size={11} />
            </button>
          </div>
        ) : null}

        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
          {smartPreview?.category === 'urgent' ? <StatusBadge tone="danger" surface="white">Gấp</StatusBadge> : null}
          {smartPreview?.linkedIssueKey ? (
            <StatusBadge tier="neutral" tone="neutral" dot={false}>
              #{smartPreview.linkedIssueKey}
            </StatusBadge>
          ) : null}
          {smartPreview?.tags.map((t) => (
            <span key={t} className="rounded-full bg-[#EFE9DC] px-2 py-0.5 font-mono text-[10px] text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
              #{t}
            </span>
          ))}
          {secretWarnings.length > 0 ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2 py-0.5 text-[10.5px] text-[#92400E]">
              <ShieldAlert size={11} strokeWidth={1.75} />
              <span>Phát hiện {secretWarnings[0]!.label}</span>
              <button
                type="button"
                onClick={() => setMaskSecrets((v) => !v)}
                className="font-semibold underline"
              >
                {maskSecrets ? 'Đã bật che' : 'Che token'}
              </button>
            </span>
          ) : null}
          {statusMsg ? (
            <span
              className={`ml-auto inline-flex items-center gap-1 font-medium ${
                statusMsg.tone === 'ok' ? 'text-[#16A34A]' : 'text-[#DC2626]'
              }`}
            >
              {statusMsg.tone === 'ok' ? <Check size={12} /> : <AlertTriangle size={12} />}
              <span>{statusMsg.text}</span>
            </span>
          ) : null}
        </div>
      </div>

      <ul className="scroll-stable min-h-0 flex-1 divide-y divide-[#F0EBE0] overflow-y-auto px-4 py-1 dark:divide-zinc-800">
        {todayList.length === 0 ? (
          <li className="py-6 text-center text-[12px] text-[#71717A] dark:text-zinc-400">
            Chưa có việc mở hôm nay. Ghi nhanh rồi nhấn Esc để quay lại IDE.
          </li>
        ) : (
          todayList.map((note) => {
            const seconds = liveNoteSeconds(note, now)
            return (
              <li key={note.id} className="flex items-center gap-2 py-2">
                <button
                  type="button"
                  onClick={() => void editNote(note.id, { status: 'done' }).then(() => desktop.notifyNotesChanged())}
                  title="Hoàn thành"
                  className="text-[#71717A] hover:text-[#111111]"
                >
                  {note.status === 'done' ? <CircleCheck size={15} className="text-[#22C55E]" /> : <CircleDashed size={15} />}
                </button>
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{note.title}</span>
                {note.linkedIssueKey ? (
                  <span className="shrink-0 rounded border border-[#E5DFD3] bg-white px-1.5 py-0.5 font-mono text-[10px] dark:border-zinc-700 dark:bg-zinc-900">
                    #{note.linkedIssueKey}
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => void editNote(note.id, { pinned: !note.pinned }).then(() => desktop.notifyNotesChanged())}
                  className={`inline-flex h-6 w-6 items-center justify-center rounded ${note.pinned ? 'text-[#1D8BF1]' : 'text-[#9CA3AF]'}`}
                  title={note.pinned ? 'Bỏ ghim' : 'Ghim'}
                >
                  <Pin size={12} />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void toggleNoteTimer(note.id, note.running ? 'pause' : 'start').then(() => desktop.notifyNotesChanged())
                  }
                  className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] tabular-nums text-[#52525B] hover:bg-[#EFE9DC]"
                >
                  {note.running ? <Pause size={11} /> : <Play size={11} />}
                  {seconds > 0 || note.running ? <span>{formatNoteClock(seconds)}</span> : null}
                </button>
              </li>
            )
          })
        )}
      </ul>

      <footer className="flex shrink-0 items-center justify-between border-t border-[#EFE9DC] bg-[#FAF6EC] px-4 py-1.5 text-[11px] text-[#71717A] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
        <span>Enter: Lưu · Shift+Enter: Xuống dòng</span>
        <span>Esc: Ẩn &amp; trả focus IDE</span>
      </footer>
    </div>
  )
}

export function QuickCaptureWindowShell() {
  return (
    <NotesProvider>
      <QuickCaptureInner />
    </NotesProvider>
  )
}
