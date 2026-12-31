import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { getConfig, type RepoConfig } from '../config'
import { isValidBaseRef, resolveRepoBaseBranch } from '../utils/git-ref'
import { ApiError } from '../utils/http'
import {
  assertSafeTaskId,
  resolveEffectiveWorktreeBaseDir,
} from '../utils/mcp-orchestrator-config'
import { buildBranchSlug, slugify } from '../utils/slugify'
import { isProtectedBranchName } from '../utils/task-audit'

const FORBIDDEN_GIT_ACTIONS_RE =
  /(?:\bgit\s+push\b[^\n]*\b(?:main|master)\b|(?:^|[\s"'`])--force(?=$|[\s"'`])|(?:^|\s)-f(?=$|\s)|\bgit\s+branch\s+-D\b|\bmerge\s+pr\b|\bgh\s+pr\s+merge\b)/i

export type WorktreeRuntimeHints = {
  recommendedPort: 0
  demoMode: true
  isolatedHomeDir: string
  envCommandHint: string
}

export type PreparedWorktreeInfo = {
  taskId: string
  repoId: string
  repoName: string
  repoPath: string
  worktreePath: string
  branchName: string
  baseRef: string
  reused: boolean
  runtimeHints: WorktreeRuntimeHints
}

export type InspectedGitWorktree = {
  path: string
  branch: string | null
  headSha: string | null
  repoId: string
  repoName: string
  repoPath: string
  isMainWorktree: boolean
  isManaged: boolean
  taskId: string | null
  dirty: boolean
  dirtyFiles: string[]
}

export type RemoveWorktreeResult = {
  ok: true
  taskId: string
  repoId: string
  worktreePath: string
  removed: boolean
}

type GitExecResult = {
  code: number
  stdout: string
  stderr: string
}

function runGit(cwd: string, args: string[]): Promise<GitExecResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd,
        windowsHide: true,
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        shell: false,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GCM_INTERACTIVE: 'never',
        },
      },
      (error, stdout, stderr) => {
        const code = typeof error?.code === 'number' ? error.code : error ? 1 : 0
        resolve({
          code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        })
      },
    )
  })
}

export function canonicalizePath(targetPath: string): string {
  const resolved = path.resolve(targetPath)
  const suffixParts: string[] = []
  let probe = resolved

  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe)
    if (parent === probe) break
    suffixParts.unshift(path.basename(probe))
    probe = parent
  }

  let canonicalBase = probe
  if (fs.existsSync(probe)) {
    try {
      canonicalBase = fs.realpathSync.native(probe)
    } catch {
      try {
        canonicalBase = fs.realpathSync(probe)
      } catch {
        canonicalBase = probe
      }
    }
  }

  const joined = suffixParts.length > 0 ? path.join(canonicalBase, ...suffixParts) : canonicalBase
  const normalized = path.normalize(joined)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function isSameOrInsidePath(candidate: string, parentDir: string): boolean {
  const normCandidate = canonicalizePath(candidate)
  const normParent = canonicalizePath(parentDir)
  const rel = path.relative(normParent, normCandidate)
  if (rel === '') return true
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false
  return true
}

export const isPathInsideOrEqual = isSameOrInsidePath

/**
 * Rào chắn DO-031 / DO-033: cấm cứng lệnh push main, force push, merge PR hoặc git branch -D.
 */
export function assertNoForbiddenAutonomousAction(rawText: string): void {
  if (!rawText) return
  if (FORBIDDEN_GIT_ACTIONS_RE.test(rawText)) {
    throw new ApiError(
      403,
      'FORBIDDEN_AUTONOMOUS_ACTION: Lệnh tự động bị cấm (push main, force push, merge PR, git branch -D, --force).',
      { code: 'FORBIDDEN_AUTONOMOUS_ACTION' },
    )
  }
}

export function buildWorktreeBranchName(taskId: string, title?: string): string {
  const cleanTaskId = assertSafeTaskId(taskId)
  const slug = buildBranchSlug(title || '', { issueKey: cleanTaskId, maxLength: 36, maxWords: 6 })
  const fallback = slug || slugify(cleanTaskId) || cleanTaskId.toLowerCase()
  const branch = `feat/${cleanTaskId}-${fallback}`.replace(/-+/g, '-').replace(/-+$/, '')
  if (isProtectedBranchName(branch)) {
    throw new ApiError(400, `Tên nhánh sinh ra không hợp lệ: ${branch}`)
  }
  return branch
}

export function sanitizeRepoDirName(repoName: string, repoId: string): string {
  const raw = slugify(repoName || repoId) || slugify(repoId) || 'repo'
  return raw.slice(0, 60)
}

function parseWorktreePorcelain(stdout: string): Array<{
  worktreePath: string
  headSha: string | null
  branch: string | null
  bare: boolean
}> {
  const blocks = stdout.replace(/\r\n/g, '\n').trim().split(/\n{2,}/)
  const entries: Array<{
    worktreePath: string
    headSha: string | null
    branch: string | null
    bare: boolean
  }> = []

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
    let worktreePath = ''
    let headSha: string | null = null
    let branch: string | null = null
    let bare = false
    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        worktreePath = line.slice('worktree '.length).trim()
      } else if (line.startsWith('HEAD ')) {
        headSha = line.slice('HEAD '.length).trim()
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim()
        branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
      } else if (line === 'bare') {
        bare = true
      }
    }
    if (worktreePath) {
      entries.push({ worktreePath, headSha, branch, bare })
    }
  }
  return entries
}

async function resolveBaseRefForWorktree(
  repoPath: string,
  preferredBaseBranch: string,
): Promise<string> {
  const candidates: string[] = []
  if (preferredBaseBranch && isValidBaseRef(preferredBaseBranch)) {
    if (preferredBaseBranch.startsWith('origin/')) {
      candidates.push(preferredBaseBranch)
    } else {
      candidates.push(preferredBaseBranch, `origin/${preferredBaseBranch}`)
    }
  }
  candidates.push('HEAD')

  for (const ref of candidates) {
    const res = await runGit(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    if (res.code === 0) return ref
  }

  throw new ApiError(400, 'Repository chưa có commit nào để tạo git worktree.')
}

function buildRuntimeHints(worktreePath: string): WorktreeRuntimeHints {
  const isolatedHomeDir = path.join(worktreePath, '.tmp-demo-home')
  return {
    recommendedPort: 0,
    demoMode: true,
    isolatedHomeDir,
    envCommandHint: `PORT=0 DEV_ORCHESTRATOR_DEMO_MODE=true DEV_ORCHESTRATOR_HOME="${isolatedHomeDir}"`,
  }
}

export async function prepareIsolatedWorktree(input: {
  taskId: string
  title?: string
  repoId?: string
  baseRef?: string
  homeDirOverride?: string
  worktreeBaseDirOverride?: string
  reposOverride?: readonly RepoConfig[]
  defaultBaseBranchOverride?: string
}): Promise<PreparedWorktreeInfo> {
  const taskId = assertSafeTaskId(input.taskId)
  if (input.baseRef) assertNoForbiddenAutonomousAction(input.baseRef)

  const cfg = input.reposOverride ? null : getConfig()
  const repos = input.reposOverride ?? cfg!.repos
  const homeDir = path.resolve(input.homeDirOverride ?? cfg!.homeDir)
  const defaultBaseBranch = input.defaultBaseBranchOverride ?? cfg?.defaultBaseBranch ?? 'staging'

  if (repos.length === 0) {
    throw new ApiError(400, 'Chưa cấu hình repository nào trong Workspace.')
  }

  const repo = input.repoId?.trim()
    ? repos.find((r) => r.id === input.repoId!.trim())
    : repos[0]
  if (!repo) {
    throw new ApiError(404, `Không tìm thấy repository "${input.repoId}" trong cấu hình.`)
  }

  const repoPath = path.resolve(repo.path)
  if (!fs.existsSync(repoPath)) {
    throw new ApiError(400, `Thư mục repository không tồn tại: ${repoPath}`)
  }

  const topLevelRes = await runGit(repoPath, ['rev-parse', '--show-toplevel'])
  if (topLevelRes.code !== 0) {
    throw new ApiError(400, `Thư mục "${repoPath}" không phải là Git repository hợp lệ.`)
  }
  const actualRepoRoot = path.resolve(topLevelRes.stdout.trim())

  const baseDir = resolveEffectiveWorktreeBaseDir(homeDir, input.worktreeBaseDirOverride)
  const repoFolder = sanitizeRepoDirName(repo.name, repo.id)
  const targetWorktreePath = path.resolve(path.join(baseDir, repoFolder, taskId))

  // Cấm tạo worktree bên trong thư mục repo chính (cô lập tuyệt đối R-23)
  if (isSameOrInsidePath(targetWorktreePath, actualRepoRoot)) {
    throw new ApiError(
      400,
      'worktreeBaseDir không được nằm bên trong thư mục repository chính; phải đặt tại thư mục cô lập bên ngoài.',
      { code: 'WORKTREE_INSIDE_REPO_FORBIDDEN' },
    )
  }

  const preferredBase = input.baseRef?.trim() || resolveRepoBaseBranch(repo, defaultBaseBranch)
  const resolvedBaseRef = await resolveBaseRefForWorktree(actualRepoRoot, preferredBase)
  const branchName = buildWorktreeBranchName(taskId, input.title)

  // Kiểm tra danh sách worktree hiện hữu
  const listRes = await runGit(actualRepoRoot, ['worktree', 'list', '--porcelain'])
  if (listRes.code === 0) {
    const existingList = parseWorktreePorcelain(listRes.stdout)
    const matchingPath = existingList.find(
      (entry) => canonicalizePath(entry.worktreePath) === canonicalizePath(targetWorktreePath),
    )
    if (matchingPath) {
      return {
        taskId,
        repoId: repo.id,
        repoName: repo.name,
        repoPath: actualRepoRoot,
        worktreePath: path.resolve(matchingPath.worktreePath),
        branchName: matchingPath.branch || branchName,
        baseRef: resolvedBaseRef,
        reused: true,
        runtimeHints: buildRuntimeHints(path.resolve(matchingPath.worktreePath)),
      }
    }
  }

  if (fs.existsSync(targetWorktreePath)) {
    const items = fs.readdirSync(targetWorktreePath)
    if (items.length > 0) {
      throw new ApiError(
        409,
        `Thư mục đích "${targetWorktreePath}" đã tồn tại và không trống (chưa được Git đăng ký làm worktree).`,
      )
    }
  }

  fs.mkdirSync(path.dirname(targetWorktreePath), { recursive: true })

  // Kiểm tra nhánh đã tồn tại ở local chưa (tuyệt đối không dùng --force / -B)
  const branchCheck = await runGit(actualRepoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`])
  const worktreeArgs =
    branchCheck.code === 0
      ? ['worktree', 'add', targetWorktreePath, branchName]
      : ['worktree', 'add', '-b', branchName, targetWorktreePath, resolvedBaseRef]

  const addRes = await runGit(actualRepoRoot, worktreeArgs)
  if (addRes.code !== 0) {
    throw new ApiError(
      500,
      `Không thể tạo git worktree cô lập cho ${taskId}: ${addRes.stderr.trim() || addRes.stdout.trim() || 'git error'}`,
    )
  }

  return {
    taskId,
    repoId: repo.id,
    repoName: repo.name,
    repoPath: actualRepoRoot,
    worktreePath: targetWorktreePath,
    branchName,
    baseRef: resolvedBaseRef,
    reused: false,
    runtimeHints: buildRuntimeHints(targetWorktreePath),
  }
}

export async function listManagedWorktrees(input?: {
  homeDirOverride?: string
  worktreeBaseDirOverride?: string
  reposOverride?: readonly RepoConfig[]
}): Promise<InspectedGitWorktree[]> {
  const cfg = input?.reposOverride ? null : getConfig()
  const repos = input?.reposOverride ?? cfg!.repos
  const homeDir = path.resolve(input?.homeDirOverride ?? cfg!.homeDir)
  const baseDir = resolveEffectiveWorktreeBaseDir(homeDir, input?.worktreeBaseDirOverride)

  const results: InspectedGitWorktree[] = []
  for (const repo of repos) {
    const repoPath = path.resolve(repo.path)
    if (!fs.existsSync(repoPath)) continue

    const topRes = await runGit(repoPath, ['rev-parse', '--show-toplevel'])
    if (topRes.code !== 0) continue
    const actualRoot = path.resolve(topRes.stdout.trim())

    const listRes = await runGit(actualRoot, ['worktree', 'list', '--porcelain'])
    if (listRes.code !== 0) continue

    const parsed = parseWorktreePorcelain(listRes.stdout)
    for (const entry of parsed) {
      const wtAbs = path.resolve(entry.worktreePath)
      const isMain = canonicalizePath(wtAbs) === canonicalizePath(actualRoot)
      const isManaged = !isMain && isSameOrInsidePath(wtAbs, baseDir)
      if (!isManaged) continue

      let dirtyFiles: string[] = []
      if (fs.existsSync(wtAbs)) {
        const statusRes = await runGit(wtAbs, ['status', '--porcelain'])
        if (statusRes.code === 0) {
          dirtyFiles = statusRes.stdout
            .replace(/\r\n/g, '\n')
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
        }
      }

      const inferredTaskId = path.basename(wtAbs).toUpperCase()
      results.push({
        path: wtAbs,
        branch: entry.branch,
        headSha: entry.headSha,
        repoId: repo.id,
        repoName: repo.name,
        repoPath: actualRoot,
        isMainWorktree: isMain,
        isManaged,
        taskId: /^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(inferredTaskId) ? inferredTaskId : null,
        dirty: dirtyFiles.length > 0,
        dirtyFiles: dirtyFiles.slice(0, 20),
      })
    }
  }
  return results
}

export async function removeCleanWorktree(input: {
  taskId: string
  repoId?: string
  homeDirOverride?: string
  worktreeBaseDirOverride?: string
  reposOverride?: readonly RepoConfig[]
}): Promise<RemoveWorktreeResult> {
  const taskId = assertSafeTaskId(input.taskId)
  const cfg = input.reposOverride ? null : getConfig()
  const repos = input.reposOverride ?? cfg!.repos
  const homeDir = path.resolve(input.homeDirOverride ?? cfg!.homeDir)
  const baseDir = resolveEffectiveWorktreeBaseDir(homeDir, input.worktreeBaseDirOverride)

  const repo = input.repoId?.trim()
    ? repos.find((r) => r.id === input.repoId!.trim())
    : repos[0]
  if (!repo) {
    throw new ApiError(404, `Không tìm thấy repository "${input.repoId ?? ''}".`)
  }

  const repoPath = path.resolve(repo.path)
  const topRes = await runGit(repoPath, ['rev-parse', '--show-toplevel'])
  if (topRes.code !== 0) {
    throw new ApiError(400, `Thư mục "${repoPath}" không phải Git repository hợp lệ.`)
  }
  const actualRoot = path.resolve(topRes.stdout.trim())

  const repoFolder = sanitizeRepoDirName(repo.name, repo.id)
  const targetWorktreePath = path.resolve(path.join(baseDir, repoFolder, taskId))

  if (isSameOrInsidePath(targetWorktreePath, actualRoot)) {
    throw new ApiError(403, 'Từ chối xóa worktree nằm trong hoặc trùng với repository chính.')
  }

  if (!fs.existsSync(targetWorktreePath)) {
    await runGit(actualRoot, ['worktree', 'prune'])
    return {
      ok: true,
      taskId,
      repoId: repo.id,
      worktreePath: targetWorktreePath,
      removed: false,
    }
  }

  // Kiểm tra dirty state trước khi xóa — CẤM TUYỆT ĐỐI `--force`
  const statusRes = await runGit(targetWorktreePath, ['status', '--porcelain'])
  if (statusRes.code !== 0) {
    throw new ApiError(400, `Không thể kiểm tra trạng thái Git của worktree "${targetWorktreePath}".`)
  }
  const dirtyFiles = statusRes.stdout
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (dirtyFiles.length > 0) {
    throw new ApiError(
      409,
      `WORKTREE_DIRTY: Worktree còn ${dirtyFiles.length} file chưa commit/stash; từ chối xóa để bảo vệ code (không dùng --force).`,
      { code: 'WORKTREE_DIRTY', dirtyFiles: dirtyFiles.slice(0, 10) },
    )
  }

  // Chỉ gọi `git worktree remove <path>` — KHÔNG BAO GIỜ truyền `--force`
  const rmRes = await runGit(actualRoot, ['worktree', 'remove', targetWorktreePath])
  if (rmRes.code !== 0) {
    throw new ApiError(
      409,
      `Không thể xóa worktree sạch: ${rmRes.stderr.trim() || rmRes.stdout.trim() || 'git worktree remove thất bại'}`,
    )
  }

  return {
    ok: true,
    taskId,
    repoId: repo.id,
    worktreePath: targetWorktreePath,
    removed: true,
  }
}
