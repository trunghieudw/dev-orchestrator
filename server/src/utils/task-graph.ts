import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getConfig, ISSUE_KEY_RE } from '../config'
import { normalizeVietnamese, tokenizeSearchText } from '../services/notes-logic'
import { collectRuntimeSecretsList } from './diagnostics'
import { ApiError } from './http'
import { withFileLock, writeJsonAtomic, writeTextAtomic } from './json-file'
import { redactText } from './secret-guard'
import { assertSchemaNotNewer, SUPPORTED_SCHEMA_VERSION } from './storage-guard'

export type TaskGraphLink = {
  type: string
  key: string
}

export type TaskGraphStatus = 'legacy' | 'draft' | 'active' | 'verified'

export type TaskGraphEntry = {
  folderKey: string
  issueKey: string
  summary: string
  issueType: string
  parentKey?: string
  epicKey?: string
  jiraLinks?: TaskGraphLink[]
  components?: string[]
  labels?: string[]
  repos?: string[]
  touchedFiles?: string[]
  apiEndpoints?: string[]
  keywords?: string[]
  status: TaskGraphStatus
  hasHandover: boolean
  hasVerification: boolean
  linkedFromKeys?: string[]
  updatedAt: string
}

export type TaskGraphWorkspaceBucket = {
  workspaceRootHash: string
  updatedAt: string
  entries: Record<string, TaskGraphEntry>
}

export type TaskGraphLedger = {
  schemaVersion: 1
  updatedAt: string
  workspaces: Record<string, TaskGraphWorkspaceBucket>
}

export type TaskGraphIndex = {
  schemaVersion: 1
  workspaceRootHash: string
  updatedAt: string
  entries: TaskGraphEntry[]
}

export type RelatedTaskNote = {
  id: string
  title: string
  body: string
  kind?: string
  scope?: string
  linkedIssueKey?: string | null
}

export type RelatedTaskQuery = {
  folderKey?: string
  issueKey: string
  parentKey?: string | null
  epicKey?: string | null
  summary?: string
  description?: string
  jiraLinks?: TaskGraphLink[]
  components?: string[]
  labels?: string[]
  apiEndpoints?: string[]
  touchedFiles?: string[]
  devNoteBacklinks?: string[]
}

export type RelatedTaskMatch = {
  entry: TaskGraphEntry
  score: number
  reasons: string[]
  handoverPath: string | null
  specPath: string | null
  hasDossier?: boolean
}

export type KnowledgePaths = {
  tasksRoot: string
  aiRoot: string
  /** Primary ledger stored in `<homeDir>/data/task-graph.json` (`schemaVersion: 1`). */
  indexPath: string
  /** One-way export directory for parent/epic dossiers under `.ai/dossiers/`. */
  dossiersDir: string
  workspaceRootHash: string
}

export const MAX_RELATED_CONTEXT_BYTES = 16 * 1024
export const MAX_LEGACY_SPEC_EXCERPT_CHARS = 1500
export const MAX_TIER1_RELATED_TASKS = 5

let taskGraphFileOverride: string | null = null

export function setTaskGraphFileForTests(filePath: string | null): void {
  taskGraphFileOverride = filePath
}

export function computeWorkspaceRootHash(tasksRoot: string): string {
  const normalized = path.resolve(tasksRoot).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16)
}

export function resolveKnowledgePaths(tasksRootOverride?: string, ledgerPathOverride?: string): KnowledgePaths {
  const tasksRoot = path.resolve(tasksRootOverride ?? getConfig().aiTasksRoot)
  const base = path.basename(tasksRoot).toLowerCase()
  const aiRoot = base === 'tasks' ? path.dirname(tasksRoot) : path.join(tasksRoot, '.ai')
  const indexPath = ledgerPathOverride
    ? path.resolve(ledgerPathOverride)
    : taskGraphFileOverride
      ? path.resolve(taskGraphFileOverride)
      : path.join(getConfig().dataDir, 'task-graph.json')
  return {
    tasksRoot,
    aiRoot,
    indexPath,
    dossiersDir: path.join(aiRoot, 'dossiers'),
    workspaceRootHash: computeWorkspaceRootHash(tasksRoot),
  }
}

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'when',
  'then',
  'have',
  'has',
  'not',
  'api',
  'task',
  'subtask',
  'sub',
  'bug',
  'fix',
  'dev',
  'cho',
  'cua',
  'trong',
  'khi',
  'voi',
  'theo',
  'tren',
  'cac',
  'mot',
  'nhu',
  'khong',
  'duoc',
  'can',
  'phai',
  'la',
  'va',
  'tu',
  've',
  'ra',
  'vao',
  'cap',
  'nhat',
  'them',
  'sua',
  'loi',
  'man',
  'hinh',
  'trang',
])

const KEY_GLOBAL_RE = /\b([A-Z][A-Z0-9]+-\d+)\b/g
const BACKLINK_RE = /\[\[([A-Z][A-Z0-9]+-\d+)\]\]/g

export function assertSafeGraphKey(raw: string, label = 'folderKey'): string {
  const key = raw.trim().toUpperCase()
  if (!ISSUE_KEY_RE.test(key)) {
    throw new ApiError(400, `${label} không hợp lệ`, 'Chỉ nhận dạng ACME-1042')
  }
  return key
}

function assertPathInside(baseDir: string, targetPath: string, label: string): string {
  const resolvedBase = path.resolve(baseDir)
  const resolvedTarget = path.resolve(targetPath)
  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep
  if (
    resolvedTarget.toLowerCase() !== resolvedBase.toLowerCase() &&
    !resolvedTarget.toLowerCase().startsWith(prefix.toLowerCase())
  ) {
    throw new ApiError(400, `${label} đi ra ngoài thư mục .ai/`)
  }
  return resolvedTarget
}

export function safeTaskDir(tasksRoot: string, folderKeyRaw: string): { folderKey: string; dir: string } {
  const folderKey = assertSafeGraphKey(folderKeyRaw, 'folderKey')
  const dir = assertPathInside(tasksRoot, path.join(tasksRoot, folderKey), 'folderKey')
  return { folderKey, dir }
}

export function safeDossierPath(dossiersDir: string, groupKeyRaw: string): { groupKey: string; filePath: string } {
  const groupKey = assertSafeGraphKey(groupKeyRaw, 'parentKey')
  const filePath = assertPathInside(dossiersDir, path.join(dossiersDir, `${groupKey}-dossier.md`), 'dossierKey')
  return { groupKey, filePath }
}

function uniqueStrings(items?: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of items ?? []) {
    const clean = raw.trim()
    if (!clean) continue
    const k = clean.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(clean)
  }
  return out
}

export function extractBacklinkKeys(texts: readonly string[]): string[] {
  const seen = new Set<string>()
  for (const text of texts) {
    if (!text) continue
    for (const match of text.matchAll(BACKLINK_RE)) {
      if (match[1]) seen.add(match[1].toUpperCase())
    }
    for (const match of text.matchAll(KEY_GLOBAL_RE)) {
      if (match[1]) seen.add(match[1].toUpperCase())
    }
  }
  return [...seen]
}

export function extractTaskKeywords(text: string, maxItems = 20): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of tokenizeSearchText(text)) {
    if (token.length < 3 || /^\d+$/.test(token)) continue
    if (ISSUE_KEY_RE.test(token.toUpperCase())) continue
    if (STOPWORDS.has(token)) continue
    if (seen.has(token)) continue
    seen.add(token)
    out.push(token)
    if (out.length >= maxItems) break
  }
  return out
}

function parseYamlArrayValue(rawLines: readonly string[], startIndex: number): { values: string[]; nextIndex: number } {
  const firstLine = rawLines[startIndex] ?? ''
  const colonIdx = firstLine.indexOf(':')
  const inlineVal = colonIdx >= 0 ? firstLine.slice(colonIdx + 1).trim() : ''
  if (inlineVal.startsWith('[') && inlineVal.endsWith(']')) {
    const inner = inlineVal.slice(1, -1).trim()
    if (!inner) return { values: [], nextIndex: startIndex + 1 }
    const values = inner
      .split(',')
      .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean)
    return { values: uniqueStrings(values), nextIndex: startIndex + 1 }
  }
  if (inlineVal && !inlineVal.startsWith('#')) {
    return {
      values: uniqueStrings([inlineVal.replace(/^['"]|['"]$/g, '')]),
      nextIndex: startIndex + 1,
    }
  }
  const values: string[] = []
  let cursor = startIndex + 1
  while (cursor < rawLines.length) {
    const line = rawLines[cursor] ?? ''
    const itemMatch = /^\s*-\s+(.+)$/.exec(line)
    if (!itemMatch) break
    const item = (itemMatch[1] ?? '').trim().replace(/^['"]|['"]$/g, '')
    if (item) values.push(item)
    cursor += 1
  }
  return { values: uniqueStrings(values), nextIndex: cursor }
}

export type ParsedHandover = {
  issueKey?: string
  parentKey?: string
  epicKey?: string
  status?: TaskGraphStatus
  touchedFiles: string[]
  apiEndpoints: string[]
  keywords: string[]
  components: string[]
  labels: string[]
  summary?: string
  cleanMarkdown: string
}

export function parseHandoverMarkdown(
  rawMarkdown: string,
  runtimeSecrets: readonly string[] = collectRuntimeSecretsList(),
): ParsedHandover {
  const normalized = rawMarkdown.replace(/\r\n/g, '\n')
  const safeMd = redactText(normalized, { runtimeSecrets, includeEmailsAndPaths: false })
  const result: ParsedHandover = {
    touchedFiles: [],
    apiEndpoints: [],
    keywords: [],
    components: [],
    labels: [],
    cleanMarkdown: safeMd,
  }

  const fmMatch = /^---\n([\s\S]*?)\n---/.exec(safeMd)
  if (fmMatch) {
    const fmLines = (fmMatch[1] ?? '').split('\n')
    let i = 0
    while (i < fmLines.length) {
      const line = fmLines[i] ?? ''
      const kv = /^([A-Za-z][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(line)
      if (!kv) {
        i += 1
        continue
      }
      const key = kv[1]!.toLowerCase()
      const scalar = (kv[2] ?? '').trim().replace(/^['"]|['"]$/g, '')
      if (key === 'issuekey' && ISSUE_KEY_RE.test(scalar.toUpperCase())) {
        result.issueKey = scalar.toUpperCase()
        i += 1
      } else if (key === 'parentkey' && ISSUE_KEY_RE.test(scalar.toUpperCase())) {
        result.parentKey = scalar.toUpperCase()
        i += 1
      } else if (key === 'epickey' && ISSUE_KEY_RE.test(scalar.toUpperCase())) {
        result.epicKey = scalar.toUpperCase()
        i += 1
      } else if (key === 'status') {
        const lower = scalar.toLowerCase()
        if (lower === 'verified' || lower === 'pass' || lower === 'done') result.status = 'verified'
        else if (lower === 'active' || lower === 'partial') result.status = 'active'
        else if (lower === 'draft') result.status = 'draft'
        else if (lower === 'legacy') result.status = 'legacy'
        i += 1
      } else if (key === 'touchedfiles') {
        const parsed = parseYamlArrayValue(fmLines, i)
        result.touchedFiles = parsed.values
        i = parsed.nextIndex
      } else if (key === 'apiendpoints') {
        const parsed = parseYamlArrayValue(fmLines, i)
        result.apiEndpoints = parsed.values
        i = parsed.nextIndex
      } else if (key === 'keywords') {
        const parsed = parseYamlArrayValue(fmLines, i)
        result.keywords = parsed.values.map((kw) => normalizeVietnamese(kw)).filter(Boolean)
        i = parsed.nextIndex
      } else if (key === 'components') {
        const parsed = parseYamlArrayValue(fmLines, i)
        result.components = parsed.values
        i = parsed.nextIndex
      } else if (key === 'labels') {
        const parsed = parseYamlArrayValue(fmLines, i)
        result.labels = parsed.values
        i = parsed.nextIndex
      } else {
        i += 1
      }
    }
  }

  const headingMatch = /^#\s+(.+)$/m.exec(safeMd)
  if (headingMatch?.[1]) {
    result.summary = headingMatch[1].replace(/^Handover\s*[—–-]\s*/i, '').trim()
  }
  return result
}

export function parseSpecMetadata(rawSpec: string, folderKey: string): Partial<TaskGraphEntry> {
  const normalized = rawSpec.replace(/\r\n/g, '\n')
  const titleMatch = /^#\s+(.+)$/m.exec(normalized)
  const summary = titleMatch?.[1]?.trim() || folderKey
  const jiraMatch = /\*\*Jira:\*\*\s*\[([A-Z][A-Z0-9]+-\d+)\]/i.exec(normalized)
  const typeMatch = /\*\*Loại:\*\*\s*(.+)$/m.exec(normalized)
  const parentMatch = /\*\*Parent\s*\/\s*Epic:\*\*\s*\[([A-Z][A-Z0-9]+-\d+)\]/i.exec(normalized)
  const issueKey = jiraMatch?.[1]?.toUpperCase() || folderKey
  const parentKey = parentMatch?.[1]?.toUpperCase()
  const keywords = extractTaskKeywords(`${summary}\n${normalized.slice(0, 1200)}`)
  return {
    folderKey,
    issueKey,
    summary,
    issueType: typeMatch?.[1]?.trim() || 'Task',
    parentKey: parentKey && parentKey !== issueKey ? parentKey : undefined,
    keywords,
  }
}

function directoryPrefixes(files?: readonly string[]): Set<string> {
  const dirs = new Set<string>()
  for (const file of files ?? []) {
    const norm = file.replace(/\\/g, '/').replace(/^\.\//, '').trim()
    if (!norm) continue
    const idx = norm.lastIndexOf('/')
    if (idx > 0) dirs.add(norm.slice(0, idx).toLowerCase())
  }
  return dirs
}

function normalizeEndpoint(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\/+$/, '')
}

export function findRelatedAiTasks(
  query: RelatedTaskQuery,
  entries: readonly TaskGraphEntry[],
): RelatedTaskMatch[] {
  const selfFolder = (query.folderKey ?? '').trim().toUpperCase()
  const selfIssue = query.issueKey.trim().toUpperCase()
  const qParent = query.parentKey?.trim().toUpperCase() || ''
  const qEpic = query.epicKey?.trim().toUpperCase() || ''
  const qLinks = query.jiraLinks ?? []
  const qLinkByKey = new Map<string, string>()
  for (const link of qLinks) {
    const k = link.key.trim().toUpperCase()
    if (k && k !== selfIssue) qLinkByKey.set(k, link.type || 'relates to')
  }

  const mentionedKeys = new Set<string>([
    ...extractBacklinkKeys([query.summary ?? '', query.description ?? '']),
    ...(query.devNoteBacklinks ?? []).map((k) => k.trim().toUpperCase()),
  ])
  mentionedKeys.delete(selfIssue)

  const qComponents = new Set((query.components ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean))
  const qLabels = new Set((query.labels ?? []).map((l) => l.trim().toLowerCase()).filter(Boolean))
  const qEndpoints = new Set((query.apiEndpoints ?? []).map(normalizeEndpoint).filter(Boolean))
  const qDirs = directoryPrefixes(query.touchedFiles)
  const qKeywords = new Set(extractTaskKeywords(`${query.summary ?? ''}\n${query.description ?? ''}`, 30))

  const matches: RelatedTaskMatch[] = []

  for (const entry of entries) {
    const eFolder = entry.folderKey.toUpperCase()
    const eIssue = entry.issueKey.toUpperCase()
    if (selfFolder && eFolder === selfFolder) continue
    if (!selfFolder && eIssue === selfIssue) continue

    let score = 0
    const reasons: string[] = []
    const eParent = entry.parentKey?.toUpperCase() || ''
    const eEpic = entry.epicKey?.toUpperCase() || ''

    if (qParent && (eParent === qParent || eIssue === qParent || eFolder === qParent)) {
      score += 100
      reasons.push(eIssue === qParent || eFolder === qParent ? `Parent / US ${qParent}` : `Cùng US ${qParent}`)
    } else if (qEpic && (eEpic === qEpic || eIssue === qEpic || eFolder === qEpic)) {
      score += 100
      reasons.push(`Cùng Epic ${qEpic}`)
    } else if (eParent && (eParent === selfIssue || eParent === selfFolder)) {
      score += 100
      reasons.push(`Task con thuộc ${eParent}`)
    }

    const directLinkType = qLinkByKey.get(eIssue) ?? qLinkByKey.get(eFolder)
    const reverseLink = (entry.jiraLinks ?? []).find(
      (link) => link.key.toUpperCase() === selfIssue || (selfFolder && link.key.toUpperCase() === selfFolder),
    )
    if (directLinkType) {
      score += 80
      reasons.push(`Jira Link: ${directLinkType}`)
    } else if (reverseLink) {
      score += 80
      reasons.push(`Jira Link: ${reverseLink.type || 'relates to'}`)
    }

    const entryLinksBack = (entry.linkedFromKeys ?? []).some(
      (k) => k.toUpperCase() === selfIssue || (selfFolder && k.toUpperCase() === selfFolder),
    )
    if (mentionedKeys.has(eIssue) || mentionedKeys.has(eFolder) || entryLinksBack) {
      score += 60
      reasons.push(`Được nhắc qua [[${eIssue}]]`)
    }

    const sharedComponents = (entry.components ?? []).filter((c) => qComponents.has(c.trim().toLowerCase()))
    const sharedLabels = (entry.labels ?? []).filter((l) => qLabels.has(l.trim().toLowerCase()))
    const sharedEndpoints = (entry.apiEndpoints ?? []).filter((ep) => qEndpoints.has(normalizeEndpoint(ep)))
    const entryDirs = directoryPrefixes(entry.touchedFiles)
    const sharedDirs = [...entryDirs].filter((dir) => qDirs.has(dir))

    if (sharedComponents.length > 0 || sharedLabels.length > 0 || sharedEndpoints.length > 0 || sharedDirs.length > 0) {
      score += 40
      if (sharedComponents.length > 0) reasons.push(`Trùng Component: ${sharedComponents[0]}`)
      if (sharedLabels.length > 0) reasons.push(`Trùng Label: ${sharedLabels[0]}`)
      if (sharedEndpoints.length > 0) reasons.push(`Trùng API: ${sharedEndpoints[0]}`)
      if (sharedDirs.length > 0) reasons.push(`Chung thư mục: ${sharedDirs[0]}`)
    }

    const entryKw = new Set(
      [...(entry.keywords ?? []), ...extractTaskKeywords(entry.summary, 15)].map((kw) => normalizeVietnamese(kw)),
    )
    const sharedKw = [...qKeywords].filter((kw) => entryKw.has(kw))
    if (sharedKw.length > 0) {
      score += 20
      reasons.push(`Khớp từ khóa: ${sharedKw.slice(0, 3).join(', ')}`)
    }

    if (score > 0) {
      matches.push({
        entry,
        score,
        reasons,
        handoverPath: entry.hasHandover ? `../${entry.folderKey}/handover.md` : null,
        specPath: `../${entry.folderKey}/spec.md`,
      })
    }
  }

  return matches
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      if (a.entry.hasHandover !== b.entry.hasHandover) return a.entry.hasHandover ? -1 : 1
      return b.entry.updatedAt.localeCompare(a.entry.updatedAt)
    })
    .slice(0, 10)
}

export function readTaskGraphLedger(ledgerPathOverride?: string): TaskGraphLedger {
  const { indexPath } = resolveKnowledgePaths(undefined, ledgerPathOverride)
  if (!fs.existsSync(indexPath)) {
    return { schemaVersion: 1, updatedAt: new Date().toISOString(), workspaces: {} }
  }
  const rawText = fs.readFileSync(indexPath, 'utf8').replace(/^\uFEFF/, '')
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    return { schemaVersion: 1, updatedAt: new Date().toISOString(), workspaces: {} }
  }
  // Never swallow SchemaVersionTooNewError — propagate so Storage Guard blocks unsafe downgrades/writes.
  assertSchemaNotNewer(parsed, 'task-graph.json')
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { schemaVersion: 1, updatedAt: new Date().toISOString(), workspaces: {} }
  }
  const rawWs = (parsed as { workspaces?: unknown }).workspaces
  const workspaces: Record<string, TaskGraphWorkspaceBucket> = {}
  if (rawWs && typeof rawWs === 'object' && !Array.isArray(rawWs)) {
    for (const [hash, bucketRaw] of Object.entries(rawWs as Record<string, unknown>)) {
      if (!bucketRaw || typeof bucketRaw !== 'object' || Array.isArray(bucketRaw)) continue
      const bucket = bucketRaw as Partial<TaskGraphWorkspaceBucket>
      const validEntries: Record<string, TaskGraphEntry> = {}
      if (bucket.entries && typeof bucket.entries === 'object' && !Array.isArray(bucket.entries)) {
        for (const [folderKey, entryRaw] of Object.entries(bucket.entries)) {
          if (entryRaw && typeof entryRaw === 'object' && typeof entryRaw.issueKey === 'string' && typeof entryRaw.summary === 'string') {
            validEntries[folderKey.toUpperCase()] = entryRaw
          }
        }
      }
      workspaces[hash] = {
        workspaceRootHash: hash,
        updatedAt: typeof bucket.updatedAt === 'string' ? bucket.updatedAt : new Date().toISOString(),
        entries: validEntries,
      }
    }
  }
  return {
    schemaVersion: SUPPORTED_SCHEMA_VERSION as 1,
    updatedAt:
      typeof (parsed as { updatedAt?: unknown }).updatedAt === 'string'
        ? (parsed as { updatedAt: string }).updatedAt
        : new Date().toISOString(),
    workspaces,
  }
}

function refreshReverseBacklinks(entries: TaskGraphEntry[]): TaskGraphEntry[] {
  const reverseMap = new Map<string, Set<string>>()
  const push = (targetKey: string, fromKey: string) => {
    const target = targetKey.toUpperCase()
    const from = fromKey.toUpperCase()
    if (!target || !from || target === from) return
    let set = reverseMap.get(target)
    if (!set) {
      set = new Set<string>()
      reverseMap.set(target, set)
    }
    set.add(from)
  }
  for (const entry of entries) {
    for (const link of entry.jiraLinks ?? []) push(link.key, entry.issueKey)
    for (const k of entry.linkedFromKeys ?? []) push(entry.issueKey, k)
  }
  return entries.map((entry) => {
    const backlinks = [...(reverseMap.get(entry.issueKey.toUpperCase()) ?? [])].sort()
    return backlinks.length > 0 ? { ...entry, linkedFromKeys: backlinks } : { ...entry, linkedFromKeys: undefined }
  })
}

export function readTaskGraphIndex(tasksRootOverride?: string, ledgerPathOverride?: string): TaskGraphIndex {
  const paths = resolveKnowledgePaths(tasksRootOverride, ledgerPathOverride)
  const ledger = readTaskGraphLedger(paths.indexPath)
  const bucket = ledger.workspaces[paths.workspaceRootHash]
  const entries = bucket ? Object.values(bucket.entries).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : []
  return {
    schemaVersion: 1,
    workspaceRootHash: paths.workspaceRootHash,
    updatedAt: bucket?.updatedAt ?? ledger.updatedAt,
    entries,
  }
}

async function writeWorkspaceEntries(
  paths: KnowledgePaths,
  entries: TaskGraphEntry[],
): Promise<string> {
  return withFileLock('task-graph', async () => {
    const ledger = readTaskGraphLedger(paths.indexPath)
    const nowIso = new Date().toISOString()
    const refreshed = refreshReverseBacklinks(entries)
    const recordMap: Record<string, TaskGraphEntry> = {}
    for (const entry of refreshed) {
      recordMap[entry.folderKey.toUpperCase()] = entry
    }
    const nextLedger: TaskGraphLedger = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION as 1,
      updatedAt: nowIso,
      workspaces: {
        ...ledger.workspaces,
        [paths.workspaceRootHash]: {
          workspaceRootHash: paths.workspaceRootHash,
          updatedAt: nowIso,
          entries: recordMap,
        },
      },
    }
    await writeJsonAtomic(paths.indexPath, nextLedger)
    return paths.indexPath
  })
}

export function compileDossierMarkdown(
  groupKey: string,
  entries: readonly TaskGraphEntry[],
  handoverByFolder: ReadonlyMap<string, string>,
  runtimeSecrets: readonly string[] = collectRuntimeSecretsList(),
): string {
  const safe = (text: string) => redactText(text, { runtimeSecrets, includeEmailsAndPaths: false })
  const related = entries
    .filter(
      (entry) =>
        entry.parentKey?.toUpperCase() === groupKey ||
        entry.epicKey?.toUpperCase() === groupKey ||
        entry.issueKey.toUpperCase() === groupKey,
    )
    .sort((a, b) => a.issueKey.localeCompare(b.issueKey))

  const lines: string[] = []
  lines.push(`# Dossier — ${groupKey}`)
  lines.push('')
  lines.push(`> Tự động xuất 1 chiều từ \`data/task-graph.json\` và các thẻ \`handover.md\` (${related.length} task).`)
  lines.push('')
  lines.push('## Danh sách Task trong nhóm')
  lines.push('')
  lines.push('| Folder | Issue | Loại | Trạng thái | Handover | Tóm tắt |')
  lines.push('|--------|-------|------|------------|----------|---------|')
  for (const entry of related) {
    const link = entry.hasHandover ? `[handover.md](../tasks/${entry.folderKey}/handover.md)` : `[spec.md](../tasks/${entry.folderKey}/spec.md)`
    lines.push(
      `| \`${entry.folderKey}\` | ${entry.issueKey} | ${entry.issueType} | \`${entry.status}\` | ${link} | ${safe(entry.summary).replace(/\|/g, '\\|')} |`,
    )
  }
  lines.push('')

  const allEndpoints = uniqueStrings(related.flatMap((entry) => entry.apiEndpoints ?? []))
  const allFiles = uniqueStrings(related.flatMap((entry) => entry.touchedFiles ?? []))

  if (allEndpoints.length > 0) {
    lines.push('## Contract / API Endpoints đã chạm')
    lines.push('')
    for (const ep of allEndpoints) lines.push(`- \`${safe(ep)}\``)
    lines.push('')
  }

  if (allFiles.length > 0) {
    lines.push('## File trọng tâm đã thay đổi')
    lines.push('')
    for (const f of allFiles.slice(0, 40)) lines.push(`- \`${safe(f)}\``)
    lines.push('')
  }

  for (const entry of related) {
    const handover = handoverByFolder.get(entry.folderKey)
    if (!handover) continue
    lines.push(`## Handover: ${entry.issueKey} (${entry.folderKey})`)
    lines.push('')
    lines.push(safe(handover.replace(/^---\n[\s\S]*?\n---\s*/, '').trim()).slice(0, 2000))
    lines.push('')
  }

  return `${lines.join('\n').trimEnd()}\n`
}

async function refreshDossiersForKeys(
  groupKeys: Iterable<string>,
  entries: readonly TaskGraphEntry[],
  paths: KnowledgePaths,
): Promise<string[]> {
  const runtimeSecrets = collectRuntimeSecretsList()
  const updated: string[] = []
  const uniqueKeys = [...new Set([...groupKeys].map((k) => k.trim().toUpperCase()).filter((k) => ISSUE_KEY_RE.test(k)))]

  for (const groupKey of uniqueKeys) {
    const matched = entries.filter(
      (entry) =>
        entry.parentKey?.toUpperCase() === groupKey ||
        entry.epicKey?.toUpperCase() === groupKey ||
        entry.issueKey.toUpperCase() === groupKey,
    )
    if (matched.length === 0) continue
    const handoverMap = new Map<string, string>()
    for (const entry of matched) {
      if (!entry.hasHandover) continue
      try {
        const { dir } = safeTaskDir(paths.tasksRoot, entry.folderKey)
        const handoverFile = path.join(dir, 'handover.md')
        if (fs.existsSync(handoverFile)) {
          handoverMap.set(entry.folderKey, fs.readFileSync(handoverFile, 'utf8'))
        }
      } catch {
        // Bỏ qua thư mục không hợp lệ
      }
    }
    const { filePath } = safeDossierPath(paths.dossiersDir, groupKey)
    const content = compileDossierMarkdown(groupKey, entries, handoverMap, runtimeSecrets)
    await writeTextAtomic(filePath, content)
    updated.push(filePath)
  }

  return updated
}

function scanSingleTaskFolder(
  tasksRoot: string,
  folderKey: string,
  existing?: TaskGraphEntry,
  options?: { markLegacyIfOld?: boolean },
): TaskGraphEntry | null {
  let dir: string
  try {
    dir = safeTaskDir(tasksRoot, folderKey).dir
  } catch {
    return null
  }
  if (!fs.existsSync(dir)) return null
  const specPath = path.join(dir, 'spec.md')
  const handoverPath = path.join(dir, 'handover.md')
  const verificationPath = path.join(dir, 'verification-report.md')
  const hasSpec = fs.existsSync(specPath)
  const hasHandover = fs.existsSync(handoverPath)
  const hasVerification = fs.existsSync(verificationPath)
  let breakdownFile: string | null = null
  try {
    const names = fs.readdirSync(dir)
    const found = names.find((name) => /-breakdown-subtasks\.json$/i.test(name))
    if (found) breakdownFile = path.join(dir, found)
  } catch {
    breakdownFile = null
  }
  if (!hasSpec && !hasHandover && !hasVerification && !breakdownFile) return null

  const runtimeSecrets = collectRuntimeSecretsList()
  let specMeta: Partial<TaskGraphEntry> = {}
  let latestMtime = 0
  if (hasSpec) {
    try {
      const stat = fs.statSync(specPath)
      latestMtime = Math.max(latestMtime, stat.mtimeMs)
      specMeta = parseSpecMetadata(fs.readFileSync(specPath, 'utf8'), folderKey)
    } catch {
      // ignore unreadable spec
    }
  }

  let breakdownKeywords: string[] = []
  let breakdownParentKey: string | undefined
  if (breakdownFile) {
    try {
      const stat = fs.statSync(breakdownFile)
      latestMtime = Math.max(latestMtime, stat.mtimeMs)
      const parsed = JSON.parse(fs.readFileSync(breakdownFile, 'utf8').replace(/^\uFEFF/, '')) as {
        parentKey?: unknown
        subtasks?: Array<{ summary?: unknown; description?: unknown }>
      }
      if (typeof parsed?.parentKey === 'string' && ISSUE_KEY_RE.test(parsed.parentKey.trim().toUpperCase())) {
        breakdownParentKey = parsed.parentKey.trim().toUpperCase()
      }
      const texts = Array.isArray(parsed?.subtasks)
        ? parsed.subtasks.slice(0, 20).map((s) => (typeof s?.summary === 'string' ? s.summary : '')).filter(Boolean)
        : []
      if (texts.length > 0) breakdownKeywords = extractTaskKeywords(texts.join(' '), 12)
    } catch {
      // Bỏ qua nếu file breakdown đang ghi dở hoặc JSON chưa hợp lệ
    }
  }

  let handoverMeta: ParsedHandover | null = null
  if (hasHandover) {
    try {
      const stat = fs.statSync(handoverPath)
      latestMtime = Math.max(latestMtime, stat.mtimeMs)
      handoverMeta = parseHandoverMarkdown(fs.readFileSync(handoverPath, 'utf8'), runtimeSecrets)
    } catch {
      // ignore unreadable handover
    }
  }

  let verificationStatus: TaskGraphStatus | null = null
  if (hasVerification) {
    try {
      const stat = fs.statSync(verificationPath)
      latestMtime = Math.max(latestMtime, stat.mtimeMs)
      const verRaw = fs.readFileSync(verificationPath, 'utf8')
      const fmStatus = /^\s*status\s*:\s*([A-Za-z_]+)/im.exec(verRaw)
      const tok = (fmStatus?.[1] ?? '').toUpperCase()
      if (tok === 'PASS') verificationStatus = 'verified'
      else if (tok === 'PARTIAL' || tok === 'BLOCKED') verificationStatus = 'active'
    } catch {
      // ignore unreadable report
    }
  }

  const mergedStatus: TaskGraphStatus =
    verificationStatus === 'verified' || handoverMeta?.status === 'verified'
      ? 'verified'
      : hasHandover || verificationStatus === 'active'
        ? 'active'
        : existing?.status === 'active'
          ? 'active'
          : options?.markLegacyIfOld
            ? 'legacy'
            : existing?.status ?? 'legacy'

  const issueKey = handoverMeta?.issueKey || existing?.issueKey || specMeta.issueKey || folderKey
  const parentKey = handoverMeta?.parentKey || existing?.parentKey || specMeta.parentKey || (breakdownParentKey !== issueKey ? breakdownParentKey : undefined)
  const epicKey = handoverMeta?.epicKey || existing?.epicKey
  const summary = existing?.summary || specMeta.summary || handoverMeta?.summary || folderKey
  const components = uniqueStrings([...(existing?.components ?? []), ...(handoverMeta?.components ?? [])])
  const labels = uniqueStrings([...(existing?.labels ?? []), ...(handoverMeta?.labels ?? [])])
  const touchedFiles = uniqueStrings([...(handoverMeta?.touchedFiles ?? []), ...(existing?.touchedFiles ?? [])])
  const apiEndpoints = uniqueStrings([...(handoverMeta?.apiEndpoints ?? []), ...(existing?.apiEndpoints ?? [])])
  const keywords = uniqueStrings([
    ...(handoverMeta?.keywords ?? []),
    ...(specMeta.keywords ?? []),
    ...breakdownKeywords,
    ...(existing?.keywords ?? []),
  ]).slice(0, 24)

  return {
    folderKey,
    issueKey,
    summary: redactText(summary, { runtimeSecrets, includeEmailsAndPaths: false }),
    issueType: existing?.issueType || specMeta.issueType || 'Task',
    ...(parentKey ? { parentKey } : {}),
    ...(epicKey ? { epicKey } : {}),
    ...(existing?.jiraLinks?.length ? { jiraLinks: existing.jiraLinks } : {}),
    ...(components.length ? { components } : {}),
    ...(labels.length ? { labels } : {}),
    ...(existing?.repos?.length ? { repos: existing.repos } : {}),
    ...(touchedFiles.length ? { touchedFiles } : {}),
    ...(apiEndpoints.length ? { apiEndpoints } : {}),
    ...(keywords.length ? { keywords } : {}),
    status: mergedStatus,
    hasHandover,
    hasVerification,
    ...(existing?.linkedFromKeys?.length ? { linkedFromKeys: existing.linkedFromKeys } : {}),
    updatedAt: latestMtime > 0 ? new Date(latestMtime).toISOString() : new Date().toISOString(),
  }
}

export async function syncTaskKnowledgeForFolder(
  folderKeyRaw: string,
  tasksRootOverride?: string,
  ledgerPathOverride?: string,
): Promise<{ entry: TaskGraphEntry | null; dossiersUpdated: string[] }> {
  const paths = resolveKnowledgePaths(tasksRootOverride, ledgerPathOverride)
  const folderKey = assertSafeGraphKey(folderKeyRaw, 'folderKey')
  const index = readTaskGraphIndex(tasksRootOverride, ledgerPathOverride)
  const existing = index.entries.find((item) => item.folderKey.toUpperCase() === folderKey)
  const scanned = scanSingleTaskFolder(paths.tasksRoot, folderKey, existing)
  if (!scanned) return { entry: null, dossiersUpdated: [] }

  const nextEntries = [...index.entries.filter((item) => item.folderKey.toUpperCase() !== folderKey), scanned]
  await writeWorkspaceEntries(paths, nextEntries)

  const groupKeys = [scanned.parentKey, scanned.epicKey].filter((k): k is string => Boolean(k))
  const dossiersUpdated = await refreshDossiersForKeys(groupKeys, nextEntries, paths)
  return { entry: scanned, dossiersUpdated }
}

export async function upsertTaskGraphEntry(
  incoming: TaskGraphEntry,
  tasksRootOverride?: string,
  ledgerPathOverride?: string,
): Promise<{ indexPath: string; entry: TaskGraphEntry; dossiersUpdated: string[] }> {
  const paths = resolveKnowledgePaths(tasksRootOverride, ledgerPathOverride)
  const folderKey = assertSafeGraphKey(incoming.folderKey, 'folderKey')
  const index = readTaskGraphIndex(tasksRootOverride, ledgerPathOverride)
  const prev = index.entries.find((item) => item.folderKey.toUpperCase() === folderKey)
  const merged: TaskGraphEntry = {
    ...prev,
    ...incoming,
    folderKey,
    issueKey: incoming.issueKey.trim().toUpperCase(),
    components: uniqueStrings([...(incoming.components ?? prev?.components ?? [])]),
    labels: uniqueStrings([...(incoming.labels ?? prev?.labels ?? [])]),
    repos: uniqueStrings([...(incoming.repos ?? prev?.repos ?? [])]),
    touchedFiles: uniqueStrings([...(incoming.touchedFiles ?? []), ...(prev?.touchedFiles ?? [])]),
    apiEndpoints: uniqueStrings([...(incoming.apiEndpoints ?? []), ...(prev?.apiEndpoints ?? [])]),
    keywords: uniqueStrings([...(incoming.keywords ?? []), ...(prev?.keywords ?? [])]).slice(0, 24),
    hasHandover: incoming.hasHandover || Boolean(prev?.hasHandover),
    hasVerification: incoming.hasVerification || Boolean(prev?.hasVerification),
    updatedAt: new Date().toISOString(),
  }
  if (!merged.parentKey) delete merged.parentKey
  if (!merged.epicKey) delete merged.epicKey
  if (!merged.components?.length) delete merged.components
  if (!merged.labels?.length) delete merged.labels
  if (!merged.repos?.length) delete merged.repos
  if (!merged.touchedFiles?.length) delete merged.touchedFiles
  if (!merged.apiEndpoints?.length) delete merged.apiEndpoints
  if (!merged.keywords?.length) delete merged.keywords

  const nextEntries = [...index.entries.filter((item) => item.folderKey.toUpperCase() !== folderKey), merged]
  const indexPath = await writeWorkspaceEntries(paths, nextEntries)
  const groupKeys = [merged.parentKey, merged.epicKey].filter((k): k is string => Boolean(k))
  const dossiersUpdated = await refreshDossiersForKeys(groupKeys, nextEntries, paths)
  return { indexPath, entry: merged, dossiersUpdated }
}

/**
 * Quét CHỈ-ĐỌC các thư mục `.ai/tasks/*` để lập/cập nhật `<homeDir>/data/task-graph.json`.
 * Tuyệt đối KHÔNG sửa đổi nội dung hay `mtime` của file cũ trong `.ai/tasks/`.
 * Khi `exportDossiers: false` (read-only bootstrap), KHÔNG ghi bất kỳ file nào vào `.ai/`.
 */
export async function rebuildTaskGraphIndex(
  tasksRootOverride?: string,
  options?: { ledgerPathOverride?: string; exportDossiers?: boolean },
): Promise<{
  ok: true
  indexPath: string
  workspaceRootHash: string
  totalEntries: number
  dossiersUpdated: string[]
  entries: TaskGraphEntry[]
}> {
  const paths = resolveKnowledgePaths(tasksRootOverride, options?.ledgerPathOverride)
  const previous = readTaskGraphIndex(tasksRootOverride, options?.ledgerPathOverride)
  const prevByFolder = new Map(previous.entries.map((entry) => [entry.folderKey.toUpperCase(), entry]))
  const scannedEntries: TaskGraphEntry[] = []

  if (fs.existsSync(paths.tasksRoot)) {
    let dirEntries: fs.Dirent[] = []
    try {
      dirEntries = fs.readdirSync(paths.tasksRoot, { withFileTypes: true })
    } catch {
      dirEntries = []
    }
    for (const dirent of dirEntries) {
      if (!dirent.isDirectory()) continue
      const upper = dirent.name.trim().toUpperCase()
      if (!ISSUE_KEY_RE.test(upper)) continue
      const entry = scanSingleTaskFolder(paths.tasksRoot, upper, prevByFolder.get(upper), { markLegacyIfOld: true })
      if (entry) scannedEntries.push(entry)
    }
  }

  const indexPath = await writeWorkspaceEntries(paths, scannedEntries)

  let dossiersUpdated: string[] = []
  if (options?.exportDossiers !== false) {
    const groupKeys = new Set<string>()
    for (const entry of scannedEntries) {
      if (entry.parentKey) groupKeys.add(entry.parentKey)
      if (entry.epicKey) groupKeys.add(entry.epicKey)
    }
    dossiersUpdated = await refreshDossiersForKeys(groupKeys, scannedEntries, paths)
  }

  return {
    ok: true,
    indexPath,
    workspaceRootHash: paths.workspaceRootHash,
    totalEntries: scannedEntries.length,
    dossiersUpdated,
    entries: scannedEntries,
  }
}

/**
 * Bootstrap chỉ-đọc: nếu `<homeDir>/data/task-graph.json` chưa có bucket cho workspace hiện tại,
 * tự quét `.ai/tasks/*` (không ghi bất kỳ file nào vào `.ai/`) và lưu vào `data/task-graph.json`.
 */
export async function ensureTaskGraphBootstrapped(
  tasksRootOverride?: string,
  ledgerPathOverride?: string,
): Promise<TaskGraphIndex> {
  const paths = resolveKnowledgePaths(tasksRootOverride, ledgerPathOverride)
  const ledger = readTaskGraphLedger(paths.indexPath)
  const existingBucket = ledger.workspaces[paths.workspaceRootHash]
  if (existingBucket) {
    return {
      schemaVersion: 1,
      workspaceRootHash: paths.workspaceRootHash,
      updatedAt: existingBucket.updatedAt,
      entries: Object.values(existingBucket.entries).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    }
  }
  const rebuilt = await rebuildTaskGraphIndex(tasksRootOverride, {
    ledgerPathOverride: paths.indexPath,
    exportDossiers: false,
  })
  return {
    schemaVersion: 1,
    workspaceRootHash: rebuilt.workspaceRootHash,
    updatedAt: new Date().toISOString(),
    entries: rebuilt.entries,
  }
}

export function readHandoverMarkdown(
  folderKeyRaw: string,
  tasksRootOverride?: string,
): { folderKey: string; exists: boolean; path: string; markdown: string | null } {
  const { tasksRoot } = resolveKnowledgePaths(tasksRootOverride)
  const { folderKey, dir } = safeTaskDir(tasksRoot, folderKeyRaw)
  const handoverPath = path.join(dir, 'handover.md')
  if (!fs.existsSync(handoverPath)) {
    return { folderKey, exists: false, path: handoverPath, markdown: null }
  }
  const raw = fs.readFileSync(handoverPath, 'utf8')
  const safeMd = redactText(raw, { runtimeSecrets: collectRuntimeSecretsList(), includeEmailsAndPaths: false })
  return { folderKey, exists: true, path: handoverPath, markdown: safeMd }
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return text
  const suffix = '\n\n...(đã cắt gọn tại giới hạn ~16 KB để giữ ngữ cảnh sạch)...\n'
  const allowed = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'))
  let slice = buf.subarray(0, allowed).toString('utf8')
  slice = slice.replace(/\uFFFD+$/g, '')
  return `${slice.trimEnd()}${suffix}`
}

export function buildRelatedContextMarkdown(params: {
  folderKey: string
  selectedMatches: readonly RelatedTaskMatch[]
  otherMatches: readonly RelatedTaskMatch[]
  tasksRootOverride?: string
  relatedNotes?: readonly RelatedTaskNote[]
  handoverOverrides?: ReadonlyMap<string, string>
  specOverrides?: ReadonlyMap<string, string>
  dossierGroupKey?: string | null
  runtimeSecretsOverride?: readonly string[]
}): string {
  const runtimeSecrets = params.runtimeSecretsOverride ?? collectRuntimeSecretsList()
  const safe = (text: string) => redactText(text, { runtimeSecrets, includeEmailsAndPaths: false })
  const { tasksRoot } = resolveKnowledgePaths(params.tasksRootOverride)
  const tier1 = params.selectedMatches.slice(0, MAX_TIER1_RELATED_TASKS)
  const tier1Set = new Set(tier1.map((m) => m.entry.folderKey.toUpperCase()))
  const tier2 = params.otherMatches.filter((m) => !tier1Set.has(m.entry.folderKey.toUpperCase()))

  const lines: string[] = []
  lines.push(`# Related Context — ${params.folderKey}`)
  lines.push('')
  lines.push('> **Nguyên tắc bắt buộc:** Tài liệu trong `related-context.md` là bối cảnh lịch sử để kế thừa API/DTO/Gotchas. Mã nguồn thực tế trên nhánh Git hiện tại luôn là Source of Truth cao nhất — phải đối chiếu code thật trước khi sửa.')
  if (params.dossierGroupKey) {
    lines.push(`> **Dossier tổng hợp:** \`../../dossiers/${params.dossierGroupKey}-dossier.md\``)
  }
  lines.push('')

  if (tier1.length > 0) {
    lines.push('## Cấp 1 — Bối cảnh chi tiết (đã chọn nhúng trực tiếp)')
    lines.push('')
    for (const match of tier1) {
      const entry = match.entry
      lines.push(`### ${entry.issueKey} (${entry.folderKey}) — ${safe(entry.summary)}`)
      lines.push(`- **Điểm liên quan:** ${match.score} · **Lý do:** ${match.reasons.join(' · ') || 'Liên quan ngữ cảnh'}`)
      lines.push('')

      let handoverText = params.handoverOverrides?.get(entry.folderKey) ?? null
      let specText = params.specOverrides?.get(entry.folderKey) ?? null
      if (handoverText == null && specText == null) {
        try {
          const { dir } = safeTaskDir(tasksRoot, entry.folderKey)
          const hPath = path.join(dir, 'handover.md')
          const sPath = path.join(dir, 'spec.md')
          if (fs.existsSync(hPath)) handoverText = fs.readFileSync(hPath, 'utf8')
          else if (fs.existsSync(sPath)) specText = fs.readFileSync(sPath, 'utf8')
        } catch {
          // Bỏ qua nếu không đọc được thư mục cũ
        }
      }

      if (handoverText) {
        lines.push(`_Nguồn: \`../${entry.folderKey}/handover.md\`_`)
        lines.push('')
        lines.push(safe(handoverText.trim()))
      } else if (specText) {
        lines.push(`_Nguồn (task cũ chưa có handover): \`../${entry.folderKey}/spec.md\` (trích 1.500 ký tự đầu)_`)
        lines.push('')
        lines.push(safe(specText.trim().slice(0, MAX_LEGACY_SPEC_EXCERPT_CHARS)))
      } else {
        lines.push(`_(Chưa tìm thấy handover.md hoặc spec.md trong \`../${entry.folderKey}/\`.)_`)
      }
      lines.push('')

      const issueNotes = (params.relatedNotes ?? []).filter(
        (note) =>
          (note.linkedIssueKey ?? '').toUpperCase() === entry.issueKey.toUpperCase() &&
          (note.kind === 'debug_recipe' || note.scope === 'playbook'),
      )
      if (issueNotes.length > 0) {
        lines.push('#### Dev Notes / Playbook liên quan')
        lines.push('')
        for (const note of issueNotes.slice(0, 2)) {
          lines.push(`- **${safe(note.title)}**: ${safe(note.body.trim().slice(0, 400))}`)
        }
        lines.push('')
      }
    }
  }

  if (tier2.length > 0) {
    lines.push('## Cấp 2 — Mục lục Task liên quan khác (tham khảo khi cần)')
    lines.push('')
    lines.push('| Issue | Folder | Điểm | Lý do | Tệp tham chiếu |')
    lines.push('|-------|--------|------|-------|----------------|')
    for (const match of tier2.slice(0, 15)) {
      const entry = match.entry
      const ref = entry.hasHandover ? `../${entry.folderKey}/handover.md` : `../${entry.folderKey}/spec.md`
      lines.push(
        `| ${entry.issueKey} | \`${entry.folderKey}\` | ${match.score} | ${match.reasons.slice(0, 2).join(', ')} | \`${ref}\` |`,
      )
    }
    lines.push('')
  }

  return truncateUtf8Bytes(lines.join('\n').trimEnd() + '\n', MAX_RELATED_CONTEXT_BYTES)
}
