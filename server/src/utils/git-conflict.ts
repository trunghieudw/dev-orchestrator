export type ConflictStatus =
  | 'clean'
  | 'auto_mergeable'
  | 'dirty_risk'
  | 'push_diverged'
  | 'conflict'

export type RecentFileCommit = {
  hash: string
  author: string
  relativeTime: string
  subject: string
}

export type ConflictFileDetail = {
  path: string
  conflictType: string
  detail: string | null
  source: 'target' | 'upstream' | 'dirty_overlap'
  recentAuthors: RecentFileCommit[]
}

export type SuggestedGitCommand = {
  label: string
  command: string
  note: string
}

export type RepoBranchScopeInfo = {
  commitsToTarget: number
  filesToTargetCount: number
  filesToTarget: string[]
  stagingAheadOfDevelop: number
  leakWarning: string | null
}

export type RepoConflictCheckResult = {
  repoId: string
  repoName: string
  exists: boolean
  currentBranch: string | null
  targetBranch: string
  upstreamBranch: string | null
  hasUpstream: boolean
  isDirty: boolean
  dirtyFileCount: number
  behindTarget: number
  aheadTarget: number
  behindUpstream: number
  aheadUpstream: number
  status: ConflictStatus
  conflictFiles: ConflictFileDetail[]
  upstreamConflictFiles: ConflictFileDetail[]
  dirtyOverlapFiles: ConflictFileDetail[]
  branchScope?: RepoBranchScopeInfo | null
  suggestedCommands: SuggestedGitCommand[]
  fetchWarning: string | null
  error: string | null
  checkedAt: string
}

export type ConflictCheckSummary = {
  clean: number
  autoMergeable: number
  dirtyRisk: number
  pushDiverged: number
  conflict: number
}

export type ConflictCheckResponse = {
  checkedAt: string
  targetBranch: string
  summary: ConflictCheckSummary
  repos: RepoConflictCheckResult[]
}

export type ParsedConflictFile = {
  path: string
  conflictType: string
  detail: string | null
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1)
    const bytes: number[] = []
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i]!
      if (ch === '\\' && i + 1 < inner.length) {
        const octalCandidate = inner.slice(i + 1, i + 4)
        if (/^[0-3][0-7]{2}$/.test(octalCandidate)) {
          bytes.push(Number.parseInt(octalCandidate, 8))
          i += 3
          continue
        }
        const next = inner[i + 1]!
        const escapeMap: Record<string, number> = {
          '"': 0x22,
          '\\': 0x5c,
          t: 0x09,
          n: 0x0a,
          r: 0x0d,
          b: 0x08,
          f: 0x0c,
          a: 0x07,
          v: 0x0b,
        }
        if (next in escapeMap) {
          bytes.push(escapeMap[next]!)
          i += 1
          continue
        }
      }
      const cp = inner.codePointAt(i)
      if (cp !== undefined) {
        const charStr = String.fromCodePoint(cp)
        for (const byte of Buffer.from(charStr, 'utf8')) {
          bytes.push(byte)
        }
        if (cp > 0xffff) i += 1
      }
    }
    return Buffer.from(bytes).toString('utf8')
  }
  return trimmed
}

export function normalizeRepoPath(filePath: string): string {
  return unquoteGitPath(filePath).replace(/\\/g, '/').replace(/^\.\//, '')
}

export function parseAheadBehind(stdout: string): { behind: number; ahead: number } {
  const parts = stdout.trim().split(/\s+/).filter(Boolean)
  if (parts.length < 2) return { behind: 0, ahead: 0 }
  const behind = Math.max(0, Number.parseInt(parts[0] ?? '0', 10) || 0)
  const ahead = Math.max(0, Number.parseInt(parts[1] ?? '0', 10) || 0)
  return { behind, ahead }
}

const OID_LINE_RE = /^[0-9a-f]{40}$/i

export function parseMergeTreeOutput(
  stdout: string,
  exitCode: number,
): { hasConflicts: boolean; files: ParsedConflictFile[] } {
  if (exitCode === 0) {
    return { hasConflicts: false, files: [] }
  }

  const lines = stdout.split(/\r?\n/)
  const orderedPaths: string[] = []
  const byPath = new Map<string, ParsedConflictFile>()

  const addPath = (rawPath: string, conflictType = 'content', detail: string | null = null) => {
    const clean = normalizeRepoPath(rawPath)
    if (!clean) return
    const existing = byPath.get(clean)
    if (!existing) {
      orderedPaths.push(clean)
      byPath.set(clean, { path: clean, conflictType, detail })
      return
    }
    if (existing.conflictType === 'content' && conflictType !== 'content') {
      existing.conflictType = conflictType
    }
    if (!existing.detail && detail) {
      existing.detail = detail
    }
  }

  // Block 1: OID line followed by conflicted file paths until first blank line.
  let idx = 0
  while (idx < lines.length && !lines[idx]?.trim()) idx += 1
  if (idx < lines.length && OID_LINE_RE.test(lines[idx]!.trim())) {
    idx += 1
  }
  while (idx < lines.length) {
    const raw = lines[idx] ?? ''
    if (!raw.trim()) {
      idx += 1
      break
    }
    if (raw.startsWith('CONFLICT (') || raw.startsWith('Auto-merging ')) {
      break
    }
    addPath(raw)
    idx += 1
  }

  // Block 2: CONFLICT (<type>): ... informational messages.
  for (; idx < lines.length; idx += 1) {
    const line = (lines[idx] ?? '').trim()
    if (!line.startsWith('CONFLICT (')) continue
    const match = /^CONFLICT \(([^)]+)\):\s*(.+)$/.exec(line)
    if (!match) continue
    const conflictType = (match[1] ?? 'content').trim()
    const detail = (match[2] ?? '').trim()

    let matchedExisting = false
    for (const knownPath of orderedPaths) {
      if (detail.includes(knownPath)) {
        const entry = byPath.get(knownPath)
        if (entry) {
          entry.conflictType = conflictType
          entry.detail = detail
          matchedExisting = true
        }
      }
    }
    if (matchedExisting) continue

    const mergeIn = /Merge conflict in (.+)$/i.exec(detail)
    if (mergeIn?.[1]) {
      addPath(mergeIn[1], conflictType, detail)
      continue
    }
    const binaryIn = /Cannot merge binary files:\s*(.+?)(?:\s+\(|$)/i.exec(detail)
    if (binaryIn?.[1]) {
      addPath(binaryIn[1], conflictType, detail)
      continue
    }
    const leadingFile = /^("[^"]+"|\S+)\s+(?:deleted|modified|renamed|added)\b/i.exec(detail)
    if (leadingFile?.[1]) {
      addPath(leadingFile[1], conflictType, detail)
    }
  }

  const files = orderedPaths.map((filePath) => byPath.get(filePath)!).filter(Boolean)
  return { hasConflicts: exitCode === 1 || files.length > 0, files }
}

export function parseLegacyMergeTreeOutput(stdout: string): { hasConflicts: boolean; files: ParsedConflictFile[] } {
  const lines = stdout.split(/\r?\n/)
  const byPath = new Map<string, ParsedConflictFile>()

  let currentHeader = ''
  let currentPath: string | null = null
  let blockHasConflictMarker = false

  const flush = () => {
    if (!currentHeader || !currentPath) return
    const lowerHeader = currentHeader.toLowerCase()
    const isTrackedHeader =
      lowerHeader.startsWith('changed in both') ||
      lowerHeader.startsWith('added in both') ||
      lowerHeader.startsWith('removed in')
    if (!isTrackedHeader || !blockHasConflictMarker) return

    const clean = normalizeRepoPath(currentPath)
    if (!clean || byPath.has(clean)) return
    const conflictType = lowerHeader.startsWith('removed in')
      ? 'modify/delete'
      : lowerHeader.startsWith('added in both')
        ? 'add/add'
        : 'content'
    byPath.set(clean, { path: clean, conflictType, detail: currentHeader })
  }

  for (const raw of lines) {
    if (raw && !/^\s/.test(raw) && !raw.startsWith('@@') && !raw.startsWith('+') && !raw.startsWith('-')) {
      flush()
      currentHeader = raw.trim()
      currentPath = null
      blockHasConflictMarker = false
      continue
    }
    if (raw.includes('<<<<<<<')) {
      blockHasConflictMarker = true
    }
    if (!currentPath) {
      const fileMatch = /^\s+(?:base|our|their|result)\s+\d+\s+[0-9a-f]+\s+(.+)$/i.exec(raw)
      if (fileMatch?.[1]) {
        currentPath = fileMatch[1].trim()
      }
    }
  }
  flush()

  const files = [...byPath.values()]
  return { hasConflicts: files.length > 0, files }
}

function splitPorcelainRename(rawPayload: string): string {
  // Handle both unquoted `old -> new` and quoted `"old name" -> "new name"`.
  const quotedRename = /^"(?:[^"\\]|\\.)*"\s+->\s+("(?:[^"\\]|\\.)*"|.+)$/.exec(rawPayload)
  if (quotedRename?.[1]) {
    return quotedRename[1]
  }
  const arrowIndex = rawPayload.indexOf(' -> ')
  if (arrowIndex >= 0) {
    return rawPayload.slice(arrowIndex + 4)
  }
  return rawPayload
}

export function parsePorcelainPaths(stdout: string): string[] {
  const seen = new Set<string>()
  const paths: string[] = []
  for (const line of stdout.split(/\r?\n/)) {
    if (line.length < 4 || !line.trim()) continue
    const statusCode = line.slice(0, 2)
    const payload = line.slice(3).trim()
    if (!payload) continue
    const resolved = /[RC]/.test(statusCode) ? splitPorcelainRename(payload) : payload
    const normalized = normalizeRepoPath(resolved)
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    paths.push(normalized)
  }
  return paths
}

export function findDirtyOverlap(
  dirtyFiles: readonly string[],
  targetChangedFiles: readonly string[],
): string[] {
  const targetSet = new Set(targetChangedFiles.map(normalizeRepoPath).filter(Boolean))
  const seen = new Set<string>()
  const overlap: string[] = []
  for (const file of dirtyFiles) {
    const clean = normalizeRepoPath(file)
    if (!clean || !targetSet.has(clean) || seen.has(clean)) continue
    seen.add(clean)
    overlap.push(clean)
  }
  return overlap
}

export function parseRecentAuthors(stdout: string): RecentFileCommit[] {
  const entries: RecentFileCommit[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const first = trimmed.indexOf('|')
    const second = first >= 0 ? trimmed.indexOf('|', first + 1) : -1
    const third = second >= 0 ? trimmed.indexOf('|', second + 1) : -1
    if (first <= 0 || second < 0 || third < 0) continue
    const hash = trimmed.slice(0, first).trim()
    const author = trimmed.slice(first + 1, second).trim()
    const relativeTime = trimmed.slice(second + 1, third).trim()
    const subject = trimmed.slice(third + 1).trim()
    if (!hash) continue
    entries.push({ hash, author, relativeTime, subject })
  }
  return entries
}

export function classifyRepoConflict(input: {
  targetConflictFiles: readonly unknown[]
  upstreamConflictFiles: readonly unknown[]
  behindUpstream: number
  dirtyOverlapFiles: readonly unknown[]
  behindTarget: number
}): ConflictStatus {
  if (input.targetConflictFiles.length > 0 || input.upstreamConflictFiles.length > 0) {
    return 'conflict'
  }
  if (input.behindUpstream > 0) {
    return 'push_diverged'
  }
  if (input.dirtyOverlapFiles.length > 0) {
    return 'dirty_risk'
  }
  if (input.behindTarget > 0) {
    return 'auto_mergeable'
  }
  return 'clean'
}

export function buildSuggestedCommands(
  repoResult: Pick<
    RepoConflictCheckResult,
    | 'status'
    | 'currentBranch'
    | 'behindTarget'
    | 'aheadTarget'
    | 'behindUpstream'
    | 'isDirty'
    | 'upstreamConflictFiles'
    | 'conflictFiles'
    | 'branchScope'
  >,
  targetBranch: string,
): SuggestedGitCommand[] {
  const commands: SuggestedGitCommand[] = []
  const target = targetBranch.trim() || 'origin/staging'
  const branch = repoResult.currentBranch?.trim()

  if (repoResult.branchScope?.leakWarning && branch) {
    commands.push({
      label: 'Tách nhánh sạch từ origin/develop + cherry-pick đúng commit của bạn',
      command: `git fetch origin && git checkout -b ${branch}-dev origin/develop && git cherry-pick <commit-hash>`,
      note: 'Tránh kéo theo commit/file thừa từ staging khi tạo MR vào origin/develop.',
    })
  }

  if (repoResult.behindUpstream > 0 || repoResult.upstreamConflictFiles.length > 0) {
    commands.push({
      label: 'Pull --rebase từ nhánh remote',
      command: 'git pull --rebase',
      note: 'Cập nhật commit mới từ nhánh remote cùng tên trước khi push.',
    })
  }

  if (repoResult.status === 'dirty_risk' && repoResult.isDirty) {
    commands.push({
      label: 'Cất tạm file đang sửa rồi merge',
      command: `git stash push -u -m "pre-sync" && git fetch origin && git merge ${target} && git stash pop`,
      note: 'Hoặc dùng nút “Tạm cất WIP” trên Dev Orchestrator để lưu an toàn.',
    })
  }

  if (repoResult.behindTarget > 0 || repoResult.conflictFiles.length > 0) {
    commands.push({
      label: `Merge ${target}`,
      command: `git fetch origin && git merge ${target}`,
      note: `An toàn, giữ nguyên lịch sử commit và xử lý conflict trực tiếp với ${target}.`,
    })
    commands.push({
      label: `Rebase lên ${target}`,
      command: `git fetch origin && git rebase ${target}`,
      note: 'Tạo lịch sử tuyến tính sạch hơn (nhớ force-with-lease nếu nhánh đã push).',
    })
  }

  const protectedBranches = new Set(['staging', 'develop', 'main', 'master', 'head'])
  if (branch && !protectedBranches.has(branch.toLowerCase()) && repoResult.aheadTarget > 0) {
    commands.push({
      label: 'Push đúng nhánh feature/bugfix để tạo MR',
      command: `git push -u origin ${branch}`,
      note: `Push nhánh hiện tại lên origin rồi tạo MR vào ${target} (không push trực tiếp vào protected branch).`,
    })
  }

  return commands
}
