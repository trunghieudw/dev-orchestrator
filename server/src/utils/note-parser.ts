import { formatJiraDcTimestamp } from './jira-time'

export type ParsedQuickNote = {
  title: string
  category: 'urgent' | 'todo'
  pinned: boolean
  linkedIssueKey: string | null
  remindAt: string | null
  tags: string[]
}

export type ParsedSmartCapture = {
  title: string
  body: string
  category: 'urgent' | 'tech' | 'todo'
  pinned: boolean
  linkedIssueKey: string | null
  remindAt: string | null
  tags: string[]
}

const ISSUE_TOKEN_RE = /^[A-Z][A-Z0-9]+-\d+$/
const TAG_TOKEN_RE = /(^|\s)#([a-zA-Z][a-zA-Z0-9_-]{0,31})(?=$|\s|[.,;:!?)])/g

function collapseSpace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export function normalizeTag(raw: string): string | null {
  const clean = raw.trim().replace(/^#+/, '').toLowerCase()
  if (!clean || clean.length > 32) return null
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(clean)) return null
  if (ISSUE_TOKEN_RE.test(clean.toUpperCase())) return null
  return clean
}

export function parseQuickNoteInput(raw: string, now = new Date()): ParsedQuickNote {
  let text = raw
  let urgent = false

  if (/!gap\b/i.test(text) || /!urgent\b/i.test(text)) {
    urgent = true
    text = text.replace(/!gap\b/gi, ' ').replace(/!urgent\b/gi, ' ')
  }
  if (/^\s*!/.test(text)) {
    urgent = true
    text = text.replace(/^\s*!\s*/, '')
  }

  let linkedIssueKey: string | null = null
  text = text.replace(/\[\[([A-Z][A-Z0-9]+-\d+)\]\]/g, (_full, key: string) => {
    if (!linkedIssueKey) linkedIssueKey = key
    return ' '
  })
  text = text.replace(/#([A-Z0-9]+-\d+)/, (full, key: string) => {
    if (!linkedIssueKey) linkedIssueKey = key
    return full ? ' ' : ' '
  })

  const tagSet = new Set<string>()
  text = text.replace(TAG_TOKEN_RE, (_full, lead: string, rawTag: string) => {
    if (ISSUE_TOKEN_RE.test(rawTag.toUpperCase())) {
      if (!linkedIssueKey) linkedIssueKey = rawTag.toUpperCase()
      return lead
    }
    const clean = normalizeTag(rawTag)
    if (clean) tagSet.add(clean)
    return lead
  })

  let remindAt: string | null = null
  const clock = /@(\d{1,2}):(\d{2})/.exec(text)
  if (clock) {
    const hour = Number(clock[1])
    const minute = Number(clock[2])
    if (hour <= 23 && minute <= 59) {
      const when = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0)
      remindAt = formatJiraDcTimestamp(when)
      text = `${text.slice(0, clock.index)}${text.slice(clock.index + clock[0].length)}`
    }
  }

  return {
    title: collapseSpace(text),
    category: urgent ? 'urgent' : 'todo',
    pinned: urgent,
    linkedIssueKey,
    remindAt,
    tags: [...tagSet].slice(0, 15),
  }
}

/** Splits multi-line pasted logs/code into line-1 title/tokens and preserved body with category 'tech'. */
export function parseSmartNoteCapture(raw: string, now = new Date()): ParsedSmartCapture {
  const normalized = raw.replace(/\r\n/g, '\n')
  const rawLines = normalized.split('\n')
  let firstNonEmpty = -1
  let lastNonEmpty = -1
  for (let index = 0; index < rawLines.length; index += 1) {
    if (rawLines[index]!.trim()) {
      if (firstNonEmpty < 0) firstNonEmpty = index
      lastNonEmpty = index
    }
  }
  if (firstNonEmpty < 0) {
    return { title: '', body: '', category: 'todo', pinned: false, linkedIssueKey: null, remindAt: null, tags: [] }
  }
  const trimmedLines = rawLines.slice(firstNonEmpty, lastNonEmpty + 1)
  if (trimmedLines.length === 1) {
    const single = parseQuickNoteInput(trimmedLines[0]!, now)
    return { ...single, body: '' }
  }

  const head = parseQuickNoteInput(trimmedLines[0]!, now)
  const body = trimmedLines.slice(1).join('\n').replace(/^\n+|\n+$/g, '')
  if (!body.trim()) {
    return { ...head, body: '' }
  }

  const fallbackTitle = head.linkedIssueKey ? `Ghi chú kỹ thuật ${head.linkedIssueKey}` : 'Ghi chú kỹ thuật'
  return {
    title: head.title || fallbackTitle,
    body,
    category: head.category === 'urgent' ? 'urgent' : 'tech',
    pinned: head.pinned,
    linkedIssueKey: head.linkedIssueKey,
    remindAt: head.remindAt,
    tags: head.tags,
  }
}
