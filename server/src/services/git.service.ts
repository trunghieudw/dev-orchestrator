import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { getConfig, ISSUE_KEY_RE, normalizeIssueKey, type RepoConfig } from '../config'
import { buildSuggestedComment } from '../utils/commit-comment'
import {
  buildSuggestedCommands,
  classifyRepoConflict,
  findDirtyOverlap,
  parseAheadBehind,
  parseLegacyMergeTreeOutput,
  parseMergeTreeOutput,
  parsePorcelainPaths,
  parseRecentAuthors,
  type ConflictCheckResponse,
  type ConflictCheckSummary,
  type ConflictFileDetail,
  type ParsedConflictFile,
  type RecentFileCommit,
  type RepoBranchScopeInfo,
  type RepoConflictCheckResult,
} from '../utils/git-conflict'
import { BASE_REF_ERROR, isValidBaseRef, parseRemoteBranchList, resolveRepoBaseBranch } from '../utils/git-ref'
import { ApiError } from '../utils/http'
import { analyzeQaHandoff, parseGitNumstat, type NumstatFile, type QaHandoffReport, type RepoDiffInput } from '../utils/qa-handoff'
import type { QaApiTestEvidence } from '../utils/api-test'
import { isProtectedBranchName } from '../utils/task-audit'

export const BRANCH_NAME_RE = /^(feat|fix|feature|bugfix|hotfix)\/[A-Z0-9]+-\d+-[a-z0-9-]+(?:-(develop|v2))?$/

export function isValidBranchName(name: string): boolean {
  return BRANCH_NAME_RE.test(name)
}

export type GitLogLine = {
  cmd: string
  stdout: string
  stderr: string
  code: number
}

export type RepoInspection = {
  id: string
  name: string
  path: string
  exists: boolean
  branch: string | null
  dirty: boolean
  dirtyFiles: string[]
  /** Nhánh gốc dùng để tính `behindBaseCount` (nhánh riêng của repo hoặc `defaultBaseBranch`). */
  baseBranch: string
  behindBaseCount: number
  aheadCount: number
  hasUpstream: boolean
  message: string | null
}

export type BranchResult = {
  repoId: string
  repoName: string
  path: string
  branchName: string
  status: 'created' | 'switched_existing' | 'blocked_dirty' | 'invalid_branch' | 'error'
  message: string
  dirtyFiles: string[]
  log: GitLogLine[]
}

type ExecResult = GitLogLine

function formatCmd(args: string[]): string {
  return ['git', ...args]
    .map((part) => (part.includes(' ') ? JSON.stringify(part) : part))
    .join(' ')
}

function runGit(repoPath: string, args: string[], extraEnv?: Record<string, string>): Promise<ExecResult> {
  const cmd = formatCmd(args)
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd: repoPath,
        windowsHide: true,
        timeout: 120000,
        maxBuffer: 10 * 1024 * 1024,
        encoding: 'utf8',
        shell: false,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GCM_INTERACTIVE: 'never',
          ...extraEnv,
        },
      },
      (error, stdout, stderr) => {
        const exitCode = typeof error?.code === 'number' ? error.code : error ? 1 : 0
        resolve({
          cmd,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          code: exitCode,
        })
      },
    )
  })
}

/**
 * Trả về ref thật sự tồn tại để dùng làm nhánh gốc, hoặc `null`.
 * Thử đúng tên người dùng nhập trước. Tên không có tiền tố `origin/` (vd: `develop`) mà không có nhánh local
 * thì thử tiếp `origin/<tên>`, vì `git checkout -b <task> develop` không tự hiểu thành `origin/develop`.
 */
async function resolveExistingBaseRef(repoPath: string, baseBranch: string, log?: GitLogLine[]): Promise<string | null> {
  const candidates = baseBranch.startsWith('origin/') ? [baseBranch] : [baseBranch, `origin/${baseBranch}`]
  for (const ref of candidates) {
    const check = await runGit(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    log?.push(check)
    if (check.code === 0) return ref
  }
  return null
}

async function inspectOne(repo: RepoConfig, defaultBaseBranch: string): Promise<RepoInspection> {
  const configuredBase = resolveRepoBaseBranch(repo, defaultBaseBranch)
  let baseBranch = configuredBase
  const gitDir = path.join(repo.path, '.git')
  if (!fs.existsSync(repo.path) || !fs.existsSync(gitDir)) {
    return {
      id: repo.id,
      name: repo.name,
      path: repo.path,
      exists: false,
      branch: null,
      dirty: false,
      dirtyFiles: [],
      baseBranch,
      behindBaseCount: 0,
      aheadCount: 0,
      hasUpstream: false,
      message: 'Không thấy thư mục git của repo',
    }
  }
  const branch = await runGit(repo.path, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const status = await runGit(repo.path, ['status', '--porcelain'])
  if (branch.code !== 0 || status.code !== 0) {
    return {
      id: repo.id,
      name: repo.name,
      path: repo.path,
      exists: true,
      branch: branch.stdout.trim() || null,
      dirty: false,
      dirtyFiles: [],
      baseBranch,
      behindBaseCount: 0,
      aheadCount: 0,
      hasUpstream: false,
      message: (status.stderr || branch.stderr || 'git status thất bại').trim(),
    }
  }
  baseBranch = (await resolveExistingBaseRef(repo.path, configuredBase)) ?? configuredBase
  const behind = await runGit(repo.path, ['rev-list', '--count', `HEAD..${baseBranch}`])
  const behindCount = behind.code === 0 ? Math.max(0, Number.parseInt(behind.stdout.trim(), 10) || 0) : 0
  const upstream = await runGit(repo.path, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  const hasUpstream = upstream.code === 0 && Boolean(upstream.stdout.trim())
  const aheadTarget = hasUpstream ? '@{u}..HEAD' : `${baseBranch}..HEAD`
  const ahead = await runGit(repo.path, ['rev-list', '--count', aheadTarget])
  const aheadCount = ahead.code === 0 ? Math.max(0, Number.parseInt(ahead.stdout.trim(), 10) || 0) : 0
  const dirtyFiles = status.stdout.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean)
  return {
    id: repo.id,
    name: repo.name,
    path: repo.path,
    exists: true,
    branch: branch.stdout.trim() || null,
    dirty: dirtyFiles.length > 0,
    dirtyFiles,
    baseBranch,
    behindBaseCount: behindCount,
    aheadCount,
    hasUpstream,
    message: null,
  }
}

export type RepoPathValidation = {
  path: string
  exists: boolean
  isGitRepo: boolean
  currentBranch: string | null
  /** Nhánh `origin/*` đã có trên máy (không fetch), để gợi ý chọn nhánh gốc. */
  remoteBranches: string[]
  message: string | null
}

/**
 * Liệt kê nhánh remote-tracking `origin/*` đã có cục bộ, mới cập nhật trước, nhánh gốc phổ biến lên đầu.
 * Chỉ đọc, không chạy `git fetch`; repo không tồn tại hoặc lỗi git thì trả mảng rỗng.
 */
export async function listRemoteBranches(repoPath: string): Promise<string[]> {
  if (!repoPath || !fs.existsSync(path.join(repoPath, '.git'))) return []
  const result = await runGit(repoPath, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname:short)',
    'refs/remotes/origin',
  ])
  return result.code === 0 ? parseRemoteBranchList(result.stdout) : []
}

export async function validateRepoPath(inputPath: string): Promise<RepoPathValidation> {
  const trimmed = inputPath.trim()
  if (!trimmed) {
    return { path: '', exists: false, isGitRepo: false, currentBranch: null, remoteBranches: [], message: 'Đường dẫn repo trống' }
  }
  let isDir = false
  try {
    isDir = fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) {
    return { path: trimmed, exists: false, isGitRepo: false, currentBranch: null, remoteBranches: [], message: 'Thư mục không tồn tại' }
  }
  if (!fs.existsSync(path.join(trimmed, '.git'))) {
    return { path: trimmed, exists: true, isGitRepo: false, currentBranch: null, remoteBranches: [], message: 'Không thấy thư mục .git' }
  }
  const branch = await runGit(trimmed, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch.code !== 0) {
    return {
      path: trimmed,
      exists: true,
      isGitRepo: false,
      currentBranch: null,
      remoteBranches: [],
      message: (branch.stderr || 'Không đọc được nhánh Git').trim(),
    }
  }
  return {
    path: trimmed,
    exists: true,
    isGitRepo: true,
    currentBranch: branch.stdout.trim() || null,
    remoteBranches: await listRemoteBranches(trimmed),
    message: null,
  }
}

export async function inspectRepos(): Promise<RepoInspection[]> {
  const config = getConfig()
  const results: RepoInspection[] = []
  for (const repo of config.repos) {
    try {
      results.push(await inspectOne(repo, config.defaultBaseBranch))
    } catch (error) {
      results.push({
        id: repo.id,
        name: repo.name,
        path: repo.path,
        exists: false,
        branch: null,
        dirty: false,
        dirtyFiles: [],
        baseBranch: resolveRepoBaseBranch(repo, config.defaultBaseBranch),
        behindBaseCount: 0,
        aheadCount: 0,
        hasUpstream: false,
        message: error instanceof Error ? error.message : 'Không kiểm tra được repo',
      })
    }
  }
  return results
}

export type BranchRequest = {
  repoId: string
  branchName: string
  allowDirty?: boolean
  /** Nhánh gốc chọn riêng cho lần checkout này; bỏ trống thì dùng nhánh gốc của repo. */
  baseBranch?: string
}

export async function createBranches(items: BranchRequest[]): Promise<BranchResult[]> {
  const config = getConfig()
  const results: BranchResult[] = []

  for (const item of items) {
    const repo = config.repos.find((entry) => entry.id === item.repoId)
    const branchName = item.branchName.trim()
    if (!repo) {
      results.push({
        repoId: item.repoId,
        repoName: item.repoId,
        path: '',
        branchName,
        status: 'error',
        message: `Repo "${item.repoId}" không có trong workspace.config.json`,
        dirtyFiles: [],
        log: [],
      })
      continue
    }

    if (!isValidBranchName(branchName)) {
      results.push({
        repoId: repo.id,
        repoName: repo.name,
        path: repo.path,
        branchName,
        status: 'invalid_branch',
        message: 'Tên nhánh không khớp ^(feat|fix|feature|bugfix|hotfix)/[A-Z0-9]+-\\d+-[a-z0-9-]+(?:-(develop|v2))?$',
        dirtyFiles: [],
        log: [],
      })
      continue
    }

    const baseBranch = item.baseBranch?.trim() || resolveRepoBaseBranch(repo, config.defaultBaseBranch)
    if (!isValidBaseRef(baseBranch)) {
      results.push({
        repoId: repo.id,
        repoName: repo.name,
        path: repo.path,
        branchName,
        status: 'error',
        message: `${BASE_REF_ERROR}: ${baseBranch.slice(0, 80)}`,
        dirtyFiles: [],
        log: [],
      })
      continue
    }

    if (!fs.existsSync(path.join(repo.path, '.git'))) {
      results.push({
        repoId: repo.id,
        repoName: repo.name,
        path: repo.path,
        branchName,
        status: 'error',
        message: 'Không thấy .git trong repo. Không checkout.',
        dirtyFiles: [],
        log: [],
      })
      continue
    }

    const log: GitLogLine[] = []
    const status = await runGit(repo.path, ['status', '--porcelain'])
    log.push(status)
    const dirtyFiles = status.stdout.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean)
    if (status.code !== 0) {
      results.push({
        repoId: repo.id,
        repoName: repo.name,
        path: repo.path,
        branchName,
        status: 'error',
        message: status.stderr.trim() || 'git status thất bại',
        dirtyFiles,
        log,
      })
      continue
    }

    if (dirtyFiles.length > 0 && item.allowDirty !== true) {
      results.push({
        repoId: repo.id,
        repoName: repo.name,
        path: repo.path,
        branchName,
        status: 'blocked_dirty',
        message: 'Working tree đang bẩn. Không checkout, không stash, không discard.',
        dirtyFiles,
        log,
      })
      continue
    }

    const fetchResult = await runGit(repo.path, ['fetch', 'origin'])
    log.push(fetchResult)
    if (fetchResult.code !== 0) {
      results.push({
        repoId: repo.id,
        repoName: repo.name,
        path: repo.path,
        branchName,
        status: 'error',
        message: fetchResult.stderr.trim() || 'git fetch origin thất bại',
        dirtyFiles,
        log,
      })
      continue
    }

    const verify = await runGit(repo.path, ['rev-parse', '--verify', `refs/heads/${branchName}`])
    log.push(verify)
    const missing =
      verify.code !== 0 &&
      /Needed a single revision|unknown revision|ambiguous argument|bad revision/i.test(`${verify.stderr}\n${verify.stdout}`)

    if (verify.code === 0) {
      const checkout = await runGit(repo.path, ['checkout', branchName])
      log.push(checkout)
      results.push({
        repoId: repo.id,
        repoName: repo.name,
        path: repo.path,
        branchName,
        status: checkout.code === 0 ? 'switched_existing' : 'error',
        message: checkout.code === 0 ? `Đã chuyển sang nhánh có sẵn ${branchName}` : checkout.stderr.trim() || 'git checkout thất bại',
        dirtyFiles,
        log,
      })
      continue
    }

    if (!missing) {
      results.push({
        repoId: repo.id,
        repoName: repo.name,
        path: repo.path,
        branchName,
        status: 'error',
        message: verify.stderr.trim() || 'Không kiểm tra được nhánh local',
        dirtyFiles,
        log,
      })
      continue
    }

    // Báo rõ khi nhánh gốc không tồn tại (sau fetch) thay vì để lộ lỗi khó hiểu của git checkout.
    const baseRef = await resolveExistingBaseRef(repo.path, baseBranch, log)
    if (!baseRef) {
      results.push({
        repoId: repo.id,
        repoName: repo.name,
        path: repo.path,
        branchName,
        status: 'error',
        message: `Không thấy nhánh gốc ${baseBranch} sau git fetch origin. Chọn nhánh gốc khác cho repo này.`,
        dirtyFiles,
        log,
      })
      continue
    }

    const create = await runGit(repo.path, ['checkout', '-b', branchName, baseRef])
    log.push(create)
    results.push({
      repoId: repo.id,
      repoName: repo.name,
      path: repo.path,
      branchName,
      status: create.code === 0 ? 'created' : 'error',
      message:
        create.code === 0
          ? `Đã tạo ${branchName} từ ${baseRef}`
          : create.stderr.trim() || 'git checkout -b thất bại',
      dirtyFiles,
      log,
    })
  }

  return results
}

export type TaskCommit = {
  hash: string
  date: string
  subject: string
}

export type RepoTaskCommits = {
  repoId: string
  repoName: string
  branch: string | null
  via: 'branch' | 'grep' | 'none'
  commits: TaskCommit[]
  error: string | null
  /** Nhánh dùng để lọc commit riêng của task (hiện là nhánh gốc chung `defaultBaseBranch`). */
  baseBranch: string
}

const LOG_FORMAT = ['--pretty=format:%h|%ad|%s', '--date=iso']

export function parseGitLog(stdout: string): TaskCommit[] {
  const commits: TaskCommit[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const first = trimmed.indexOf('|')
    const second = first >= 0 ? trimmed.indexOf('|', first + 1) : -1
    if (first <= 0 || second < 0) continue
    commits.push({
      hash: trimmed.slice(0, first).trim(),
      date: trimmed.slice(first + 1, second).trim(),
      subject: trimmed.slice(second + 1).trim(),
    })
  }
  return commits
}

function isSafeBranchName(name: string): boolean {
  if (!name || name.startsWith('-') || name.includes('..') || name.includes('@{')) return false
  if (/[\0\r\n\t ]/.test(name)) return false
  return /^[\w./-]+$/.test(name)
}

function branchMatchesKey(branch: string, taskKey: string): boolean {
  const escaped = taskKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^A-Z0-9])${escaped}(?!\\d)`, 'i').test(branch)
}

function parseBranchList(stdout: string): string[] {
  const names: string[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.replace(/^[*+]\s+/, '').trim()
    if (!trimmed || trimmed.includes('->') || !isSafeBranchName(trimmed)) continue
    names.push(trimmed)
  }
  return names
}

async function readCommits(repoPath: string, args: string[]): Promise<{ ok: boolean; commits: TaskCommit[]; error: string | null }> {
  const result = await runGit(repoPath, args)
  if (result.code !== 0) {
    return { ok: false, commits: [], error: (result.stderr || result.stdout).trim() || 'git log thất bại' }
  }
  return { ok: true, commits: parseGitLog(result.stdout), error: null }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function commitMatchesIssueKey(subject: string, issueKey: string): boolean {
  const cleanKey = issueKey.trim()
  if (!cleanKey) return false
  const boundaryRe = new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(cleanKey)}(?![0-9])`, 'i')
  return boundaryRe.test(subject)
}

async function commitsForRepo(repo: RepoConfig, taskKey: string): Promise<RepoTaskCommits> {
  const baseBranch = getConfig().defaultBaseBranch?.trim() || 'origin/staging'
  const empty = (error: string | null, branch: string | null = null, via: RepoTaskCommits['via'] = 'none'): RepoTaskCommits => ({
    repoId: repo.id,
    repoName: repo.name,
    branch,
    via,
    commits: [],
    error,
    baseBranch,
  })

  if (!fs.existsSync(repo.path) || !fs.existsSync(path.join(repo.path, '.git'))) {
    return empty('Không thấy thư mục git của repo')
  }

  const head = await runGit(repo.path, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (head.code !== 0) return empty((head.stderr || head.stdout).trim() || 'Không đọc được nhánh hiện tại')

  const current = head.stdout.trim()
  let branches: string[] = []
  if (current && current !== 'HEAD' && isSafeBranchName(current) && branchMatchesKey(current, taskKey)) {
    branches = [current]
  } else {
    const listed = await runGit(repo.path, ['branch', '--list', `*${taskKey}*`])
    if (listed.code !== 0) return empty((listed.stderr || listed.stdout).trim() || 'git branch --list thất bại')
    branches = parseBranchList(listed.stdout).filter((name) => branchMatchesKey(name, taskKey))
  }

  let branch: string | null = branches[0] ?? null
  let compareError: string | null = null
  for (const candidate of branches) {
    const compared = await readCommits(repo.path, ['log', `${baseBranch}..${candidate}`, ...LOG_FORMAT])
    branch = candidate
    if (!compared.ok) {
      compareError = compared.error
      continue
    }
    if (compared.commits.length > 0) {
      return {
        repoId: repo.id,
        repoName: repo.name,
        branch: candidate,
        via: 'branch',
        commits: compared.commits,
        error: null,
        baseBranch,
      }
    }
  }

  const fallback = await readCommits(repo.path, ['log', '-n', '50', `--grep=${taskKey}`, '--fixed-strings', ...LOG_FORMAT])
  if (!fallback.ok) return empty(compareError || fallback.error, branch)
  const filteredCommits = fallback.commits.filter((commit) => commitMatchesIssueKey(commit.subject, taskKey)).slice(0, 20)
  return {
    repoId: repo.id,
    repoName: repo.name,
    branch,
    via: filteredCommits.length > 0 ? 'grep' : 'none',
    commits: filteredCommits,
    error: null,
    baseBranch,
  }
}

export async function getTaskCommits(rawKey: string): Promise<{ taskKey: string; repos: RepoTaskCommits[]; suggestedComment: string }> {
  const taskKey = normalizeIssueKey(rawKey)
  const repos = await Promise.all(getConfig().repos.map((repo) => commitsForRepo(repo, taskKey)))
  const subjects = repos.flatMap((repo) => repo.commits.map((commit) => commit.subject))
  return {
    taskKey,
    repos,
    suggestedComment: buildSuggestedComment(subjects, taskKey),
  }
}

async function collectTaskRepoDiffs(taskKey: string): Promise<RepoDiffInput[]> {
  const config = getConfig()
  const baseBranch = config.defaultBaseBranch || 'origin/staging'

  return Promise.all(
    config.repos.map(async (repo): Promise<RepoDiffInput> => {
      const commitInfo = await commitsForRepo(repo, taskKey)
      if (!fs.existsSync(repo.path) || !fs.existsSync(path.join(repo.path, '.git'))) {
        return {
          repoId: repo.id,
          repoName: repo.name,
          branch: commitInfo.branch,
          via: commitInfo.via,
          commits: commitInfo.commits,
          files: [],
          dirtyFiles: [],
          error: commitInfo.error,
        }
      }

      let files: NumstatFile[] = []
      if (commitInfo.via === 'branch' && commitInfo.branch && isSafeBranchName(commitInfo.branch)) {
        const diff = await runGit(repo.path, ['diff', '--numstat', `${baseBranch}...${commitInfo.branch}`])
        if (diff.code === 0) {
          files = parseGitNumstat(diff.stdout)
        }
      } else if (commitInfo.commits.length > 0) {
        const safeHashes = commitInfo.commits
          .map((commit) => commit.hash.trim())
          .filter((hash) => /^[0-9a-f]{4,40}$/i.test(hash))
        if (safeHashes.length > 0) {
          const shown = await runGit(repo.path, ['show', '--numstat', '--format=', ...safeHashes])
          if (shown.code === 0) {
            files = parseGitNumstat(shown.stdout)
          }
        }
      }

      const head = await runGit(repo.path, ['rev-parse', '--abbrev-ref', 'HEAD'])
      let dirtyFiles: string[] = []
      if (head.code === 0 && branchMatchesKey(head.stdout.trim(), taskKey)) {
        const status = await runGit(repo.path, ['status', '--porcelain'])
        if (status.code === 0) {
          dirtyFiles = status.stdout.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean)
        }
      }

      return {
        repoId: repo.id,
        repoName: repo.name,
        branch: commitInfo.branch,
        via: commitInfo.via,
        commits: commitInfo.commits,
        files,
        dirtyFiles,
        error: commitInfo.error,
      }
    }),
  )
}

export async function getTaskChangedFiles(rawKey: string): Promise<string[]> {
  const taskKey = normalizeIssueKey(rawKey)
  const repoInputs = await collectTaskRepoDiffs(taskKey)
  const paths = new Set<string>()
  for (const repo of repoInputs) {
    for (const file of repo.files) {
      paths.add(file.path)
    }
    for (const dirty of repo.dirtyFiles ?? []) {
      const cleaned = dirty.slice(3).trim()
      if (cleaned) paths.add(cleaned)
    }
  }
  return [...paths]
}

export async function getTaskQaHandoff(
  rawKey: string,
  summary = '',
  options: { apiEvidence?: QaApiTestEvidence | null } = {},
): Promise<QaHandoffReport> {
  const taskKey = normalizeIssueKey(rawKey)
  const repoInputs = await collectTaskRepoDiffs(taskKey)
  return analyzeQaHandoff({ taskKey, summary, repos: repoInputs, apiEvidence: options.apiEvidence ?? null })
}

export type StashListEntry = {
  ref: string
  hash: string
  subject: string
}

export async function createRepoStash(
  repoPath: string,
  message: string,
  includeUntracked: boolean,
): Promise<{ ok: boolean; stashed: boolean; stashHash: string | null; error: string | null }> {
  const status = await runGit(repoPath, ['status', '--porcelain'])
  if (status.code !== 0) {
    return { ok: false, stashed: false, stashHash: null, error: (status.stderr || status.stdout).trim() || 'git status thất bại' }
  }
  const dirtyLines = status.stdout.split(/\r?\n/).map((line) => line.trimEnd()).filter(Boolean)
  if (dirtyLines.length === 0) {
    return { ok: true, stashed: false, stashHash: null, error: null }
  }

  const args = ['stash', 'push', ...(includeUntracked ? ['-u'] : []), '-m', message]
  const pushed = await runGit(repoPath, args)
  if (pushed.code !== 0) {
    return { ok: false, stashed: false, stashHash: null, error: (pushed.stderr || pushed.stdout).trim() || 'git stash push thất bại' }
  }

  const combined = `${pushed.stdout}\n${pushed.stderr}`
  if (/No local changes to save/i.test(combined)) {
    return { ok: true, stashed: false, stashHash: null, error: null }
  }

  const top = await runGit(repoPath, ['rev-parse', '--verify', 'refs/stash'])
  return {
    ok: true,
    stashed: true,
    stashHash: top.code === 0 ? top.stdout.trim() || null : null,
    error: null,
  }
}

export async function listRepoStashes(repoPath: string): Promise<StashListEntry[]> {
  const res = await runGit(repoPath, ['stash', 'list', '--format=%gd|%H|%s'])
  if (res.code !== 0) return []
  const items: StashListEntry[] = []
  for (const line of res.stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const first = trimmed.indexOf('|')
    const second = first >= 0 ? trimmed.indexOf('|', first + 1) : -1
    if (first <= 0 || second < 0) continue
    items.push({
      ref: trimmed.slice(0, first).trim(),
      hash: trimmed.slice(first + 1, second).trim(),
      subject: trimmed.slice(second + 1).trim(),
    })
  }
  return items
}

export async function checkoutRepoBranch(
  repoPath: string,
  branch: string,
): Promise<{ ok: boolean; error: string | null }> {
  if (!isSafeBranchName(branch)) {
    return { ok: false, error: `Tên nhánh không hợp lệ: ${branch}` }
  }
  const res = await runGit(repoPath, ['checkout', branch])
  if (res.code !== 0) {
    return { ok: false, error: (res.stderr || res.stdout).trim() || `Không thể checkout ${branch}` }
  }
  return { ok: true, error: null }
}

export async function applyAndDropRepoStash(
  repoPath: string,
  stashRef: string,
): Promise<{ ok: boolean; applied: boolean; dropped: boolean; error: string | null }> {
  if (!/^stash@\{\d+\}$/.test(stashRef)) {
    return { ok: false, applied: false, dropped: false, error: 'Stash ref không hợp lệ' }
  }
  let applied = await runGit(repoPath, ['stash', 'apply', '--index', stashRef])
  if (applied.code !== 0) {
    applied = await runGit(repoPath, ['stash', 'apply', stashRef])
  }
  if (applied.code !== 0) {
    return {
      ok: false,
      applied: false,
      dropped: false,
      error: (applied.stderr || applied.stdout).trim() || 'Áp dụng stash bị xung đột — stash gốc vẫn được giữ an toàn.',
    }
  }
  const dropped = await runGit(repoPath, ['stash', 'drop', stashRef])
  return {
    ok: true,
    applied: true,
    dropped: dropped.code === 0,
    error: null,
  }
}

async function runGitAllowExitCode(
  repoPath: string,
  args: string[],
  allowedExitCodes: readonly number[],
  extraEnv?: Record<string, string>,
): Promise<ExecResult & { allowed: boolean }> {
  const result = await runGit(repoPath, args, extraEnv)
  return { ...result, allowed: allowedExitCodes.includes(result.code) }
}

const lastConflictChecks = new Map<string, RepoConflictCheckResult>()
let lastConflictCheckedAt: string | null = null
let lastConflictTargetBranch: string | null = null

function summarizeConflictResults(repos: readonly RepoConflictCheckResult[]): ConflictCheckSummary {
  const summary: ConflictCheckSummary = {
    clean: 0,
    autoMergeable: 0,
    dirtyRisk: 0,
    pushDiverged: 0,
    conflict: 0,
  }
  for (const repo of repos) {
    switch (repo.status) {
      case 'clean':
        summary.clean += 1
        break
      case 'auto_mergeable':
        summary.autoMergeable += 1
        break
      case 'dirty_risk':
        summary.dirtyRisk += 1
        break
      case 'push_diverged':
        summary.pushDiverged += 1
        break
      case 'conflict':
        summary.conflict += 1
        break
    }
  }
  return summary
}

async function simulateMergeTree(
  repoPath: string,
  otherRef: string,
): Promise<{ hasConflicts: boolean; files: ParsedConflictFile[]; error: string | null }> {
  const modern = await runGitAllowExitCode(repoPath, ['merge-tree', '--write-tree', '--name-only', otherRef, 'HEAD'], [0, 1], {
    LC_ALL: 'C',
    LANG: 'C',
  })
  if (modern.allowed) {
    const parsed = parseMergeTreeOutput(modern.stdout, modern.code)
    return { ...parsed, error: null }
  }

  const combinedErr = `${modern.stderr}\n${modern.stdout}`
  const isLegacyGit = /unknown option|usage:\s*git merge-tree|unrecognized|too many arguments/i.test(combinedErr)
  if (!isLegacyGit) {
    return {
      hasConflicts: false,
      files: [],
      error: combinedErr.trim().slice(0, 300) || 'git merge-tree thất bại',
    }
  }

  const base = await runGit(repoPath, ['merge-base', otherRef, 'HEAD'])
  const baseHash = base.code === 0 ? base.stdout.trim() : ''
  if (!baseHash) {
    return { hasConflicts: false, files: [], error: 'Không xác định được merge-base để giả lập merge.' }
  }
  const legacy = await runGitAllowExitCode(repoPath, ['merge-tree', baseHash, otherRef, 'HEAD'], [0, 1], {
    LC_ALL: 'C',
    LANG: 'C',
  })
  const parsed = parseLegacyMergeTreeOutput(legacy.stdout)
  return { ...parsed, error: null }
}

async function recentAuthorsForFile(
  repoPath: string,
  mergeBase: string,
  targetRef: string,
  filePath: string,
): Promise<RecentFileCommit[]> {
  if (!mergeBase) return []
  const res = await runGit(repoPath, [
    'log',
    '-n',
    '3',
    '--pretty=format:%h|%an|%ar|%s',
    `${mergeBase}..${targetRef}`,
    '--',
    filePath,
  ])
  if (res.code !== 0) return []
  return parseRecentAuthors(res.stdout)
}

async function checkSingleRepoConflict(
  repo: RepoConfig,
  options: { fetch: boolean; targetBranch: string; checkedAt: string },
): Promise<RepoConflictCheckResult> {
  const baseEmpty = (error: string | null): RepoConflictCheckResult => ({
    repoId: repo.id,
    repoName: repo.name,
    exists: false,
    currentBranch: null,
    targetBranch: options.targetBranch,
    upstreamBranch: null,
    hasUpstream: false,
    isDirty: false,
    dirtyFileCount: 0,
    behindTarget: 0,
    aheadTarget: 0,
    behindUpstream: 0,
    aheadUpstream: 0,
    status: 'clean',
    conflictFiles: [],
    upstreamConflictFiles: [],
    dirtyOverlapFiles: [],
    suggestedCommands: [],
    fetchWarning: null,
    error,
    checkedAt: options.checkedAt,
  })

  if (!fs.existsSync(repo.path) || !fs.existsSync(path.join(repo.path, '.git'))) {
    return baseEmpty('Không thấy thư mục .git của repo')
  }

  let fetchWarning: string | null = null
  if (options.fetch) {
    const fetched = await runGit(repo.path, ['fetch', 'origin', '--prune'])
    if (fetched.code !== 0) {
      const detail = (fetched.stderr || fetched.stdout).trim().split(/\r?\n/)[0]?.slice(0, 200) || 'fetch thất bại'
      fetchWarning = `Không fetch được origin (đang kiểm tra với ref local): ${detail}`
    }
  }

  const [headRes, statusRes, upstreamRes] = await Promise.all([
    runGit(repo.path, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(repo.path, ['status', '--porcelain']),
    runGit(repo.path, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
  ])

  const currentBranch = headRes.code === 0 ? headRes.stdout.trim() || null : null
  const dirtyPaths = statusRes.code === 0 ? parsePorcelainPaths(statusRes.stdout) : []
  const isDirty = dirtyPaths.length > 0
  const upstreamBranch = upstreamRes.code === 0 ? upstreamRes.stdout.trim() || null : null
  const hasUpstream = Boolean(upstreamBranch)

  const targetCountRes = await runGit(repo.path, ['rev-list', '--left-right', '--count', `${options.targetBranch}...HEAD`])
  if (targetCountRes.code !== 0) {
    return {
      ...baseEmpty(`Không đối chiếu được nhánh đích ${options.targetBranch}: ${(targetCountRes.stderr || targetCountRes.stdout).trim().slice(0, 200)}`),
      exists: true,
      currentBranch,
      upstreamBranch,
      hasUpstream,
      isDirty,
      dirtyFileCount: dirtyPaths.length,
      fetchWarning,
    }
  }
  const targetDiff = parseAheadBehind(targetCountRes.stdout)

  let upstreamDiff = { behind: 0, ahead: 0 }
  if (hasUpstream) {
    const upCountRes = await runGit(repo.path, ['rev-list', '--left-right', '--count', '@{u}...HEAD'])
    if (upCountRes.code === 0) {
      upstreamDiff = parseAheadBehind(upCountRes.stdout)
    }
  }

  let targetMergeBase = ''
  if (targetDiff.behind > 0) {
    const mb = await runGit(repo.path, ['merge-base', options.targetBranch, 'HEAD'])
    if (mb.code === 0) targetMergeBase = mb.stdout.trim()
  }

  let upstreamMergeBase = ''
  if (hasUpstream && upstreamDiff.behind > 0) {
    const mb = await runGit(repo.path, ['merge-base', '@{u}', 'HEAD'])
    if (mb.code === 0) upstreamMergeBase = mb.stdout.trim()
  }

  const targetShortName = options.targetBranch.replace(/^origin\//, '')
  let rawTargetConflicts: ParsedConflictFile[] = []
  let simError: string | null = null
  if (targetDiff.behind > 0 && currentBranch !== targetShortName) {
    const sim = await simulateMergeTree(repo.path, options.targetBranch)
    rawTargetConflicts = sim.files
    if (sim.error) simError = sim.error
  }

  let rawUpstreamConflicts: ParsedConflictFile[] = []
  if (hasUpstream && upstreamDiff.behind > 0) {
    const sim = await simulateMergeTree(repo.path, '@{u}')
    rawUpstreamConflicts = sim.files
    if (sim.error && !simError) simError = sim.error
  }

  let dirtyOverlapPaths: string[] = []
  if (dirtyPaths.length > 0 && targetDiff.behind > 0 && targetMergeBase) {
    const changedRes = await runGit(repo.path, ['diff', '--name-only', `${targetMergeBase}..${options.targetBranch}`])
    if (changedRes.code === 0) {
      const targetChanged = changedRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      dirtyOverlapPaths = findDirtyOverlap(dirtyPaths, targetChanged)
    }
  }

  // Enrich recent authors for up to 10 distinct files across conflict & dirty overlap lists.
  let authorBudget = 10
  const authorCache = new Map<string, RecentFileCommit[]>()
  const loadAuthors = async (mergeBase: string, ref: string, filePath: string): Promise<RecentFileCommit[]> => {
    const cacheKey = `${ref}:${filePath}`
    if (authorCache.has(cacheKey)) return authorCache.get(cacheKey)!
    if (authorBudget <= 0 || !mergeBase) return []
    authorBudget -= 1
    const list = await recentAuthorsForFile(repo.path, mergeBase, ref, filePath)
    authorCache.set(cacheKey, list)
    return list
  }

  const conflictFiles: ConflictFileDetail[] = []
  for (const file of rawTargetConflicts) {
    conflictFiles.push({
      path: file.path,
      conflictType: file.conflictType,
      detail: file.detail,
      source: 'target',
      recentAuthors: await loadAuthors(targetMergeBase, options.targetBranch, file.path),
    })
  }

  const upstreamConflictFiles: ConflictFileDetail[] = []
  for (const file of rawUpstreamConflicts) {
    upstreamConflictFiles.push({
      path: file.path,
      conflictType: file.conflictType,
      detail: file.detail,
      source: 'upstream',
      recentAuthors: await loadAuthors(upstreamMergeBase, '@{u}', file.path),
    })
  }

  const dirtyOverlapFiles: ConflictFileDetail[] = []
  for (const filePath of dirtyOverlapPaths) {
    dirtyOverlapFiles.push({
      path: filePath,
      conflictType: 'dirty_overlap',
      detail: `File đang sửa local trùng với thay đổi mới trên ${options.targetBranch}`,
      source: 'dirty_overlap',
      recentAuthors: await loadAuthors(targetMergeBase, options.targetBranch, filePath),
    })
  }

  // Enrich branch scope: exact files entering targetBranch + staging->develop leak check.
  let branchScope: RepoBranchScopeInfo | null = null
  if (targetDiff.ahead > 0 || options.targetBranch === 'origin/develop') {
    const scopeFilesRes = await runGit(repo.path, ['diff', '--name-only', `${options.targetBranch}...HEAD`])
    const filesToTarget =
      scopeFilesRes.code === 0
        ? scopeFilesRes.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
        : []

    let stagingAheadOfDevelop = 0
    if (options.targetBranch === 'origin/develop') {
      const divRes = await runGit(repo.path, ['rev-list', '--left-right', '--count', 'origin/develop...origin/staging'])
      if (divRes.code === 0) {
        // left = origin/develop ahead, right = origin/staging ahead of origin/develop
        stagingAheadOfDevelop = parseAheadBehind(divRes.stdout).ahead
      }
    }

    let leakWarning: string | null = null
    if (options.targetBranch === 'origin/develop' && stagingAheadOfDevelop > 0) {
      leakWarning =
        `origin/staging đang đi trước origin/develop ${stagingAheadOfDevelop} commit. ` +
        `Nếu nhánh hiện tại checkout từ staging, MR vào develop có thể kéo theo commit/file không thuộc task (${targetDiff.ahead} commit, ${filesToTarget.length} file trong ${options.targetBranch}...HEAD).`
    }

    branchScope = {
      commitsToTarget: targetDiff.ahead,
      filesToTargetCount: filesToTarget.length,
      filesToTarget: filesToTarget.slice(0, 20),
      stagingAheadOfDevelop,
      leakWarning,
    }
  }

  const status = classifyRepoConflict({
    targetConflictFiles: conflictFiles,
    upstreamConflictFiles,
    behindUpstream: upstreamDiff.behind,
    dirtyOverlapFiles,
    behindTarget: targetDiff.behind,
  })

  const partial = {
    status,
    currentBranch,
    behindTarget: targetDiff.behind,
    aheadTarget: targetDiff.ahead,
    behindUpstream: upstreamDiff.behind,
    isDirty,
    upstreamConflictFiles,
    conflictFiles,
    branchScope,
  }
  const suggestedCommands = buildSuggestedCommands(partial, options.targetBranch)

  return {
    repoId: repo.id,
    repoName: repo.name,
    exists: true,
    currentBranch,
    targetBranch: options.targetBranch,
    upstreamBranch,
    hasUpstream,
    isDirty,
    dirtyFileCount: dirtyPaths.length,
    behindTarget: targetDiff.behind,
    aheadTarget: targetDiff.ahead,
    behindUpstream: upstreamDiff.behind,
    aheadUpstream: upstreamDiff.ahead,
    status,
    conflictFiles,
    upstreamConflictFiles,
    dirtyOverlapFiles,
    branchScope,
    suggestedCommands,
    fetchWarning,
    error: simError,
    checkedAt: options.checkedAt,
  }
}

export async function checkRepoConflicts(options?: {
  repoIds?: string[]
  fetch?: boolean
  targetBranch?: string
}): Promise<ConflictCheckResponse> {
  const config = getConfig()
  const targetBranch = (options?.targetBranch ?? '').trim() || config.defaultBaseBranch || 'origin/staging'
  if (!isSafeBranchName(targetBranch)) {
    throw new ApiError(400, `Nhánh đích không hợp lệ: ${targetBranch}`)
  }

  const filterSet = options?.repoIds && options.repoIds.length > 0 ? new Set(options.repoIds) : null
  const targets = config.repos.filter((repo) => !filterSet || filterSet.has(repo.id))
  const checkedAt = new Date().toISOString()
  const shouldFetch = options?.fetch !== false

  const repos = await Promise.all(
    targets.map((repo) => checkSingleRepoConflict(repo, { fetch: shouldFetch, targetBranch, checkedAt })),
  )

  for (const result of repos) {
    lastConflictChecks.set(result.repoId, result)
  }
  lastConflictCheckedAt = checkedAt
  lastConflictTargetBranch = targetBranch

  return {
    checkedAt,
    targetBranch,
    summary: summarizeConflictResults(repos),
    repos,
  }
}

export function getLastConflictChecks(): ConflictCheckResponse {
  const config = getConfig()
  const repos: RepoConflictCheckResult[] = []
  for (const repo of config.repos) {
    const cached = lastConflictChecks.get(repo.id)
    if (cached) repos.push(cached)
  }
  return {
    checkedAt: lastConflictCheckedAt ?? '',
    targetBranch: lastConflictTargetBranch ?? (config.defaultBaseBranch || 'origin/staging'),
    summary: summarizeConflictResults(repos),
    repos,
  }
}

export function getLastConflictByRepoId(repoId: string): RepoConflictCheckResult | null {
  return lastConflictChecks.get(repoId) ?? null
}

const SHORTSTAT_RE =
  /^(\d+)\s+files?\s+changed(?:,\s*(\d+)\s+insertions?\(\+\))?(?:,\s*(\d+)\s+deletions?\(-\))?/i

export type ParsedDailyCommit = {
  subject: string
  changedLines: number
  keys: string[]
}

export type DailyTaskCommits = {
  issueKey: string
  commitCount: number
  changedLines: number
  subjects: string[]
  suggestedComment: string
  weight: number
}

export type DailyCommitScan = {
  author: string
  tasks: DailyTaskCommits[]
  errors: string[]
}

export function extractIssueKeys(text: string): string[] {
  const keys: string[] = []
  for (const match of text.matchAll(/\[([A-Za-z0-9]+-\d+)\]/g)) {
    const key = (match[1] ?? '').toUpperCase()
    if (!ISSUE_KEY_RE.test(key) || keys.includes(key)) continue
    keys.push(key)
  }
  return keys
}

function shortstatLines(line: string): number | null {
  const match = SHORTSTAT_RE.exec(line.trim())
  if (!match) return null
  return Number(match[2] ?? 0) + Number(match[3] ?? 0)
}

export function parseDailyGitShortstat(stdout: string): ParsedDailyCommit[] {
  const commits: ParsedDailyCommit[] = []
  let subject: string | null = null
  const push = (changedLines: number) => {
    if (subject == null) return
    const keys = extractIssueKeys(subject)
    if (keys.length > 0) commits.push({ subject, changedLines, keys })
    subject = null
  }
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const changed = shortstatLines(trimmed)
    if (changed != null) {
      if (subject != null) push(changed)
      continue
    }
    if (subject != null) push(0)
    subject = trimmed
  }
  if (subject != null) push(0)
  return commits
}

export function groupDailyCommits(commits: ParsedDailyCommit[]): DailyTaskCommits[] {
  const map = new Map<string, { commitCount: number; changedLines: number; subjects: string[] }>()
  for (const commit of commits) {
    for (const key of commit.keys) {
      const row = map.get(key) ?? { commitCount: 0, changedLines: 0, subjects: [] }
      row.commitCount += 1
      row.changedLines += commit.changedLines
      row.subjects.push(commit.subject)
      map.set(key, row)
    }
  }
  return [...map.entries()]
    .map(([issueKey, row]) => ({
      issueKey,
      commitCount: row.commitCount,
      changedLines: row.changedLines,
      subjects: row.subjects,
      suggestedComment: buildSuggestedComment(row.subjects, issueKey),
      weight: row.commitCount * 100 + row.changedLines,
    }))
    .sort((left, right) => right.weight - left.weight || left.issueKey.localeCompare(right.issueKey))
}

function gitAuthorPattern(author: string): string {
  return author.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildDailyLogArgs(dateStr: string, author: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new Error('Ngày không hợp lệ')
  const gitUser = author.trim()
  if (!gitUser || /[\r\n]/.test(gitUser) || gitUser.length > 200) throw new Error('gitAuthor không hợp lệ')
  return [
    'log',
    '--all',
    '--no-color',
    `--author=${gitAuthorPattern(gitUser)}`,
    `--since=${dateStr} 00:00:00`,
    `--until=${dateStr} 23:59:59`,
    '--shortstat',
    '--pretty=format:%s',
  ]
}

async function readGitIdentity(repoPath: string): Promise<string> {
  const email = await runGit(repoPath, ['config', '--get', 'user.email'])
  if (email.code === 0 && email.stdout.trim()) return email.stdout.trim()
  const name = await runGit(repoPath, ['config', '--get', 'user.name'])
  if (name.code === 0 && name.stdout.trim()) return name.stdout.trim()
  return ''
}

export async function resolveGitAuthor(authorOverride?: string): Promise<string> {
  const explicit = authorOverride?.trim() ?? ''
  if (explicit) return explicit
  for (const repo of getConfig().repos) {
    if (!fs.existsSync(repo.path) || !fs.existsSync(path.join(repo.path, '.git'))) continue
    const identity = await readGitIdentity(repo.path)
    if (identity) return identity
  }
  return ''
}

export async function getDailyCommitsByTask(dateStr: string, authorOverride?: string): Promise<DailyCommitScan> {
  const author = await resolveGitAuthor(authorOverride)
  if (!author) {
    return { author: '', tasks: [], errors: ['Không có git author. Đặt gitAuthor hoặc git config user.email.'] }
  }
  let args: string[]
  try {
    args = buildDailyLogArgs(dateStr, author)
  } catch (error) {
    return {
      author,
      tasks: [],
      errors: [error instanceof Error ? error.message : 'gitAuthor không hợp lệ'],
    }
  }
  const parsed: ParsedDailyCommit[] = []
  const errors: string[] = []
  for (const repo of getConfig().repos) {
    if (!fs.existsSync(repo.path) || !fs.existsSync(path.join(repo.path, '.git'))) continue
    const result = await runGit(repo.path, args, { LC_ALL: 'C', LANG: 'C' })
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(0, 300)
      errors.push(`${repo.name}: ${detail || 'git log thất bại'}`)
      continue
    }
    parsed.push(...parseDailyGitShortstat(result.stdout))
  }
  return { author, tasks: groupDailyCommits(parsed), errors }
}

export type DailyRepoCommit = {
  repo: string
  hash: string
  subject: string
}

export type DailyRepoCommitScan = {
  author: string
  byKey: Record<string, DailyRepoCommit[]>
  errors: string[]
}

export function parseDailyRepoCommitLines(
  stdout: string,
  repoName: string,
): Array<DailyRepoCommit & { keys: string[] }> {
  const commits: Array<DailyRepoCommit & { keys: string[] }> = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const sep = trimmed.indexOf('|')
    if (sep <= 0) continue
    const hash = trimmed.slice(0, sep).trim()
    const subject = trimmed.slice(sep + 1).trim()
    if (!hash || !subject) continue
    const keys = extractIssueKeys(subject)
    if (keys.length === 0) continue
    commits.push({ repo: repoName, hash, subject, keys })
  }
  return commits
}

export async function getDailyRepoCommits(dateStr: string, authorOverride?: string): Promise<DailyRepoCommitScan> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { author: '', byKey: {}, errors: ['Ngày không hợp lệ'] }
  }
  const author = await resolveGitAuthor(authorOverride)
  if (!author) {
    return { author: '', byKey: {}, errors: [] }
  }
  const gitUser = author.trim()
  if (!gitUser || /[\r\n]/.test(gitUser) || gitUser.length > 200) {
    return { author, byKey: {}, errors: ['gitAuthor không hợp lệ'] }
  }
  const args = [
    'log',
    '--all',
    '--no-color',
    `--author=${gitAuthorPattern(gitUser)}`,
    `--since=${dateStr} 00:00:00`,
    `--until=${dateStr} 23:59:59`,
    '--pretty=format:%h|%s',
  ]
  const byKey: Record<string, DailyRepoCommit[]> = {}
  const seenPerKey = new Map<string, Set<string>>()
  const errors: string[] = []
  for (const repo of getConfig().repos) {
    if (!fs.existsSync(repo.path) || !fs.existsSync(path.join(repo.path, '.git'))) continue
    const result = await runGit(repo.path, args, { LC_ALL: 'C', LANG: 'C' })
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(0, 300)
      errors.push(`${repo.name}: ${detail || 'git log thất bại'}`)
      continue
    }
    for (const entry of parseDailyRepoCommitLines(result.stdout, repo.name)) {
      for (const key of entry.keys) {
        const seen = seenPerKey.get(key) ?? new Set<string>()
        const sig = `${entry.repo}:${entry.hash}:${entry.subject}`
        if (seen.has(sig)) continue
        seen.add(sig)
        seenPerKey.set(key, seen)
        byKey[key] = [...(byKey[key] ?? []), { repo: entry.repo, hash: entry.hash, subject: entry.subject }]
      }
    }
  }
  return { author, byKey, errors }
}

export type ActivityCommitEntry = {
  date: string
  subject: string
  keys: string[]
}

export type ActivityCommitScan = {
  author: string
  byDate: Record<string, { total: number; byRepo: Record<string, number> }>
  todayRepoKeys: Record<string, string[]>
  errors: string[]
}

export function parseActivityGitLog(stdout: string): ActivityCommitEntry[] {
  const rows: ActivityCommitEntry[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const sep = trimmed.indexOf('|')
    if (sep <= 0) continue
    const date = trimmed.slice(0, sep).trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const subject = trimmed.slice(sep + 1).trim()
    rows.push({ date, subject, keys: extractIssueKeys(subject) })
  }
  return rows
}

export function buildActivityLogArgs(fromDate: string, toDate: string, author: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
    throw new Error('Khoảng ngày không hợp lệ')
  }
  const gitUser = author.trim()
  if (!gitUser || /[\r\n]/.test(gitUser) || gitUser.length > 200) throw new Error('gitAuthor không hợp lệ')
  return [
    'log',
    '--all',
    '--no-color',
    `--author=${gitAuthorPattern(gitUser)}`,
    `--since=${fromDate} 00:00:00`,
    `--until=${toDate} 23:59:59`,
    '--date=short',
    '--pretty=format:%ad|%s',
  ]
}

export async function getActivityCommitsByRange(
  fromDate: string,
  toDate: string,
  authorOverride?: string,
): Promise<ActivityCommitScan> {
  const author = await resolveGitAuthor(authorOverride)
  if (!author) {
    return {
      author: '',
      byDate: {},
      todayRepoKeys: {},
      errors: ['Không có git author. Đặt gitAuthor hoặc git config user.email.'],
    }
  }
  let args: string[]
  try {
    args = buildActivityLogArgs(fromDate, toDate, author)
  } catch (error) {
    return {
      author,
      byDate: {},
      todayRepoKeys: {},
      errors: [error instanceof Error ? error.message : 'gitAuthor không hợp lệ'],
    }
  }

  const byDate: Record<string, { total: number; byRepo: Record<string, number> }> = {}
  const todayRepoKeys: Record<string, string[]> = {}
  const errors: string[] = []

  for (const repo of getConfig().repos) {
    if (!fs.existsSync(repo.path) || !fs.existsSync(path.join(repo.path, '.git'))) continue
    const result = await runGit(repo.path, args, { LC_ALL: 'C', LANG: 'C' })
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(0, 300)
      errors.push(`${repo.name}: ${detail || 'git log thất bại'}`)
      continue
    }
    const entries = parseActivityGitLog(result.stdout)
    const todayKeySet = new Set<string>()
    for (const entry of entries) {
      const bucket = byDate[entry.date] ?? { total: 0, byRepo: {} }
      bucket.total += 1
      bucket.byRepo[repo.id] = (bucket.byRepo[repo.id] ?? 0) + 1
      byDate[entry.date] = bucket
      if (entry.date === toDate) {
        for (const key of entry.keys) todayKeySet.add(key)
      }
    }
    if (todayKeySet.size > 0) todayRepoKeys[repo.id] = [...todayKeySet]
  }

  return { author, byDate, todayRepoKeys, errors }
}

export type AuditLocalBranch = {
  name: string
  isCurrent: boolean
  isDefaultBranch: boolean
  isMergedToStaging: boolean
  aheadOfStaging: number
}

export type AuditRepoStagingInfo = {
  repoId: string
  repoName: string
  scope: 'BE' | 'FE' | 'Other'
  exists: boolean
  targetBranch: string
  stagingCommits: TaskCommit[]
  unmergedLocalCommits: TaskCommit[]
  localBranches: AuditLocalBranch[]
  files: NumstatFile[]
  fetchWarning: string | null
  error: string | null
}

export type TaskStagingInspection = {
  taskKey: string
  targetBranch: string
  checkedAt: string
  fetched: boolean
  repos: AuditRepoStagingInfo[]
  totalStagingCommits: number
  totalUnmergedLocalCommits: number
}

function inferRepoScopeLabel(repo: RepoConfig): 'BE' | 'FE' | 'Other' {
  const blob = `${repo.id} ${repo.name}`.toLowerCase()
  if (/\b(be|backend|api|server)\b|-be\b/.test(blob)) return 'BE'
  if (/\b(fe|frontend|admin|web|client|ui)\b|-admin\b|-fe\b/.test(blob)) return 'FE'
  return 'Other'
}

function parseDelimitedCommits(stdout: string): TaskCommit[] {
  const commits: TaskCommit[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [hash = '', date = '', ...rest] = trimmed.split('\x1f')
    const subject = rest.join('\x1f').trim()
    if (hash) commits.push({ hash: hash.trim(), date: date.trim(), subject })
  }
  return commits
}

export async function inspectTaskInStaging(
  rawKey: string,
  options: { fetch?: boolean; includeFiles?: boolean } = {},
): Promise<TaskStagingInspection> {
  const taskKey = normalizeIssueKey(rawKey)
  const config = getConfig()
  const targetBranch = config.defaultBaseBranch || 'origin/staging'
  const baseShort = targetBranch.replace(/^origin\//i, '')
  const includeFiles = options.includeFiles !== false

  const repos: AuditRepoStagingInfo[] = await Promise.all(
    config.repos.map(async (repo): Promise<AuditRepoStagingInfo> => {
      const scope = inferRepoScopeLabel(repo)
      if (!fs.existsSync(repo.path) || !fs.existsSync(path.join(repo.path, '.git'))) {
        return {
          repoId: repo.id,
          repoName: repo.name,
          scope,
          exists: false,
          targetBranch,
          stagingCommits: [],
          unmergedLocalCommits: [],
          localBranches: [],
          files: [],
          fetchWarning: null,
          error: 'Không tìm thấy thư mục repo Git',
        }
      }

      let fetchWarning: string | null = null
      if (options.fetch) {
        const fetched = await runGit(repo.path, ['fetch', 'origin', '--prune'])
        if (fetched.code !== 0) {
          fetchWarning = (fetched.stderr || fetched.stdout).trim().slice(0, 240) || 'Không thể fetch origin'
        }
      }

      const stagingLog = await runGit(repo.path, [
        'log',
        targetBranch,
        '-n',
        '60',
        `--grep=${taskKey}`,
        '--fixed-strings',
        '--pretty=format:%h%x1f%ad%x1f%s',
        '--date=short',
      ])
      const stagingCommits =
        stagingLog.code === 0
          ? parseDelimitedCommits(stagingLog.stdout)
              .filter((commit) => commitMatchesIssueKey(commit.subject, taskKey))
              .slice(0, 30)
          : []
      const stagingError =
        stagingLog.code !== 0
          ? (stagingLog.stderr || stagingLog.stdout).trim().slice(0, 240) || `Không đọc được ${targetBranch}`
          : null

      const refsRes = await runGit(repo.path, ['for-each-ref', '--format=%(refname:short)|%(HEAD)', 'refs/heads/'])
      const localBranches: AuditLocalBranch[] = []
      const unmergedCommitMap = new Map<string, TaskCommit>()

      if (refsRes.code === 0) {
        const matchedRefs: Array<{ name: string; isCurrent: boolean }> = []
        for (const line of refsRes.stdout.split(/\r?\n/)) {
          const trimmed = line.trim()
          if (!trimmed) continue
          const sep = trimmed.lastIndexOf('|')
          if (sep <= 0) continue
          const name = trimmed.slice(0, sep).trim()
          const headMark = trimmed.slice(sep + 1).trim()
          if (branchMatchesKey(name, taskKey)) {
            matchedRefs.push({ name, isCurrent: headMark === '*' })
          }
        }

        for (const ref of matchedRefs) {
          if (!isSafeBranchName(ref.name)) continue
          const ancestor = await runGit(repo.path, ['merge-base', '--is-ancestor', ref.name, targetBranch])
          const isMergedToStaging = ancestor.code === 0
          let aheadOfStaging = 0
          if (!isMergedToStaging) {
            const countRes = await runGit(repo.path, ['rev-list', '--count', `${targetBranch}..${ref.name}`])
            if (countRes.code === 0) {
              aheadOfStaging = Math.max(0, Number.parseInt(countRes.stdout.trim(), 10) || 0)
            }
            const branchLog = await runGit(repo.path, [
              'log',
              `${targetBranch}..${ref.name}`,
              '-n',
              '20',
              '--pretty=format:%h%x1f%ad%x1f%s',
              '--date=short',
            ])
            if (branchLog.code === 0) {
              for (const c of parseDelimitedCommits(branchLog.stdout)) {
                if (!unmergedCommitMap.has(c.hash)) unmergedCommitMap.set(c.hash, c)
              }
            }
          }
          localBranches.push({
            name: ref.name,
            isCurrent: ref.isCurrent,
            isDefaultBranch: isProtectedBranchName(ref.name) || ref.name.toLowerCase() === baseShort.toLowerCase(),
            isMergedToStaging,
            aheadOfStaging,
          })
        }
      }

      const unmergedLocalCommits = [...unmergedCommitMap.values()]
      let files: NumstatFile[] = []
      if (includeFiles) {
        const allHashes = Array.from(
          new Set(
            [...stagingCommits, ...unmergedLocalCommits]
              .map((c) => c.hash.trim())
              .filter((hash) => /^[0-9a-f]{4,40}$/i.test(hash)),
          ),
        ).slice(0, 30)
        if (allHashes.length > 0) {
          const shown = await runGit(repo.path, ['show', '--numstat', '--format=', ...allHashes])
          if (shown.code === 0) {
            files = parseGitNumstat(shown.stdout)
          }
        }
      }

      return {
        repoId: repo.id,
        repoName: repo.name,
        scope,
        exists: true,
        targetBranch,
        stagingCommits,
        unmergedLocalCommits,
        localBranches,
        files,
        fetchWarning,
        error: stagingError,
      }
    }),
  )

  return {
    taskKey,
    targetBranch,
    checkedAt: new Date().toISOString(),
    fetched: Boolean(options.fetch),
    repos,
    totalStagingCommits: repos.reduce((sum, r) => sum + r.stagingCommits.length, 0),
    totalUnmergedLocalCommits: repos.reduce((sum, r) => sum + r.unmergedLocalCommits.length, 0),
  }
}

export async function safeDeleteLocalBranch(
  repoId: string,
  branchName: string,
): Promise<{ ok: true; repoId: string; branchName: string; message: string }> {
  const config = getConfig()
  const repo = config.repos.find((item) => item.id === repoId)
  if (!repo) throw new ApiError(404, `Không tìm thấy repo "${repoId}"`)
  if (!fs.existsSync(repo.path) || !fs.existsSync(path.join(repo.path, '.git'))) {
    throw new ApiError(400, `Repo "${repo.name}" chưa tồn tại trên máy`)
  }

  const trimmed = branchName.trim()
  if (!trimmed || !isSafeBranchName(trimmed)) {
    throw new ApiError(400, 'Tên nhánh không hợp lệ')
  }

  const targetBranch = config.defaultBaseBranch || 'origin/staging'
  const baseShort = targetBranch.replace(/^origin\//i, '')
  if (isProtectedBranchName(trimmed) || trimmed.toLowerCase() === baseShort.toLowerCase()) {
    throw new ApiError(409, `Không được xóa nhánh bảo vệ "${trimmed}"`)
  }

  const headRes = await runGit(repo.path, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (headRes.code !== 0) {
    throw new ApiError(409, `Không xác định được nhánh hiện tại của repo "${repo.name}", tạm từ chối xóa nhánh`)
  }
  if (headRes.stdout.trim() === trimmed) {
    throw new ApiError(409, `Không thể xóa nhánh "${trimmed}" vì repo đang checkout nhánh này`)
  }

  const ancestorRes = await runGit(repo.path, ['merge-base', '--is-ancestor', trimmed, targetBranch])
  if (ancestorRes.code !== 0) {
    throw new ApiError(409, `Nhánh "${trimmed}" chưa được merge vào ${targetBranch}, không thể xóa an toàn`)
  }

  // All 4 safety gates passed (valid name, non-protected, not HEAD, and strictly verified as ancestor of targetBranch).
  // Use `-D` here so deletion succeeds even when HEAD is checked out on a different feature branch.
  const delRes = await runGit(repo.path, ['branch', '-D', trimmed])
  if (delRes.code !== 0) {
    const detail = (delRes.stderr || delRes.stdout).trim().slice(0, 300)
    throw new ApiError(409, `Git từ chối xóa nhánh "${trimmed}"`, detail)
  }

  return {
    ok: true,
    repoId: repo.id,
    branchName: trimmed,
    message: `Đã dọn nhánh local ${trimmed} (${repo.name})`,
  }
}
