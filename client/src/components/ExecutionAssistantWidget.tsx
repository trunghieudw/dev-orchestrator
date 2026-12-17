import { useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  Clock,
  Eye,
  EyeOff,
  FilePlus2,
  GitBranch,
  GripVertical,
  Loader2,
  Plus,
  Send,
  X,
} from 'lucide-react'
import { appendNoteToTaskPack, errorText } from '../api/client'
import { useNotesContext } from '../contexts/NotesContext'
import type { HealthRepo } from '../types'
import { buildAssistantSuggestions, type NoteAssistantCard } from '../utils/note-assistant'
import { DevNotesIcon } from './DevNotesIcon'
import { StatusBadge } from './StatusBadge'

type Props = {
  activeIssueKey: string | null
  healthRepos: HealthRepo[]
  missingLogworkSeconds: number
  today: string
  hasAlert: boolean
  visible: boolean
  dragging: boolean
  canMoveUp?: boolean
  canMoveDown?: boolean
  onToggleVisible: (next: boolean) => void
  onDragStart: () => void
  onDragEnd: () => void
  onMoveSlot?: (direction: 'up' | 'down') => void
  onOpenNotes: () => void
  onOpenNoteInNotebook: (noteId: string) => void
  onOpenTask: (key: string) => void
  onOpenDaily: () => void
  onInjectToWorklog: (payload: { issueKey: string; text: string; target: 'worklog' | 'qa' }) => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

function cardIcon(kind: NoteAssistantCard['kind']) {
  if (kind === 'breadcrumb_recovery') return GitBranch
  if (kind === 'push_checklist_qa') return Send
  if (kind === 'push_note_taskpack') return FilePlus2
  return Clock
}

export function ExecutionAssistantWidget({
  activeIssueKey,
  healthRepos,
  missingLogworkSeconds,
  today,
  hasAlert,
  visible,
  dragging,
  canMoveUp = false,
  canMoveDown = false,
  onToggleVisible,
  onDragStart,
  onDragEnd,
  onMoveSlot,
  onOpenNotes,
  onOpenNoteInNotebook,
  onOpenTask,
  onOpenDaily,
  onInjectToWorklog,
  onNotify,
}: Props) {
  const { notes, editNote, queueWorklog } = useNotesContext()
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set())
  const [busyCardId, setBusyCardId] = useState<string | null>(null)

  const currentGitBranches = useMemo(
    () => healthRepos.filter((r) => r.exists && Boolean(r.branch)).map((r) => r.branch as string),
    [healthRepos],
  )

  const cards = useMemo(
    () =>
      buildAssistantSuggestions({
        activeIssueKey,
        currentGitBranches,
        notes,
        missingLogworkSeconds,
        today,
        dismissedIds,
      }),
    [activeIssueKey, currentGitBranches, dismissedIds, missingLogworkSeconds, notes, today],
  )

  function dismissCard(id: string) {
    setDismissedIds((prev) => new Set(prev).add(id))
  }

  async function runPrimaryAction(card: NoteAssistantCard) {
    if (busyCardId) return
    setBusyCardId(card.id)
    try {
      if (card.kind === 'breadcrumb_recovery') {
        if (card.issueKey) {
          onOpenTask(card.issueKey)
        } else if (card.noteId) {
          onOpenNoteInNotebook(card.noteId)
        }
        onNotify('Đã mở lại ngữ cảnh đang tạm dừng', 'ok')
        return
      }

      if (card.kind === 'push_checklist_qa') {
        if (!card.issueKey || !card.payloadText) {
          onNotify('Thiếu mã task để đổ sang Phiếu QA', 'err')
          return
        }
        onInjectToWorklog({
          issueKey: card.issueKey,
          target: 'qa',
          text: card.payloadText,
        })
        onNotify(
          `Đã đổ checklist sang Phiếu QA (${card.issueKey})${card.secretsRedacted ? ' · Secret Guard đã che token' : ''}`,
          'ok',
        )
        return
      }

      if (card.kind === 'push_note_taskpack') {
        const targetNote = card.noteId ? notes.find((n) => n.id === card.noteId) : null
        if (!card.issueKey || !targetNote) {
          onNotify('Không tìm thấy ghi chú hoặc mã task đích', 'err')
          return
        }
        const res = await appendNoteToTaskPack({
          folderKey: card.issueKey,
          targetFile: 'spec.md',
          title: targetNote.title,
          body: targetNote.body,
        })
        dismissCard(card.id)
        onNotify(
          `Đã gắn ghi chú vào .ai/tasks/${res.folderKey}/${res.targetFile}${res.secretsRedacted ? ' (Secret Guard đã che secret)' : ''}`,
          'ok',
        )
        return
      }

      if (card.kind === 'queue_daily_logwork') {
        const targetIds = card.noteIds && card.noteIds.length > 0 ? card.noteIds : card.noteId ? [card.noteId] : []
        let queuedCount = 0
        for (const id of targetIds.slice(0, 3)) {
          const matched = notes.find((n) => n.id === id)
          const issueOverride = matched?.linkedIssueKey ?? card.issueKey ?? undefined
          try {
            await queueWorklog(id, issueOverride)
            queuedCount += 1
          } catch {
            // Skip note without fallback key and continue remaining notes
          }
        }
        if (queuedCount > 0) {
          onNotify(`Đã đưa ${queuedCount} ghi chú vào hàng đợi Mục B Logwork 9h`, 'ok')
          onOpenDaily()
        } else {
          onNotify('Cần gắn mã task (#KEY-123) hoặc Task dự phòng trong Daily Logwork trước khi nạp 9h', 'err')
          onOpenDaily()
        }
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setBusyCardId(null)
    }
  }

  async function runSecondaryAction(card: NoteAssistantCard) {
    if (busyCardId) return
    setBusyCardId(card.id)
    try {
      if (card.kind === 'breadcrumb_recovery' && card.noteId) {
        await editNote(card.noteId, { pinned: false, status: 'done' })
        onNotify('Đã đánh dấu Breadcrumb đã tiếp nối', 'ok')
        return
      }
      if (card.kind === 'push_checklist_qa' && card.noteId && card.issueKey) {
        const targetNote = notes.find((n) => n.id === card.noteId)
        if (!targetNote) return
        const res = await appendNoteToTaskPack({
          folderKey: card.issueKey,
          targetFile: 'spec.md',
          title: targetNote.title,
          body: card.payloadText ?? targetNote.body,
        })
        onNotify(
          `Đã gắn vào .ai/tasks/${res.folderKey}/${res.targetFile}${res.secretsRedacted ? ' (đã che secret)' : ''}`,
          'ok',
        )
        return
      }
      if (card.kind === 'push_note_taskpack' && card.noteId) {
        onOpenNoteInNotebook(card.noteId)
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setBusyCardId(null)
    }
  }

  if (!visible) {
    return (
      <section className="flex items-center justify-between gap-3 rounded-[14px] bg-[#f5f5f5] px-4 py-2.5 dark:bg-zinc-900">
        <div className="flex items-center gap-2 text-[13px] text-[#52525b] dark:text-zinc-400">
          <DevNotesIcon size={15} strokeWidth={1.5} hasAlert={hasAlert} />
          <span>Execution Assistant đang ẩn</span>
          {cards.length > 0 ? (
            <span className="rounded-full bg-[#eaeaea] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525b] dark:bg-zinc-800 dark:text-zinc-300">
              {cards.length} gợi ý
            </span>
          ) : null}
        </div>
        <button type="button" className="btn btn-xs btn-soft" onClick={() => onToggleVisible(true)}>
          <Eye size={12} strokeWidth={1.5} />
          <span>Hiện lại</span>
        </button>
      </section>
    )
  }

  return (
    <section
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={`panel-enter rounded-[14px] border bg-[#f5f5f5] p-5 transition-colors dark:bg-zinc-900 ${
        dragging
          ? 'border-[#1D8BF1] opacity-90'
          : 'border-transparent'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          title="Kéo thả widget để đổi vị trí trên Dashboard"
          className="inline-flex cursor-grab items-center text-[#9CA3AF] hover:text-[#52525B] active:cursor-grabbing dark:text-zinc-500 dark:hover:text-zinc-300"
        >
          <GripVertical size={15} strokeWidth={1.5} />
        </span>
        <DevNotesIcon
          size={18}
          strokeWidth={1.5}
          active={cards.length > 0}
          dragging={dragging}
          hasAlert={hasAlert}
          className="text-[#111111] dark:text-zinc-100"
        />
        <h2 className="text-[14px] font-medium text-[#111111] dark:text-zinc-100">Execution Assistant</h2>
        <span className="rounded-full bg-[#eaeaea] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525b] dark:bg-zinc-800 dark:text-zinc-300">
          {cards.length}/3 hành động
        </span>
        {hasAlert ? (
          <StatusBadge tone="warning" className="ml-0.5">
            Có nhắc việc đến hạn
          </StatusBadge>
        ) : null}

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {onMoveSlot ? (
            <>
              <button
                type="button"
                disabled={!canMoveUp}
                onClick={() => onMoveSlot('up')}
                title="Đẩy widget lên trên"
                aria-label="Đẩy Execution Assistant lên trên"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#71717a] hover:bg-[#e5e5e5] hover:text-[#111] disabled:opacity-35 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <ArrowUp size={13} strokeWidth={1.5} />
              </button>
              <button
                type="button"
                disabled={!canMoveDown}
                onClick={() => onMoveSlot('down')}
                title="Đẩy widget xuống dưới"
                aria-label="Đẩy Execution Assistant xuống dưới"
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#71717a] hover:bg-[#e5e5e5] hover:text-[#111] disabled:opacity-35 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                <ArrowDown size={13} strokeWidth={1.5} />
              </button>
            </>
          ) : null}
          <button type="button" onClick={onOpenNotes} className="btn btn-xs btn-primary">
            <Plus size={12} strokeWidth={1.75} />
            <span>Quick Capture</span>
          </button>
          <button
            type="button"
            onClick={() => onToggleVisible(false)}
            title="Ẩn Execution Assistant"
            aria-label="Ẩn Execution Assistant"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#71717a] hover:bg-[#e5e5e5] hover:text-[#111] dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <EyeOff size={14} strokeWidth={1.5} />
          </button>
        </div>
      </div>

      {cards.length === 0 ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#EBEBEB] bg-white px-3.5 py-3 text-[12.5px] text-[#71717A] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
          <span>Ngữ cảnh đang gọn — chưa có Breadcrumb WIP, checklist chờ bàn giao hay ghi chú tồn cần nạp 9h.</span>
          <button type="button" onClick={onOpenNotes} className="btn btn-xs btn-soft shrink-0">
            Mở Quick Note
            <ArrowUpRight size={12} strokeWidth={1.5} />
          </button>
        </div>
      ) : (
        <div className="mt-3 grid gap-2.5 md:grid-cols-3">
          {cards.map((card) => {
            const Icon = cardIcon(card.kind)
            const busy = busyCardId === card.id
            return (
              <article
                key={card.id}
                className="flex flex-col justify-between gap-3 rounded-[12px] border border-[#EBEBEB] bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#52525B] dark:text-zinc-400">
                      <Icon size={13} strokeWidth={1.5} className="text-[#1D8BF1]" />
                      <span className="truncate">{card.badge}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => dismissCard(card.id)}
                      title="Bỏ qua gợi ý này trong phiên"
                      aria-label="Bỏ qua gợi ý"
                      className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[#9CA3AF] hover:bg-[#F5F5F5] hover:text-[#111111] dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                    >
                      <X size={11} strokeWidth={1.5} />
                    </button>
                  </div>
                  <p className="line-clamp-2 text-[13px] font-medium leading-snug text-[#111111] dark:text-zinc-100">
                    {card.title}
                  </p>
                  <p className="line-clamp-2 text-[11.5px] leading-4 text-[#71717A] dark:text-zinc-400">
                    {card.subtitle}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runPrimaryAction(card)}
                    className="btn btn-xs btn-primary"
                  >
                    {busy ? <Loader2 size={11} className="animate-spin" /> : null}
                    <span>{card.ctaLabel}</span>
                  </button>
                  {card.secondaryCtaLabel ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runSecondaryAction(card)}
                      className="btn btn-xs btn-soft"
                    >
                      {card.kind === 'breadcrumb_recovery' ? <Check size={11} strokeWidth={1.5} /> : null}
                      <span>{card.secondaryCtaLabel}</span>
                    </button>
                  ) : null}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
