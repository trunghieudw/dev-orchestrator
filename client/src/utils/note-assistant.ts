import { detectSecrets, formatHoursMinutes, localDay, redactText } from '../notes'
import type { DevNote } from '../types'

export const MAX_ASSISTANT_CARDS = 3

export type NoteAssistantActionKind =
  | 'breadcrumb_recovery'
  | 'push_checklist_qa'
  | 'push_note_taskpack'
  | 'queue_daily_logwork'

export type NoteAssistantCard = {
  id: string
  priority: 1 | 2 | 3
  kind: NoteAssistantActionKind
  badge: string
  title: string
  subtitle: string
  ctaLabel: string
  secondaryCtaLabel?: string
  noteId?: string
  noteIds?: string[]
  issueKey: string | null
  payloadText?: string
  secretsRedacted?: boolean
}

export type NoteAssistantContext = {
  activeIssueKey: string | null
  currentGitBranches: readonly string[]
  notes: readonly DevNote[]
  missingLogworkSeconds: number
  today: string
  dismissedIds?: ReadonlySet<string>
}

const COMPLETED_MD_CHECKLIST_RE = /^\s*[-*]\s*\[[xX]\]\s+(.+)$/gm

function normalizeKey(value: string | null | undefined): string | null {
  const clean = (value ?? '').trim().toUpperCase()
  return clean || null
}

function normalizeBranch(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

function extractCompletedChecklistTexts(note: Pick<DevNote, 'checklist' | 'body'>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of note.checklist ?? []) {
    if (!item.done) continue
    const text = item.text.trim()
    if (text && !seen.has(text)) {
      seen.add(text)
      out.push(text)
    }
  }
  for (const match of (note.body ?? '').matchAll(COMPLETED_MD_CHECKLIST_RE)) {
    const text = (match[1] ?? '').trim()
    if (text && !seen.has(text)) {
      seen.add(text)
      out.push(text)
    }
  }
  return out
}

/**
 * Formats note content + checklist for QA handoff and enforces Secret Guard redaction.
 */
export function buildRedactedQaPayload(note: Pick<DevNote, 'title' | 'body' | 'checklist'>): {
  text: string
  secretsRedacted: boolean
} {
  const lines: string[] = [note.title.trim()]
  const doneItems = (note.checklist ?? []).filter((c) => c.done && c.text.trim())
  const openItems = (note.checklist ?? []).filter((c) => !c.done && c.text.trim())
  if (doneItems.length > 0) {
    lines.push('', 'Checklist đã hoàn thành:')
    for (const item of doneItems) {
      lines.push(`- [x] ${item.text.trim()}`)
    }
  }
  if (openItems.length > 0) {
    lines.push('', 'Lưu ý còn mở:')
    for (const item of openItems) {
      lines.push(`- [ ] ${item.text.trim()}`)
    }
  }
  const cleanBody = (note.body ?? '').trim()
  if (cleanBody) {
    lines.push('', cleanBody)
  }
  const raw = lines.join('\n').trim()
  const hadSecrets = detectSecrets(raw).length > 0
  const redacted = redactText(raw)
  return {
    text: redacted,
    secretsRedacted: hadSecrets || redacted !== raw,
  }
}

function isOpenNote(note: DevNote): boolean {
  return !note.archived && note.status !== 'done' && note.status !== 'skipped'
}

function branchMatches(noteBranch: string | null | undefined, liveBranches: readonly string[]): boolean {
  const target = normalizeBranch(noteBranch)
  if (!target) return false
  return liveBranches.some((branch) => {
    const clean = normalizeBranch(branch)
    return Boolean(clean && (clean === target || clean.includes(target) || target.includes(clean)))
  })
}

function pickBreadcrumbCandidate(
  notes: readonly DevNote[],
  activeIssueKey: string | null,
  liveBranches: readonly string[],
): DevNote | null {
  const openBreadcrumbs = notes.filter((note) => isOpenNote(note) && note.kind === 'breadcrumb')
  if (openBreadcrumbs.length === 0) return null

  const scored = openBreadcrumbs
    .map((note) => {
      let score = 0
      const keyMatch = Boolean(activeIssueKey && note.linkedIssueKey === activeIssueKey)
      const gitMatch = branchMatches(note.gitContext?.branch, liveBranches)
      if (keyMatch) score += 100
      if (gitMatch) score += 80
      if (note.pinned) score += 30
      if (note.status === 'in_progress') score += 10
      return { note, score, keyMatch, gitMatch }
    })
    .filter((entry) => entry.keyMatch || entry.gitMatch || entry.note.pinned)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return b.note.updatedAt.localeCompare(a.note.updatedAt)
    })

  return scored[0]?.note ?? null
}

function pickTaskDeliveryCandidate(
  notes: readonly DevNote[],
  activeIssueKey: string | null,
): { mode: 'qa' | 'pack'; note: DevNote; completedCount: number } | null {
  const active = notes.filter((note) => !note.archived && note.status !== 'skipped')
  const scoped = activeIssueKey
    ? active.filter((note) => note.linkedIssueKey === activeIssueKey)
    : active.filter((note) => note.scope === 'task' && Boolean(note.linkedIssueKey))

  if (scoped.length === 0) return null

  const sorted = [...scoped].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  // Prefer notes with completed checklist items [x] ready for QA Handoff
  for (const note of sorted) {
    const completed = extractCompletedChecklistTexts(note)
    if (completed.length > 0) {
      return { mode: 'qa', note, completedCount: completed.length }
    }
  }

  // Fallback: recent task note with body content ready to append to Task Pack
  const bodyCandidate = sorted.find(
    (note) => note.kind !== 'breadcrumb' && (note.body.trim().length >= 16 || note.checklist.length > 0),
  )
  if (bodyCandidate) {
    return { mode: 'pack', note: bodyCandidate, completedCount: 0 }
  }

  return null
}

function pickLogworkCandidates(notes: readonly DevNote[], today: string): DevNote[] {
  return notes
    .filter((note) => {
      if (note.archived || note.loggedToWorklog || note.queuedForWorklog) return false
      if (note.status === 'skipped') return false
      const doneToday = note.status === 'done' && (localDay(note.completedAt) === today || note.targetDate === today)
      const trackedToday =
        (note.trackedSeconds > 0 || note.displaySeconds > 0) &&
        (note.targetDate === today || localDay(note.updatedAt) === today)
      const hasCompletedChecklistToday =
        extractCompletedChecklistTexts(note).length > 0 &&
        (note.targetDate === today || localDay(note.updatedAt) === today)
      return doneToday || trackedToday || hasCompletedChecklistToday
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/**
 * Pure, 100% local context-aware execution assistant (DO-042 / DO-045 Zero-Chat).
 * Never performs network calls; returns at most 3 prioritized 1-click action cards.
 */
export function buildAssistantSuggestions(ctx: NoteAssistantContext): NoteAssistantCard[] {
  const activeKey = normalizeKey(ctx.activeIssueKey)
  const liveBranches = ctx.currentGitBranches.filter((b) => Boolean(b && b.trim()))
  const dismissed = ctx.dismissedIds ?? new Set<string>()
  const cards: NoteAssistantCard[] = []

  // Priority 1: Breadcrumb Recovery
  const breadcrumb = pickBreadcrumbCandidate(ctx.notes, activeKey, liveBranches)
  if (breadcrumb) {
    const id = `breadcrumb:${breadcrumb.id}`
    if (!dismissed.has(id)) {
      const branchLabel = breadcrumb.gitContext?.branch ? ` · nhánh ${breadcrumb.gitContext.branch}` : ''
      const taskLabel = breadcrumb.linkedIssueKey ? `#${breadcrumb.linkedIssueKey}` : 'Ngữ cảnh đang dở'
      cards.push({
        id,
        priority: 1,
        kind: 'breadcrumb_recovery',
        badge: 'Tiếp nối WIP',
        title: breadcrumb.title,
        subtitle: `${taskLabel}${branchLabel} — mở lại mạch làm việc hoặc đánh dấu đã tiếp nối.`,
        ctaLabel: 'Mở lại ngữ cảnh',
        secondaryCtaLabel: 'Đã tiếp nối',
        noteId: breadcrumb.id,
        issueKey: breadcrumb.linkedIssueKey,
      })
    }
  }

  // Priority 2: Push Checklist / Note to QA Handoff or Task Pack
  const delivery = pickTaskDeliveryCandidate(ctx.notes, activeKey)
  if (delivery) {
    const targetKey = delivery.note.linkedIssueKey ?? activeKey
    if (delivery.mode === 'qa' && targetKey) {
      const id = `qa:${delivery.note.id}`
      if (!dismissed.has(id)) {
        const qa = buildRedactedQaPayload(delivery.note)
        cards.push({
          id,
          priority: 2,
          kind: 'push_checklist_qa',
          badge: `QA · ${targetKey}`,
          title: `Đẩy ${delivery.completedCount} mục [x] sang Phiếu QA`,
          subtitle: `Từ ghi chú "${delivery.note.title}"${qa.secretsRedacted ? ' (Secret Guard sẽ che token)' : ''}.`,
          ctaLabel: 'Đổ sang Phiếu QA',
          secondaryCtaLabel: 'Gắn Task Pack',
          noteId: delivery.note.id,
          issueKey: targetKey,
          payloadText: qa.text,
          secretsRedacted: qa.secretsRedacted,
        })
      }
    } else if (targetKey) {
      const id = `pack:${delivery.note.id}`
      if (!dismissed.has(id)) {
        cards.push({
          id,
          priority: 2,
          kind: 'push_note_taskpack',
          badge: `Task Pack · ${targetKey}`,
          title: `Gắn ghi chú vào .ai/tasks/${targetKey}`,
          subtitle: `Nối "${delivery.note.title}" vào spec.md (qua Secret Guard).`,
          ctaLabel: 'Gắn vào Task Pack',
          secondaryCtaLabel: 'Mở ghi chú',
          noteId: delivery.note.id,
          issueKey: targetKey,
        })
      }
    }
  }

  // Priority 3: End-of-day Logwork 9h Queue Aggregation
  const missingSec = Math.max(0, Math.round(ctx.missingLogworkSeconds || 0))
  if (missingSec > 0) {
    const readyForLogwork = pickLogworkCandidates(ctx.notes, ctx.today)
    if (readyForLogwork.length > 0) {
      const primary = readyForLogwork[0]!
      const id = `logwork:${ctx.today}:${readyForLogwork.map((n) => n.id).slice(0, 3).join(',')}`
      if (!dismissed.has(id)) {
        const extra = readyForLogwork.length > 1 ? ` (+${readyForLogwork.length - 1} ghi chú)` : ''
        cards.push({
          id,
          priority: 3,
          kind: 'queue_daily_logwork',
          badge: `Thiếu ${formatHoursMinutes(missingSec)}`,
          title: `Gom ${readyForLogwork.length} ghi chú vào Logwork 9h`,
          subtitle: `"${primary.title}"${extra} sẵn sàng đưa vào hàng đợi Mục B.`,
          ctaLabel: 'Đưa vào Mục B 9h',
          noteId: primary.id,
          noteIds: readyForLogwork.map((n) => n.id),
          issueKey: primary.linkedIssueKey ?? activeKey,
        })
      }
    }
  }

  return cards
    .sort((a, b) => a.priority - b.priority)
    .slice(0, MAX_ASSISTANT_CARDS)
}
