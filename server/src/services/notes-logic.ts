import { localDateString } from '../utils/jira-time'
import { slugify } from '../utils/slugify'

export type NoteScope = 'daybook' | 'task' | 'playbook'
export type NoteKind = 'note' | 'breadcrumb' | 'debug_recipe' | 'leader_private'

export type NoteGitContext = {
  branch: string
  repoName?: string | null
  dirtyFiles?: string[]
  commitSha?: string | null
}

export type NoteDebugRecipe = {
  method: string
  url: string
  environmentName?: string | null
  status?: number | null
  durationMs?: number | null
  requestSummary?: string
  responseSnippet?: string
  curl?: string
}

export function localDateOfIso(value: string | null | undefined): string | null {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return localDateString(date)
}

function utcMidnight(ymd: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = Date.UTC(year, month - 1, day)
  const check = new Date(utc)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return utc
}

export function overdueDays(status: string, targetDate: string, today: string): number {
  if (status !== 'todo' && status !== 'in_progress') return 0
  const from = utcMidnight(targetDate)
  const to = utcMidnight(today)
  if (from == null || to == null || from >= to) return 0
  return Math.round((to - from) / 86_400_000)
}

export function noteDisplaySeconds(note: { trackedSeconds: number; runningSince: number | null }, nowMs: number): number {
  const base = Number.isFinite(note.trackedSeconds) ? Math.max(0, note.trackedSeconds) : 0
  if (note.runningSince == null || !Number.isFinite(note.runningSince)) return Math.round(base)
  return Math.max(0, Math.round(base + (nowMs - note.runningSince) / 1000))
}

export function normalizeVietnamese(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export function tokenizeSearchText(value: string): string[] {
  const normalized = normalizeVietnamese(value)
  if (!normalized) return []
  return normalized.split(/[^a-z0-9_-]+/).filter(Boolean)
}

export type NoteIndexDocument = {
  id: string
  rawLower: string
  normalized: string
  tokens: Set<string>
}

export function buildNoteSearchDocument(note: {
  id: string
  title: string
  body: string
  linkedIssueKey: string | null
  tags?: readonly string[]
  targetMemberUsername?: string | null
  checklist?: ReadonlyArray<{ text: string }>
  gitContext?: NoteGitContext | null
  debugRecipe?: NoteDebugRecipe | null
}): NoteIndexDocument {
  const parts = [
    note.title,
    note.body,
    note.linkedIssueKey ?? '',
    note.targetMemberUsername ?? '',
    ...(note.tags ?? []),
    ...(note.checklist ?? []).map((item) => item.text),
    note.gitContext?.branch ?? '',
    note.gitContext?.repoName ?? '',
    ...(note.gitContext?.dirtyFiles ?? []),
    note.debugRecipe?.method ?? '',
    note.debugRecipe?.url ?? '',
    note.debugRecipe?.requestSummary ?? '',
    note.debugRecipe?.responseSnippet ?? '',
  ]
  const joined = parts.join('\n')
  const normalized = normalizeVietnamese(joined)
  return {
    id: note.id,
    rawLower: joined.toLowerCase(),
    normalized,
    tokens: new Set(tokenizeSearchText(joined)),
  }
}

export function matchSearchDocument(doc: NoteIndexDocument, rawQuery: string): boolean {
  const trimmed = rawQuery.trim()
  if (!trimmed) return true
  if (doc.rawLower.includes(trimmed.toLowerCase())) return true
  const normalizedQuery = normalizeVietnamese(trimmed)
  if (!normalizedQuery) return true
  if (doc.normalized.includes(normalizedQuery)) return true
  const queryTokens = tokenizeSearchText(trimmed)
  if (queryTokens.length === 0) return true
  return queryTokens.every(
    (qt) => doc.normalized.includes(qt) || doc.tokens.has(qt),
  )
}

function shortNoteId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9_-]/g, '')
  return (clean.slice(-8) || 'note').toLowerCase()
}

export function resolveMdRelativePath(note: {
  id: string
  title: string
  scope: NoteScope
  linkedIssueKey: string | null
}): string {
  const slug = slugify(note.title).slice(0, 56) || 'note'
  const fileName = `${slug}--${shortNoteId(note.id)}.md`
  if (note.scope === 'playbook') {
    return `playbook/${fileName}`
  }
  if (note.scope === 'task') {
    const folder = note.linkedIssueKey && /^[A-Z0-9]+-\d+$/.test(note.linkedIssueKey) ? note.linkedIssueKey : '_unlinked'
    return `tasks/${folder}/${fileName}`
  }
  return `daybook/${fileName}`
}

function yamlQuote(value: string): string {
  return JSON.stringify(value)
}

export function renderNoteMarkdownFile(note: {
  id: string
  title: string
  body: string
  scope: NoteScope
  kind: NoteKind
  category: string
  status: string
  pinned: boolean
  linkedIssueKey: string | null
  targetMemberUsername: string | null
  tags: readonly string[]
  checklist: ReadonlyArray<{ text: string; done: boolean }>
  targetDate: string
  createdAt: string
  updatedAt: string
  sensitiveRedacted: boolean
  gitContext: NoteGitContext | null
  debugRecipe: NoteDebugRecipe | null
}): string {
  const fm: string[] = [
    '---',
    `id: ${yamlQuote(note.id)}`,
    `title: ${yamlQuote(note.title)}`,
    `scope: ${note.scope}`,
    `kind: ${note.kind}`,
    `category: ${note.category}`,
    `status: ${note.status}`,
    `pinned: ${note.pinned ? 'true' : 'false'}`,
    `linkedIssueKey: ${note.linkedIssueKey ? yamlQuote(note.linkedIssueKey) : 'null'}`,
    `targetMemberUsername: ${note.targetMemberUsername ? yamlQuote(note.targetMemberUsername) : 'null'}`,
    `tags: [${note.tags.map((t) => yamlQuote(t)).join(', ')}]`,
    `targetDate: ${yamlQuote(note.targetDate)}`,
    `createdAt: ${yamlQuote(note.createdAt)}`,
    `updatedAt: ${yamlQuote(note.updatedAt)}`,
    `sensitive: ${note.sensitiveRedacted ? 'true' : 'false'}`,
    '---',
    '',
    `# ${note.title}`,
    '',
  ]

  if (note.body.trim()) {
    fm.push(note.body.trimEnd(), '')
  }

  if (note.checklist.length > 0) {
    fm.push('## Checklist', '')
    for (const item of note.checklist) {
      fm.push(`- [${item.done ? 'x' : ' '}] ${item.text}`)
    }
    fm.push('')
  }

  if (note.gitContext) {
    fm.push('## Git Context', '')
    if (note.gitContext.repoName) fm.push(`- Repo: \`${note.gitContext.repoName}\``)
    fm.push(`- Branch: \`${note.gitContext.branch}\``)
    if (note.gitContext.commitSha) fm.push(`- Commit: \`${note.gitContext.commitSha}\``)
    if (note.gitContext.dirtyFiles && note.gitContext.dirtyFiles.length > 0) {
      fm.push('- Changed files:')
      for (const file of note.gitContext.dirtyFiles.slice(0, 30)) {
        fm.push(`  - \`${file}\``)
      }
    }
    fm.push('')
  }

  if (note.debugRecipe) {
    fm.push('## Debug Recipe', '')
    fm.push(
      `- Endpoint: \`${note.debugRecipe.method} ${note.debugRecipe.url}\`${note.debugRecipe.status != null ? ` (HTTP ${note.debugRecipe.status}${note.debugRecipe.durationMs != null ? ` · ${note.debugRecipe.durationMs}ms` : ''})` : ''}`,
    )
    if (note.debugRecipe.environmentName) fm.push(`- Environment: ${note.debugRecipe.environmentName}`)
    if (note.debugRecipe.curl) {
      fm.push('', '```bash', note.debugRecipe.curl, '```')
    }
    if (note.debugRecipe.requestSummary) {
      fm.push('', '### Request', '', '```json', note.debugRecipe.requestSummary, '```')
    }
    if (note.debugRecipe.responseSnippet) {
      fm.push('', '### Response', '', '```json', note.debugRecipe.responseSnippet, '```')
    }
    fm.push('')
  }

  return `${fm.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
}
