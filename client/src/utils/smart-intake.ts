import { detectSecrets, normalizeNoteSearchText, redactText } from '../notes'
import type { DevNote, SecretWarning } from '../types'

export type StacktraceKind = 'java' | 'dotnet' | 'node' | 'sql' | 'generic'

export type SmartIntakeAnalysis = {
  secrets: SecretWarning[]
  hasSecrets: boolean
  maskedText: string
  isStacktrace: boolean
  stacktraceKind: StacktraceKind | null
  checklistLines: string[]
  shouldSuggestChecklist: boolean
}

const JAVA_STACK_RE =
  /(?:Exception in thread\s+"[^"]+"|Caused by:\s+[\w.$]+(?:Exception|Error)|\b(?:java|javax|org|com|io|jakarta)\.[\w.$]+(?:Exception|Error):|^\s*at\s+[\w.$<>]+\([\w.$]+\.java:\d+\))/m
const DOTNET_STACK_RE =
  /(?:\bSystem\.[A-Za-z0-9_.]+Exception\b|Unhandled exception\.|^\s*at\s+[\w.<>,`\s]+\([^)]*\)\s+in\s+.+:line\s+\d+)/m
const NODE_STACK_RE =
  /(?:\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AssertionError):|^\s*at\s+(?:async\s+)?[\w.<>$[\]\s]+\(?[^\n()]+:\d+:\d+\)?)/m
const SQL_ERROR_RE =
  /(?:\b(?:SQLException|SqlException|PSQLException|MySQLSyntaxErrorException)\b|\bORA-\d{4,5}\b|Msg\s+\d+,\s*Level\s+\d+|ERROR:\s+(?:syntax error|relation|duplicate key|deadlock)|Deadlock found when trying to get lock)/i

const LEADING_BULLET_RE = /^\s*(?:[-*•▪◦‣–—]+|\d+[.)]|\[[ xX]\])\s+/
const CHAT_HEADER_RE = /^(?:[A-ZÀ-Ỹa-zà-ỹ0-9._ -]{2,32}\s+\d{1,2}:\d{2}(?:\s*(?:AM|PM))?|\[\d{1,2}:\d{2}(?::\d{2})?\])$/i

export function detectStacktraceKind(text: string): StacktraceKind | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (SQL_ERROR_RE.test(trimmed)) return 'sql'
  if (DOTNET_STACK_RE.test(trimmed)) return 'dotnet'
  if (NODE_STACK_RE.test(trimmed)) return 'node'
  if (JAVA_STACK_RE.test(trimmed)) return 'java'
  const atLines = trimmed.split(/\r?\n/).filter((line) => /^\s*at\s+\S+/.test(line))
  if (atLines.length >= 2) return 'generic'
  if (/Traceback \(most recent call last\):/i.test(trimmed)) return 'generic'
  return null
}

export function extractChecklistLinesFromPaste(text: string): string[] {
  const rawLines = text.replace(/\r\n/g, '\n').split('\n')
  const items: string[] = []
  const seen = new Set<string>()
  for (const raw of rawLines) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (CHAT_HEADER_RE.test(trimmed)) continue
    if (/^```/.test(trimmed)) continue
    const cleaned = trimmed.replace(LEADING_BULLET_RE, '').trim()
    if (cleaned.length < 3 || cleaned.length > 320) continue
    // Ignore pure JSON/code punctuation lines
    if (/^[{}[\](),;]+$/.test(cleaned)) continue
    const key = cleaned.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      items.push(cleaned)
    }
    if (items.length >= 20) break
  }
  return items
}

/**
 * Local Smart Intake analyzer for onPaste events (DO-043).
 * Detects BA/PM multi-line checklist candidates, stacktraces, and sensitive secrets.
 */
export function analyzePastedText(text: string): SmartIntakeAnalysis {
  const raw = text ?? ''
  const secrets = raw.trim() ? detectSecrets(raw) : []
  const maskedText = secrets.length > 0 ? redactText(raw) : raw
  const stacktraceKind = detectStacktraceKind(raw)
  const isStacktrace = stacktraceKind !== null

  const checklistLines = isStacktrace ? [] : extractChecklistLinesFromPaste(raw)
  const rawNonEmptyCount = raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0).length

  const looksLikeCodeBlock =
    /^\s*(?:import|export|function|const|let|var|class|public|private|SELECT|INSERT|UPDATE|DELETE|\{)\b/m.test(raw) &&
    /[{};]/.test(raw)

  const shouldSuggestChecklist = !isStacktrace && !looksLikeCodeBlock && rawNonEmptyCount >= 2 && checklistLines.length >= 2

  return {
    secrets,
    hasSecrets: secrets.length > 0,
    maskedText,
    isStacktrace,
    stacktraceKind,
    checklistLines,
    shouldSuggestChecklist,
  }
}

export function formatChecklistMarkdown(lines: readonly string[]): string {
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `- [ ] ${line}`)
    .join('\n')
}

export function formatStacktraceDebugTemplate(stacktrace: string, kind: StacktraceKind | null = null): string {
  const fenceLang = kind === 'sql' ? 'sql' : kind === 'java' ? 'java' : kind === 'dotnet' ? 'csharp' : 'log'
  const cleanTrace = stacktrace.trim()
  return [
    '### Triệu chứng / Log lỗi',
    `\`\`\`${fenceLang}`,
    cleanTrace,
    '```',
    '',
    '### Bước tái hiện (Repro)',
    '1. ',
    '',
    '### Nguyên nhân gốc (Root Cause)',
    '- ',
    '',
    '### Hướng xử lý & File liên quan',
    '- ',
  ].join('\n')
}

// --- Slash Action Commands (DO-043) ---

const ISSUE_TOKEN_RE = /^#?([A-Z][A-Z0-9]+-\d+)$/i

export type ParsedSlashAction =
  | { type: 'log'; issueKey: string | null; text: string }
  | { type: 'qa'; issueKey: string | null; text: string }
  | { type: 'pack'; targetFile: 'spec.md' | 'kickoff-prompt.md'; issueKey: string | null; text: string }
  | { type: 'find'; query: string }
  | { type: 'standup' }
  | { type: 'clear' }
  | { type: 'focus'; minutes: number; title: string }
  | { type: 'code'; text: string }
  | { type: 'todo'; text: string }
  | { type: 'callout'; text: string }
  | { type: 'template'; templateId: 'debug' | 'meeting' | 'handoff' }
  | { type: 'unknown'; command: string }

export const SLASH_ACTION_COMMANDS: ReadonlyArray<{
  command: string
  usage: string
  description: string
}> = [
  { command: '/log', usage: '/log [KEY-123] [mô tả]', description: 'Đưa ghi chú thẳng vào hàng đợi Logwork 9h' },
  { command: '/qa', usage: '/qa [KEY-123]', description: 'Đổ ghi chú/checklist sang Phiếu bàn giao QA (Secret Guard)' },
  { command: '/pack', usage: '/pack [spec|kickoff] [KEY-123]', description: 'Nối ghi chú vào .ai/tasks/<KEY>/ (Secret Guard)' },
  { command: '/find', usage: '/find <từ khóa>', description: 'Tra cứu nhanh snippet / Root Cause từ Sổ tay' },
  { command: '/focus', usage: '/focus 25m [việc]', description: 'Bật Focus HUD & bấm giờ' },
  { command: '/standup', usage: '/standup', description: 'Copy tóm tắt standup hôm nay' },
  { command: '/clear', usage: '/clear', description: 'Chuyển các ghi chú Done vào Lưu trữ' },
]

function extractLeadingIssueKey(rest: string): { issueKey: string | null; remainder: string } {
  const trimmed = rest.trim()
  if (!trimmed) return { issueKey: null, remainder: '' }
  const firstSpace = trimmed.search(/\s/)
  const firstToken = firstSpace < 0 ? trimmed : trimmed.slice(0, firstSpace)
  const match = ISSUE_TOKEN_RE.exec(firstToken)
  if (!match?.[1]) return { issueKey: null, remainder: trimmed }
  const remainder = firstSpace < 0 ? '' : trimmed.slice(firstSpace).trim()
  return { issueKey: match[1].toUpperCase(), remainder }
}

export function parseSlashAction(raw: string): ParsedSlashAction | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/')) return null

  const match = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/i.exec(trimmed)
  if (!match?.[1]) return { type: 'unknown', command: trimmed }
  const name = match[1].toLowerCase()
  const rest = (match[2] ?? '').trim()

  if (name === 'log') {
    const { issueKey, remainder } = extractLeadingIssueKey(rest)
    return { type: 'log', issueKey, text: remainder }
  }
  if (name === 'qa') {
    const { issueKey, remainder } = extractLeadingIssueKey(rest)
    return { type: 'qa', issueKey, text: remainder }
  }
  if (name === 'pack') {
    let targetFile: 'spec.md' | 'kickoff-prompt.md' = 'spec.md'
    let cursor = rest
    if (/^kickoff(?:-prompt\.md)?(?:\s+|$)/i.test(cursor)) {
      targetFile = 'kickoff-prompt.md'
      cursor = cursor.replace(/^kickoff(?:-prompt\.md)?\s*/i, '').trim()
    } else if (/^spec(?:\.md)?(?:\s+|$)/i.test(cursor)) {
      targetFile = 'spec.md'
      cursor = cursor.replace(/^spec(?:\.md)?\s*/i, '').trim()
    }
    const { issueKey, remainder } = extractLeadingIssueKey(cursor)
    return { type: 'pack', targetFile, issueKey, text: remainder }
  }
  if (name === 'find') {
    return { type: 'find', query: rest }
  }
  if (name === 'standup') return { type: 'standup' }
  if (name === 'clear') return { type: 'clear' }
  if (name === 'focus') {
    const focusMatch = /^(?:(\d+)m?)?(?:\s+(.+))?$/i.exec(rest)
    const minutes = Math.max(1, Math.min(180, Number(focusMatch?.[1] || 25)))
    const title = (focusMatch?.[2] ?? '').trim()
    return { type: 'focus', minutes, title }
  }
  if (name === 'code') return { type: 'code', text: rest }
  if (name === 'todo') return { type: 'todo', text: rest }
  if (name === 'callout') return { type: 'callout', text: rest }
  if (name === 'template-debug') return { type: 'template', templateId: 'debug' }
  if (name === 'template-ba') return { type: 'template', templateId: 'meeting' }
  if (name === 'template-handoff') return { type: 'template', templateId: 'handoff' }

  return { type: 'unknown', command: `/${name}` }
}

export type PlaybookSearchHit = {
  note: DevNote
  snippet: string
  insertText: string
}

function firstFencedCodeBlock(markdown: string): string | null {
  const match = /```[^\n]*\n([\s\S]*?)```/.exec(markdown)
  return match?.[1]?.trim() || null
}

/**
 * Local accent-insensitive Playbook FTS lookup for `/find <query>` (DO-043).
 */
export function searchPlaybookNotes(
  notes: readonly DevNote[],
  rawQuery: string,
  limit = 6,
): PlaybookSearchHit[] {
  const qNorm = normalizeNoteSearchText(rawQuery)
  const tokens = qNorm ? qNorm.split(/[^a-z0-9_-]+/).filter(Boolean) : []
  const pool = notes.filter((n) => !n.archived && (n.scope === 'playbook' || n.category === 'tech'))

  const matches = pool.filter((note) => {
    if (!qNorm) return true
    const hay = normalizeNoteSearchText(
      [
        note.title,
        note.body,
        note.linkedIssueKey ?? '',
        ...(note.tags ?? []),
        ...(note.checklist ?? []).map((c) => c.text),
      ].join(' '),
    )
    if (hay.includes(qNorm)) return true
    return tokens.length > 0 && tokens.every((t) => hay.includes(t))
  })

  matches.sort((a, b) => {
    const aPlaybook = a.scope === 'playbook' ? 0 : 1
    const bPlaybook = b.scope === 'playbook' ? 0 : 1
    if (aPlaybook !== bPlaybook) return aPlaybook - bPlaybook
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.updatedAt.localeCompare(a.updatedAt)
  })

  return matches.slice(0, limit).map((note) => {
    const code = firstFencedCodeBlock(note.body)
    const plainBody = note.body.replace(/\s+/g, ' ').trim()
    const snippet = (code || plainBody || note.title).slice(0, 160)
    const insertText = code || (note.body.trim() ? `${note.title}\n${note.body.trim()}` : note.title)
    return { note, snippet, insertText }
  })
}

// --- Backlinks [[KEY-123]] (DO-047) ---

const WIKI_BACKLINK_RE = /\[\[([A-Z][A-Z0-9]+-\d+)\]\]/gi

export function extractWikiBacklinkKeys(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const match of (text ?? '').matchAll(WIKI_BACKLINK_RE)) {
    const key = (match[1] ?? '').toUpperCase()
    if (key && !seen.has(key)) {
      seen.add(key)
      out.push(key)
    }
  }
  return out
}

/**
 * Finds non-archived Daybook or Playbook notes referencing `[[KEY-123]]`
 * that are not already directly linked to `KEY-123` (DO-047).
 */
export function findIssueBacklinks(notes: readonly DevNote[], issueKey: string): DevNote[] {
  const cleanKey = issueKey.trim().toUpperCase()
  if (!cleanKey) return []
  return notes
    .filter((note) => {
      if (note.archived) return false
      if (note.linkedIssueKey === cleanKey) return false
      if (note.scope !== 'daybook' && note.scope !== 'playbook') return false
      const combined = [note.title, note.body, ...(note.checklist ?? []).map((c) => c.text)].join('\n')
      return extractWikiBacklinkKeys(combined).includes(cleanKey)
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

// --- Attachment Markdown Image Parser (DO-047) ---

const ATTACHMENT_IMG_RE = /!\[([^\]]*)\]\((\/api\/notes\/attachments\/[a-zA-Z0-9_-]+-\d+(?:-[a-z0-9]{2,8})?\.(?:png|jpg|webp))\)/g

export type NoteAttachmentPreview = {
  alt: string
  url: string
}

export function extractNoteAttachmentImages(markdown: string): NoteAttachmentPreview[] {
  const seen = new Set<string>()
  const out: NoteAttachmentPreview[] = []
  for (const match of (markdown ?? '').matchAll(ATTACHMENT_IMG_RE)) {
    const url = match[2] ?? ''
    if (!url || seen.has(url)) continue
    seen.add(url)
    out.push({ alt: (match[1] ?? '').trim() || 'screenshot', url })
  }
  return out
}
