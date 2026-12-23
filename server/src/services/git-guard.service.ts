import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { ConflictStatus } from '../utils/git-conflict'
import { isValidBaseRef } from '../utils/git-ref'
import {
  isBranchAllowedByPolicy,
  isPastStagingCutoff,
  isValidProdTag,
  isValidQcTag,
  type CutoffEvaluation,
  type WorkflowPolicy,
} from '../utils/workflow-policy'
import { resolveEffectiveStgFreeze } from '../utils/hotfix-rules'
import { getLiveActiveHotfixes } from './jira-sync.service'
import { readWorkflowPolicy } from './workflow-policy.service'

const execFileAsync = promisify(execFile)

type GitExecResult = {
  code: number
  stdout: string
  stderr: string
}

async function runGit(repoPath: string, args: string[]): Promise<GitExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: repoPath,
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 10 * 1024 * 1024,
      shell: false,
    })
    return { code: 0, stdout: stdout ?? '', stderr: stderr ?? '' }
  } catch (error) {
    const err = error as { code?: number | string; stdout?: string; stderr?: string; message?: string }
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr || err.message || 'Git command failed',
    }
  }
}

export type RepoTagScanResult = {
  latestQcTag: string | null
  previousStableProdTag: string | null
  qcTags: string[]
  prodTags: string[]
  fetched: boolean
  warnings: string[]
}

export type InProgressGitOperation = 'merge' | 'cherry-pick' | 'rebase' | null

export type RepoGitOperationState = {
  inProgress: InProgressGitOperation
  conflictedFiles: string[]
  dirty: boolean
  dirtyFiles: string[]
  currentBranch: string | null
  headSha: string | null
}

export type ContaminationReason =
  | 'clean'
  | 'develop_merged'
  | 'branched_from_develop'
  | 'missing_refs'

export type BranchContaminationAudit = {
  branchName: string
  branchExists: boolean
  stagingRef: string | null
  developRef: string | null
  clean: boolean
  reason: ContaminationReason
  suspiciousCommits: Array<{ sha: string; subject: string }>
  aheadOfStagingCount: number
  ownCommitCount: number
  recommendedAction: 'none' | 'rebuild_v2' | 'create_branch'
  warnings: string[]
}

export type GuardedBranchResult = {
  status: 'created' | 'checked_out' | 'dirty' | 'invalid_branch' | 'missing_base_ref' | 'exists' | 'error'
  branchName: string
  baseRef: string | null
  headSha: string | null
  dirtyFiles: string[]
  contamination: BranchContaminationAudit | null
  tagScan: RepoTagScanResult | null
  log: string[]
  message: string
}

export type ConflictBranchResult = {
  status: 'merged_clean' | 'conflict_ready_for_ide' | 'dirty' | 'invalid_branch' | 'missing_ref' | 'error'
  sourceBranch: string
  conflictBranch: string
  targetRef: string
  headSha: string | null
  conflictedFiles: string[]
  instructions: string[]
  log: string[]
  message: string
}

export type RebuildV2Result = {
  status: 'rebuilt_clean' | 'conflict_ready_for_ide' | 'dirty' | 'invalid_branch' | 'no_commits' | 'missing_ref' | 'error'
  sourceBranch: string
  v2Branch: string
  baseRef: string
  headSha: string | null
  appliedCommits: string[]
  pendingCommits: string[]
  conflictingCommit: string | null
  conflictedFiles: string[]
  instructions: string[]
  log: string[]
  message: string
}

export type AbortGitOperationResult = {
  status: 'aborted' | 'nothing_to_abort' | 'error'
  abortedType: InProgressGitOperation
  currentBranch: string | null
  cleanAfterAbort: boolean
  message: string
}

export type StagingCommitAuditItem = {
  sha: string
  shortSha: string
  subject: string
  authorDate: string
  ageDays: number
  isMerge: boolean
  matchesPrefix: boolean
  mentionsIssueKey: boolean
  warnings: string[]
}

export type StagingCommitAuditResult = {
  branchName: string
  stagingRef: string | null
  clean: boolean
  commits: StagingCommitAuditItem[]
  warnings: string[]
}

async function resolveGitPath(repoPath: string, fileName: string): Promise<string | null> {
  const res = await runGit(repoPath, ['rev-parse', '--git-path', fileName])
  if (res.code !== 0) return null
  const relOrAbs = res.stdout.trim()
  if (!relOrAbs) return null
  return path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(repoPath, relOrAbs)
}

async function refExists(repoPath: string, ref: string): Promise<boolean> {
  if (!ref || !isValidBaseRef(ref)) return false
  const res = await runGit(repoPath, ['rev-parse', '--verify', '--quiet', ref])
  return res.code === 0 && Boolean(res.stdout.trim())
}

async function resolveBranchRef(repoPath: string, branchName: string): Promise<string | null> {
  const clean = branchName.trim()
  if (!clean || !isValidBaseRef(clean)) return null
  const candidates = clean.startsWith('origin/')
    ? [clean, clean.slice('origin/'.length)]
    : [`origin/${clean}`, clean]
  for (const candidate of candidates) {
    if (await refExists(repoPath, candidate)) return candidate
  }
  return null
}

async function hasRemoteOrigin(repoPath: string): Promise<boolean> {
  const res = await runGit(repoPath, ['remote', 'get-url', 'origin'])
  return res.code === 0 && Boolean(res.stdout.trim())
}

async function listUnmergedFiles(repoPath: string): Promise<string[]> {
  const res = await runGit(repoPath, ['diff', '--name-only', '--diff-filter=U'])
  if (res.code !== 0) return []
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

export async function detectGitOperationState(repoPath: string): Promise<RepoGitOperationState> {
  if (!repoPath || !fs.existsSync(path.join(repoPath, '.git'))) {
    return {
      inProgress: null,
      conflictedFiles: [],
      dirty: false,
      dirtyFiles: [],
      currentBranch: null,
      headSha: null,
    }
  }

  const [branchRes, headRes, statusRes, mergeHead, cherryHead, rebaseHead, conflictedFiles] = await Promise.all([
    runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(repoPath, ['rev-parse', 'HEAD']),
    runGit(repoPath, ['status', '--porcelain']),
    resolveGitPath(repoPath, 'MERGE_HEAD'),
    resolveGitPath(repoPath, 'CHERRY_PICK_HEAD'),
    resolveGitPath(repoPath, 'REBASE_HEAD'),
    listUnmergedFiles(repoPath),
  ])

  let inProgress: InProgressGitOperation = null
  if (mergeHead && fs.existsSync(mergeHead)) inProgress = 'merge'
  else if (cherryHead && fs.existsSync(cherryHead)) inProgress = 'cherry-pick'
  else if (rebaseHead && fs.existsSync(rebaseHead)) inProgress = 'rebase'

  const dirtyFiles =
    statusRes.code === 0
      ? statusRes.stdout
          .split(/\r?\n/)
          .map((line) => line.trimEnd())
          .filter(Boolean)
      : []

  return {
    inProgress,
    conflictedFiles,
    dirty: dirtyFiles.length > 0,
    dirtyFiles,
    currentBranch: branchRes.code === 0 ? branchRes.stdout.trim() || null : null,
    headSha: headRes.code === 0 ? headRes.stdout.trim() || null : null,
  }
}

export async function scanRepoTags(
  repoPath: string,
  options?: { fetch?: boolean; policy?: WorkflowPolicy },
): Promise<RepoTagScanResult> {
  const policy = options?.policy ?? readWorkflowPolicy()
  const warnings: string[] = []
  let fetched = false

  if (!repoPath || !fs.existsSync(path.join(repoPath, '.git'))) {
    return {
      latestQcTag: null,
      previousStableProdTag: null,
      qcTags: [],
      prodTags: [],
      fetched: false,
      warnings: ['Không thấy thư mục git của repo'],
    }
  }

  if (options?.fetch && (await hasRemoteOrigin(repoPath))) {
    const fetchRes = await runGit(repoPath, ['fetch', 'origin', '--tags', '--prune-tags'])
    if (fetchRes.code === 0) fetched = true
    else warnings.push(`Không thể fetch tags từ origin: ${(fetchRes.stderr || 'lỗi mạng/quyền').trim()}`)
  }

  const tagRes = await runGit(repoPath, [
    'for-each-ref',
    '--sort=-creatordate',
    '--format=%(refname:short)',
    'refs/tags',
  ])
  if (tagRes.code !== 0) {
    warnings.push((tagRes.stderr || 'Không đọc được danh sách tag').trim())
    return {
      latestQcTag: null,
      previousStableProdTag: null,
      qcTags: [],
      prodTags: [],
      fetched,
      warnings,
    }
  }

  const allTags = tagRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const qcTags = allTags.filter((tag) => isValidQcTag(tag, policy))
  const prodTags = allTags.filter((tag) => isValidProdTag(tag, policy))

  return {
    latestQcTag: qcTags[0] ?? null,
    previousStableProdTag: prodTags[0] ?? null,
    qcTags: qcTags.slice(0, 15),
    prodTags: prodTags.slice(0, 15),
    fetched,
    warnings,
  }
}

async function isAncestor(repoPath: string, maybeAncestor: string, descendant: string): Promise<boolean> {
  const res = await runGit(repoPath, ['merge-base', '--is-ancestor', maybeAncestor, descendant])
  return res.code === 0
}

/**
 * Kiểm tra chính xác xem nhánh `branchName` có bị nhiễm commit từ `develop` hay không.
 * Chống báo giả:
 * - Nếu `staging` đã được merge vào `develop`, các commit từ `staging` bị loại trừ qua `^<stagingRef>`.
 * - Nếu nhánh `branchName` sạch nhưng đã được merge vào `develop`, commit riêng của `branchName` nằm ở
 *   parent thứ 2 của merge commit trên `develop` (không nằm trên `--first-parent` của `develop`),
 *   nên không bị gán nhầm là commit nhiễm từ `develop`.
 */
export async function auditBranchContamination(
  repoPath: string,
  branchName: string,
  policyInput?: WorkflowPolicy,
): Promise<BranchContaminationAudit> {
  const policy = policyInput ?? readWorkflowPolicy()
  const warnings: string[] = []
  const targetBranch = branchName.trim()

  const stagingRef = await resolveBranchRef(repoPath, policy.branches.staging)
  const developRef = await resolveBranchRef(repoPath, policy.branches.develop)

  const branchExists = await refExists(repoPath, targetBranch)

  if (!stagingRef) {
    return {
      branchName: targetBranch,
      branchExists,
      stagingRef: null,
      developRef,
      clean: true,
      reason: 'missing_refs',
      suspiciousCommits: [],
      aheadOfStagingCount: 0,
      ownCommitCount: 0,
      recommendedAction: branchExists ? 'none' : 'create_branch',
      warnings: [`Không tìm thấy nhánh staging (${policy.branches.staging}) để đối chiếu.`],
    }
  }

  if (!branchExists) {
    return {
      branchName: targetBranch,
      branchExists: false,
      stagingRef,
      developRef,
      clean: true,
      reason: 'missing_refs',
      suspiciousCommits: [],
      aheadOfStagingCount: 0,
      ownCommitCount: 0,
      recommendedAction: 'create_branch',
      warnings: [`Nhánh "${targetBranch}" chưa tồn tại ở local.`],
    }
  }

  const [aheadRes, ownRes] = await Promise.all([
    runGit(repoPath, ['rev-list', '--count', `${stagingRef}..${targetBranch}`]),
    runGit(repoPath, ['rev-list', '--count', '--no-merges', `${stagingRef}..${targetBranch}`]),
  ])
  const aheadOfStagingCount = aheadRes.code === 0 ? Math.max(0, Number.parseInt(aheadRes.stdout.trim(), 10) || 0) : 0
  const ownCommitCount = ownRes.code === 0 ? Math.max(0, Number.parseInt(ownRes.stdout.trim(), 10) || 0) : 0

  if (!developRef) {
    return {
      branchName: targetBranch,
      branchExists: true,
      stagingRef,
      developRef: null,
      clean: true,
      reason: 'missing_refs',
      suspiciousCommits: [],
      aheadOfStagingCount,
      ownCommitCount,
      recommendedAction: 'none',
      warnings: [`Không tìm thấy nhánh develop (${policy.branches.develop}) để kiểm tra nhiễm nhánh.`],
    }
  }

  // Tập các commit nằm trên mainline (--first-parent) của develop nhưng chưa có ở staging.
  const devMainlineRes = await runGit(repoPath, ['rev-list', '--first-parent', `${stagingRef}..${developRef}`])
  const devAllExclusiveRes = await runGit(repoPath, ['rev-list', `${stagingRef}..${developRef}`])
  const devMainlineSet = new Set(
    devMainlineRes.code === 0 ? devMainlineRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [],
  )
  const devExclusiveSet = new Set(
    devAllExclusiveRes.code === 0 ? devAllExclusiveRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [],
  )

  const branchCommitsRes = await runGit(repoPath, [
    'rev-list',
    '--format=%H\t%s',
    `${stagingRef}..${targetBranch}`,
  ])
  const branchCommits = new Map<string, string>()
  if (branchCommitsRes.code === 0) {
    for (const line of branchCommitsRes.stdout.split(/\r?\n/)) {
      if (!line || line.startsWith('commit ')) continue
      const tab = line.indexOf('\t')
      if (tab === -1) continue
      branchCommits.set(line.slice(0, tab).trim(), line.slice(tab + 1).trim())
    }
  }

  const suspiciousMap = new Map<string, string>()
  let hasDevelopMergeCommit = false
  let hasMainlineDevelopCommit = false

  // 1. Quét merge commits trên `staging..targetBranch`: kiểm tra secondary parent có mang commit từ develop \ staging không.
  const mergeParentsRes = await runGit(repoPath, ['rev-list', '--merges', '--parents', `${stagingRef}..${targetBranch}`])
  if (mergeParentsRes.code === 0) {
    for (const line of mergeParentsRes.stdout.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/).filter(Boolean)
      if (parts.length < 3) continue
      const mergeSha = parts[0]
      // Ignore merge commits already belonging to develop mainline (indicates branched_from_develop instead).
      if (devMainlineSet.has(mergeSha)) continue
      const secondaryParents = parts.slice(2)
      for (const parentSha of secondaryParents) {
        if (await isAncestor(repoPath, parentSha, stagingRef)) {
          continue
        }
        const parentExclusiveRes = await runGit(repoPath, ['rev-list', `${stagingRef}..${parentSha}`])
        const parentExclusiveShas =
          parentExclusiveRes.code === 0
            ? parentExclusiveRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
            : []
        const overlapsDevelop =
          devMainlineSet.has(parentSha) ||
          parentExclusiveShas.some((sha) => devMainlineSet.has(sha) || devExclusiveSet.has(sha))
        const mergeSubject = branchCommits.get(mergeSha) ?? ''
        const mergeSubjectMentionsDevelop =
          new RegExp(`\\b${policy.branches.develop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(
            mergeSubject,
          ) && /\bmerge\b/i.test(mergeSubject)

        if (overlapsDevelop || mergeSubjectMentionsDevelop) {
          hasDevelopMergeCommit = true
          suspiciousMap.set(mergeSha, mergeSubject || `Merge commit ${mergeSha.slice(0, 7)} từ ${policy.branches.develop}`)
        }
      }
    }
  }

  // 2. Phát hiện nhánh tạo thẳng từ develop (trên branch có commit nằm trên mainline develop \ staging).
  for (const [sha, subject] of branchCommits.entries()) {
    if (devMainlineSet.has(sha)) {
      hasMainlineDevelopCommit = true
      suspiciousMap.set(sha, subject)
    }
  }

  const suspiciousCommits = Array.from(suspiciousMap.entries())
    .slice(0, 12)
    .map(([sha, subject]) => ({ sha, subject }))

  const clean = suspiciousCommits.length === 0
  const reason: ContaminationReason = clean
    ? 'clean'
    : hasDevelopMergeCommit
      ? 'develop_merged'
      : 'branched_from_develop'

  return {
    branchName: targetBranch,
    branchExists: true,
    stagingRef,
    developRef,
    clean,
    reason,
    suspiciousCommits,
    aheadOfStagingCount,
    ownCommitCount,
    recommendedAction: clean ? 'none' : 'rebuild_v2',
    warnings,
  }
}

export async function createGuardedBranch(opts: {
  repoPath: string
  branchName: string
  isHotfix?: boolean
  explicitBaseRef?: string
  fetch?: boolean
  allowExisting?: boolean
  policy?: WorkflowPolicy
}): Promise<GuardedBranchResult> {
  const policy = opts.policy ?? readWorkflowPolicy()
  const branchName = opts.branchName.trim()
  const log: string[] = []

  if (!isValidBaseRef(branchName) || !isBranchAllowedByPolicy(branchName, policy)) {
    return {
      status: 'invalid_branch',
      branchName,
      baseRef: null,
      headSha: null,
      dirtyFiles: [],
      contamination: null,
      tagScan: null,
      log,
      message: `Tên nhánh "${branchName}" không hợp lệ theo Workflow Policy (cho phép: ${policy.branches.allowedPrefixes.join(', ')}).`,
    }
  }

  const state = await detectGitOperationState(opts.repoPath)
  if (state.inProgress) {
    return {
      status: 'dirty',
      branchName,
      baseRef: null,
      headSha: state.headSha,
      dirtyFiles: state.conflictedFiles.length > 0 ? state.conflictedFiles : state.dirtyFiles,
      contamination: null,
      tagScan: null,
      log,
      message: `Repo đang có thao tác ${state.inProgress} dở dang. Hãy giải quyết hoặc Abort trước khi đổi nhánh.`,
    }
  }

  if (state.dirty) {
    return {
      status: 'dirty',
      branchName,
      baseRef: null,
      headSha: state.headSha,
      dirtyFiles: state.dirtyFiles,
      contamination: null,
      tagScan: null,
      log,
      message: `Repo đang có ${state.dirtyFiles.length} file thay đổi chưa commit. Hãy commit/stash trước khi tạo nhánh mới.`,
    }
  }

  if (opts.fetch !== false && (await hasRemoteOrigin(opts.repoPath))) {
    const fetchRes = await runGit(opts.repoPath, ['fetch', 'origin', '--tags'])
    log.push(`git fetch origin --tags (code=${fetchRes.code})`)
  }

  const tagScan = await scanRepoTags(opts.repoPath, { fetch: false, policy })

  let baseRef: string | null = null
  if (opts.explicitBaseRef?.trim()) {
    const explicit = opts.explicitBaseRef.trim()
    if (!isValidBaseRef(explicit)) {
      return {
        status: 'missing_base_ref',
        branchName,
        baseRef: explicit,
        headSha: state.headSha,
        dirtyFiles: [],
        contamination: null,
        tagScan,
        log,
        message: `Nhánh gốc / tag "${explicit}" không hợp lệ.`,
      }
    }
    baseRef = (await refExists(opts.repoPath, explicit)) ? explicit : await resolveBranchRef(opts.repoPath, explicit)
  } else if (opts.isHotfix) {
    baseRef = tagScan.previousStableProdTag
    if (!baseRef) {
      return {
        status: 'missing_base_ref',
        branchName,
        baseRef: null,
        headSha: state.headSha,
        dirtyFiles: [],
        contamination: null,
        tagScan,
        log,
        message: `Không tìm thấy Prod tag (${policy.tags.prodPattern}) để tạo nhánh hotfix.`,
      }
    }
  } else {
    baseRef = await resolveBranchRef(opts.repoPath, policy.branches.staging)
  }

  if (!baseRef) {
    return {
      status: 'missing_base_ref',
      branchName,
      baseRef: null,
      headSha: state.headSha,
      dirtyFiles: [],
      contamination: null,
      tagScan,
      log,
      message: `Không tìm thấy nhánh gốc "${policy.branches.staging}" ở local hoặc origin.`,
    }
  }

  const existsLocal = await refExists(opts.repoPath, `refs/heads/${branchName}`)
  if (existsLocal) {
    if (opts.allowExisting === false) {
      return {
        status: 'exists',
        branchName,
        baseRef,
        headSha: state.headSha,
        dirtyFiles: [],
        contamination: await auditBranchContamination(opts.repoPath, branchName, policy),
        tagScan,
        log,
        message: `Nhánh "${branchName}" đã tồn tại ở local.`,
      }
    }
    const checkoutRes = await runGit(opts.repoPath, ['checkout', branchName])
    log.push(`git checkout ${branchName} (code=${checkoutRes.code})`)
    if (checkoutRes.code !== 0) {
      return {
        status: 'error',
        branchName,
        baseRef,
        headSha: state.headSha,
        dirtyFiles: [],
        contamination: null,
        tagScan,
        log,
        message: (checkoutRes.stderr || 'git checkout thất bại').trim(),
      }
    }
    const head = (await runGit(opts.repoPath, ['rev-parse', 'HEAD'])).stdout.trim() || null
    const contamination = await auditBranchContamination(opts.repoPath, branchName, policy)
    return {
      status: 'checked_out',
      branchName,
      baseRef,
      headSha: head,
      dirtyFiles: [],
      contamination,
      tagScan,
      log,
      message: `Đã chuyển sang nhánh "${branchName}".`,
    }
  }

  const createRes = await runGit(opts.repoPath, ['checkout', '-b', branchName, baseRef])
  log.push(`git checkout -b ${branchName} ${baseRef} (code=${createRes.code})`)
  if (createRes.code !== 0) {
    return {
      status: 'error',
      branchName,
      baseRef,
      headSha: state.headSha,
      dirtyFiles: [],
      contamination: null,
      tagScan,
      log,
      message: (createRes.stderr || 'Không tạo được nhánh mới').trim(),
    }
  }
  const head = (await runGit(opts.repoPath, ['rev-parse', 'HEAD'])).stdout.trim() || null
  const contamination = await auditBranchContamination(opts.repoPath, branchName, policy)

  return {
    status: 'created',
    branchName,
    baseRef,
    headSha: head,
    dirtyFiles: [],
    contamination,
    tagScan,
    log,
    message: `Đã tạo nhánh "${branchName}" sạch từ "${baseRef}".`,
  }
}

export async function createConflictBranch(opts: {
  repoPath: string
  sourceBranch?: string
  targetBranch?: string
  conflictSuffix?: string
  fetch?: boolean
  policy?: WorkflowPolicy
}): Promise<ConflictBranchResult> {
  const policy = opts.policy ?? readWorkflowPolicy()
  const log: string[] = []
  const state = await detectGitOperationState(opts.repoPath)
  const sourceBranch = opts.sourceBranch?.trim() || state.currentBranch || ''

  if (!sourceBranch || !isValidBaseRef(sourceBranch)) {
    return {
      status: 'missing_ref',
      sourceBranch,
      conflictBranch: '',
      targetRef: '',
      headSha: state.headSha,
      conflictedFiles: [],
      instructions: [],
      log,
      message: 'Không xác định được nhánh nguồn hợp lệ.',
    }
  }

  if (state.inProgress || state.dirty) {
    return {
      status: 'dirty',
      sourceBranch,
      conflictBranch: '',
      targetRef: '',
      headSha: state.headSha,
      conflictedFiles: state.conflictedFiles,
      instructions: [],
      log,
      message: 'Repo đang có thay đổi chưa commit hoặc thao tác Git dở dang.',
    }
  }

  const suffix = (opts.conflictSuffix?.trim() || policy.branches.conflictSuffix).toLowerCase()
  const conflictBranch = sourceBranch.endsWith(suffix) ? sourceBranch : `${sourceBranch}${suffix}`
  if (!isValidBaseRef(conflictBranch) || !isBranchAllowedByPolicy(conflictBranch, policy)) {
    return {
      status: 'invalid_branch',
      sourceBranch,
      conflictBranch,
      targetRef: '',
      headSha: state.headSha,
      conflictedFiles: [],
      instructions: [],
      log,
      message: `Tên nhánh conflict "${conflictBranch}" không khớp chuẩn Workflow Policy.`,
    }
  }

  if (opts.fetch !== false && (await hasRemoteOrigin(opts.repoPath))) {
    const fetchRes = await runGit(opts.repoPath, ['fetch', 'origin'])
    log.push(`git fetch origin (code=${fetchRes.code})`)
  }

  const targetRef = await resolveBranchRef(repoPathOrTarget(opts.repoPath), opts.targetBranch?.trim() || policy.branches.develop)
  if (!targetRef) {
    return {
      status: 'missing_ref',
      sourceBranch,
      conflictBranch,
      targetRef: opts.targetBranch?.trim() || policy.branches.develop,
      headSha: state.headSha,
      conflictedFiles: [],
      instructions: [],
      log,
      message: `Không tìm thấy nhánh "${opts.targetBranch?.trim() || policy.branches.develop}" để merge giải quyết conflict.`,
    }
  }

  const conflictExists = await refExists(opts.repoPath, `refs/heads/${conflictBranch}`)
  const checkoutRes = conflictExists
    ? await runGit(opts.repoPath, ['checkout', conflictBranch])
    : await runGit(opts.repoPath, ['checkout', '-b', conflictBranch, sourceBranch])
  log.push(
    conflictExists
      ? `git checkout ${conflictBranch} (code=${checkoutRes.code})`
      : `git checkout -b ${conflictBranch} ${sourceBranch} (code=${checkoutRes.code})`,
  )
  if (checkoutRes.code !== 0) {
    return {
      status: 'error',
      sourceBranch,
      conflictBranch,
      targetRef,
      headSha: state.headSha,
      conflictedFiles: [],
      instructions: [],
      log,
      message: (checkoutRes.stderr || 'Không thể checkout nhánh conflict').trim(),
    }
  }

  const mergeRes = await runGit(opts.repoPath, ['merge', '--no-edit', targetRef])
  log.push(`git merge --no-edit ${targetRef} (code=${mergeRes.code})`)
  const conflictedFiles = await listUnmergedFiles(opts.repoPath)
  const afterState = await detectGitOperationState(opts.repoPath)

  if (mergeRes.code === 0) {
    return {
      status: 'merged_clean',
      sourceBranch,
      conflictBranch,
      targetRef,
      headSha: afterState.headSha,
      conflictedFiles: [],
      instructions: [
        `Nhánh "${conflictBranch}" đã merge "${targetRef}" sạch sẽ.`,
        `Push nhánh "${conflictBranch}" để tạo MR vào ${policy.branches.develop}, giữ nguyên "${sourceBranch}" sạch để MR vào ${policy.branches.staging}.`,
      ],
      log,
      message: `Đã tách "${conflictBranch}" và merge "${targetRef}" không conflict.`,
    }
  }

  if (conflictedFiles.length > 0 || afterState.inProgress === 'merge') {
    return {
      status: 'conflict_ready_for_ide',
      sourceBranch,
      conflictBranch,
      targetRef,
      headSha: afterState.headSha,
      conflictedFiles,
      instructions: [
        `Đang dừng an toàn tại trạng thái merge conflict trên "${conflictBranch}" (nhánh gốc "${sourceBranch}" vẫn nguyên vẹn).`,
        'Mở IDE xử lý conflict ở các file bên dưới, sau đó stage & commit để hoàn tất merge — hoặc bấm Abort Merge để quay lại.',
      ],
      log,
      message: `Có ${conflictedFiles.length} file conflict khi merge ${targetRef} vào ${conflictBranch}. Hãy xử lý trong IDE.`,
    }
  }

  return {
    status: 'error',
    sourceBranch,
    conflictBranch,
    targetRef,
    headSha: afterState.headSha,
    conflictedFiles: [],
    instructions: [],
    log,
    message: (mergeRes.stderr || mergeRes.stdout || 'Merge thất bại').trim(),
  }
}

function repoPathOrTarget(repoPath: string): string {
  return repoPath
}

export async function rebuildCleanBranchV2(opts: {
  repoPath: string
  sourceBranch?: string
  baseRef?: string
  commitShas?: string[]
  rebuildSuffix?: string
  fetch?: boolean
  policy?: WorkflowPolicy
}): Promise<RebuildV2Result> {
  const policy = opts.policy ?? readWorkflowPolicy()
  const log: string[] = []
  const state = await detectGitOperationState(opts.repoPath)
  const sourceBranch = opts.sourceBranch?.trim() || state.currentBranch || ''

  if (!sourceBranch || !isValidBaseRef(sourceBranch)) {
    return {
      status: 'missing_ref',
      sourceBranch,
      v2Branch: '',
      baseRef: '',
      headSha: state.headSha,
      appliedCommits: [],
      pendingCommits: [],
      conflictingCommit: null,
      conflictedFiles: [],
      instructions: [],
      log,
      message: 'Không xác định được nhánh nguồn hợp lệ.',
    }
  }

  if (state.inProgress || state.dirty) {
    return {
      status: 'dirty',
      sourceBranch,
      v2Branch: '',
      baseRef: '',
      headSha: state.headSha,
      appliedCommits: [],
      pendingCommits: [],
      conflictingCommit: null,
      conflictedFiles: state.conflictedFiles,
      instructions: [],
      log,
      message: 'Repo đang có thay đổi chưa commit hoặc thao tác Git dở dang.',
    }
  }

  const suffix = (opts.rebuildSuffix?.trim() || policy.branches.cleanRebuildSuffix).toLowerCase()
  const conflictSuffix = policy.branches.conflictSuffix.toLowerCase()
  const stripped = sourceBranch.endsWith(conflictSuffix)
    ? sourceBranch.slice(0, -conflictSuffix.length)
    : sourceBranch
  const v2Branch = stripped.endsWith(suffix) ? stripped : `${stripped}${suffix}`
  if (!isValidBaseRef(v2Branch) || !isBranchAllowedByPolicy(v2Branch, policy)) {
    return {
      status: 'invalid_branch',
      sourceBranch,
      v2Branch,
      baseRef: '',
      headSha: state.headSha,
      appliedCommits: [],
      pendingCommits: [],
      conflictingCommit: null,
      conflictedFiles: [],
      instructions: [],
      log,
      message: `Tên nhánh "${v2Branch}" không khớp chuẩn Workflow Policy.`,
    }
  }

  if (opts.fetch !== false && (await hasRemoteOrigin(opts.repoPath))) {
    const fetchRes = await runGit(opts.repoPath, ['fetch', 'origin'])
    log.push(`git fetch origin (code=${fetchRes.code})`)
  }

  const baseRef = await resolveBranchRef(opts.repoPath, opts.baseRef?.trim() || policy.branches.staging)
  if (!baseRef) {
    return {
      status: 'missing_ref',
      sourceBranch,
      v2Branch,
      baseRef: opts.baseRef?.trim() || policy.branches.staging,
      headSha: state.headSha,
      appliedCommits: [],
      pendingCommits: [],
      conflictingCommit: null,
      conflictedFiles: [],
      instructions: [],
      log,
      message: `Không tìm thấy nhánh "${opts.baseRef?.trim() || policy.branches.staging}" để dựng lại nhánh sạch.`,
    }
  }

  let shas = (opts.commitShas ?? []).map((s) => s.trim()).filter((s) => /^[0-9a-fA-F]{7,40}$/.test(s))
  if (shas.length === 0) {
    const audit = await auditBranchContamination(opts.repoPath, sourceBranch, policy)
    const developRef = await resolveBranchRef(opts.repoPath, policy.branches.develop)
    const excludeSet = new Set<string>()
    if (developRef) {
      const devArgs =
        audit.reason === 'branched_from_develop'
          ? ['rev-list', `${baseRef}..${developRef}`]
          : ['rev-list', '--first-parent', `${baseRef}..${developRef}`]
      const devRes = await runGit(opts.repoPath, devArgs)
      if (devRes.code === 0) {
        for (const line of devRes.stdout.split(/\r?\n/)) {
          const sha = line.trim()
          if (sha) excludeSet.add(sha)
        }
      }
    }
    const listRes = await runGit(opts.repoPath, [
      'rev-list',
      '--reverse',
      '--first-parent',
      '--no-merges',
      `${baseRef}..${sourceBranch}`,
    ])
    if (listRes.code === 0) {
      shas = listRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((sha) => Boolean(sha) && !excludeSet.has(sha))
    }
  }

  if (shas.length === 0) {
    return {
      status: 'no_commits',
      sourceBranch,
      v2Branch,
      baseRef,
      headSha: state.headSha,
      appliedCommits: [],
      pendingCommits: [],
      conflictingCommit: null,
      conflictedFiles: [],
      instructions: [],
      log,
      message: `Không có commit riêng nào trên "${sourceBranch}" ngoài "${baseRef}" để cherry-pick.`,
    }
  }

  const v2Exists = await refExists(opts.repoPath, `refs/heads/${v2Branch}`)
  if (v2Exists) {
    return {
      status: 'error',
      sourceBranch,
      v2Branch,
      baseRef,
      headSha: state.headSha,
      appliedCommits: [],
      pendingCommits: shas,
      conflictingCommit: null,
      conflictedFiles: [],
      instructions: [],
      log,
      message: `Nhánh "${v2Branch}" đã tồn tại ở local.`,
    }
  }

  const checkoutRes = await runGit(opts.repoPath, ['checkout', '-b', v2Branch, baseRef])
  log.push(`git checkout -b ${v2Branch} ${baseRef} (code=${checkoutRes.code})`)
  if (checkoutRes.code !== 0) {
    return {
      status: 'error',
      sourceBranch,
      v2Branch,
      baseRef,
      headSha: state.headSha,
      appliedCommits: [],
      pendingCommits: shas,
      conflictingCommit: null,
      conflictedFiles: [],
      instructions: [],
      log,
      message: (checkoutRes.stderr || 'Không thể tạo nhánh -v2').trim(),
    }
  }

  const appliedCommits: string[] = []
  for (let i = 0; i < shas.length; i += 1) {
    const sha = shas[i]
    const cpRes = await runGit(opts.repoPath, ['cherry-pick', sha])
    log.push(`git cherry-pick ${sha.slice(0, 7)} (code=${cpRes.code})`)
    if (cpRes.code === 0) {
      appliedCommits.push(sha)
      continue
    }
    const conflictedFiles = await listUnmergedFiles(opts.repoPath)
    const afterState = await detectGitOperationState(opts.repoPath)
    if (conflictedFiles.length > 0 || afterState.inProgress === 'cherry-pick') {
      return {
        status: 'conflict_ready_for_ide',
        sourceBranch,
        v2Branch,
        baseRef,
        headSha: afterState.headSha,
        appliedCommits,
        pendingCommits: shas.slice(i),
        conflictingCommit: sha,
        conflictedFiles,
        instructions: [
          `Cherry-pick commit ${sha.slice(0, 7)} bị conflict trên "${v2Branch}".`,
          'Mở IDE sửa conflict rồi `git cherry-pick --continue`, hoặc bấm Abort để hủy cherry-pick an toàn.',
        ],
        log,
        message: `Conflict khi cherry-pick ${sha.slice(0, 7)} vào "${v2Branch}".`,
      }
    }
    return {
      status: 'error',
      sourceBranch,
      v2Branch,
      baseRef,
      headSha: afterState.headSha,
      appliedCommits,
      pendingCommits: shas.slice(i),
      conflictingCommit: sha,
      conflictedFiles: [],
      instructions: [],
      log,
      message: (cpRes.stderr || cpRes.stdout || 'Cherry-pick thất bại').trim(),
    }
  }

  const headSha = (await runGit(opts.repoPath, ['rev-parse', 'HEAD'])).stdout.trim() || null
  return {
    status: 'rebuilt_clean',
    sourceBranch,
    v2Branch,
    baseRef,
    headSha,
    appliedCommits,
    pendingCommits: [],
    conflictingCommit: null,
    conflictedFiles: [],
    instructions: [
      `Đã dựng lại nhánh sạch "${v2Branch}" từ "${baseRef}" với ${appliedCommits.length} commit.`,
      `Nhánh "${v2Branch}" sẵn sàng để tạo MR vào ${policy.branches.staging}.`,
    ],
    log,
    message: `Đã cherry-pick thành công ${appliedCommits.length} commit lên nhánh sạch "${v2Branch}".`,
  }
}

export async function abortGitOperation(repoPath: string): Promise<AbortGitOperationResult> {
  const state = await detectGitOperationState(repoPath)
  if (!state.inProgress) {
    return {
      status: 'nothing_to_abort',
      abortedType: null,
      currentBranch: state.currentBranch,
      cleanAfterAbort: !state.dirty,
      message: 'Repo không có thao tác merge/cherry-pick/rebase nào đang dở dang.',
    }
  }

  const args =
    state.inProgress === 'merge'
      ? ['merge', '--abort']
      : state.inProgress === 'cherry-pick'
        ? ['cherry-pick', '--abort']
        : ['rebase', '--abort']
  const res = await runGit(repoPath, args)
  const after = await detectGitOperationState(repoPath)
  if (res.code !== 0) {
    return {
      status: 'error',
      abortedType: state.inProgress,
      currentBranch: after.currentBranch,
      cleanAfterAbort: !after.dirty && after.inProgress === null,
      message: (res.stderr || `Không thể abort ${state.inProgress}`).trim(),
    }
  }

  return {
    status: 'aborted',
    abortedType: state.inProgress,
    currentBranch: after.currentBranch,
    cleanAfterAbort: after.inProgress === null && after.conflictedFiles.length === 0,
    message: `Đã abort ${state.inProgress} an toàn trên nhánh "${after.currentBranch ?? 'HEAD'}".`,
  }
}

const COMMIT_PREFIX_RE = /^(feat|fix|chore|refactor|test|docs|style|perf|build|ci)(\([^)]+\))?:\s+/i

export async function auditStagingCommits(
  repoPath: string,
  opts?: { branchName?: string; expectedIssueKey?: string; policy?: WorkflowPolicy },
): Promise<StagingCommitAuditResult> {
  const policy = opts?.policy ?? readWorkflowPolicy()
  const warnings: string[] = []
  const state = await detectGitOperationState(repoPath)
  const branchName = opts?.branchName?.trim() || state.currentBranch || ''
  const stagingRef = await resolveBranchRef(repoPath, policy.branches.staging)

  if (!branchName || !stagingRef) {
    return {
      branchName,
      stagingRef,
      clean: false,
      commits: [],
      warnings: ['Thiếu nhánh nguồn hoặc nhánh staging để rà commit trước khi lên Staging.'],
    }
  }

  const logRes = await runGit(repoPath, [
    'log',
    `${stagingRef}..${branchName}`,
    '--format=%H\t%h\t%P\t%cI\t%s',
  ])
  if (logRes.code !== 0) {
    return {
      branchName,
      stagingRef,
      clean: false,
      commits: [],
      warnings: [(logRes.stderr || 'Không đọc được lịch sử commit').trim()],
    }
  }

  const nowMs = Date.now()
  const maxAgeDays = policy.approvals.maxCommitAgeWarningDays
  const expectedKeyUpper = opts?.expectedIssueKey?.trim().toUpperCase() || ''
  const commits: StagingCommitAuditItem[] = []

  for (const line of logRes.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue
    const [sha, shortSha, parentsRaw, dateIso, ...subjectParts] = line.split('\t')
    const subject = subjectParts.join('\t').trim()
    const parents = (parentsRaw ?? '').trim().split(/\s+/).filter(Boolean)
    const isMerge = parents.length > 1
    const dateMs = Date.parse(dateIso || '')
    const ageDays = Number.isFinite(dateMs) ? Math.max(0, Math.floor((nowMs - dateMs) / 86_400_000)) : 0
    const matchesPrefix = COMMIT_PREFIX_RE.test(subject)
    const mentionsIssueKey = expectedKeyUpper ? subject.toUpperCase().includes(expectedKeyUpper) : true
    const itemWarnings: string[] = []

    if (isMerge) itemWarnings.push('Commit merge — nên tách nhánh -v2 nếu kéo từ develop.')
    if (!matchesPrefix) itemWarnings.push('Thiếu prefix chuẩn (feat:/fix:/chore:).')
    if (ageDays > maxAgeDays) itemWarnings.push(`Commit cũ (${ageDays} ngày > ${maxAgeDays} ngày).`)

    commits.push({
      sha,
      shortSha,
      subject,
      authorDate: dateIso,
      ageDays,
      isMerge,
      matchesPrefix,
      mentionsIssueKey,
      warnings: itemWarnings,
    })
  }

  const contamination = await auditBranchContamination(repoPath, branchName, policy)
  if (!contamination.clean) {
    warnings.push(`Nhánh "${branchName}" có dấu hiệu nhiễm ${policy.branches.develop} (${contamination.suspiciousCommits.length} commit).`)
  }
  const hasMergeCommits = commits.some((c) => c.isMerge)
  if (hasMergeCommits) warnings.push('Có commit merge trong dải commit đẩy lên Staging.')

  return {
    branchName,
    stagingRef,
    clean: contamination.clean && warnings.length === 0,
    commits,
    warnings,
  }
}

export async function getBranchChangedFiles(
  repoPath: string,
  baseRef: string | null,
  targetBranch: string | null,
): Promise<string[]> {
  if (!repoPath || !fs.existsSync(path.join(repoPath, '.git'))) return []
  const target = targetBranch?.trim() || 'HEAD'
  if (baseRef) {
    const diffRes = await runGit(repoPath, ['diff', '--name-only', `${baseRef}...${target}`])
    if (diffRes.code === 0) {
      return diffRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    }
  }
  const showRes = await runGit(repoPath, ['diff-tree', '--no-commit-id', '--name-only', '-r', target])
  if (showRes.code !== 0) return []
  return showRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

export async function pushGitBranch(
  repoPath: string,
  branchName: string,
): Promise<{ pushed: boolean; message: string }> {
  const cleanBranch = branchName.trim()
  if (!cleanBranch || !isValidBaseRef(cleanBranch)) {
    return { pushed: false, message: `Tên nhánh không hợp lệ: "${branchName}"` }
  }
  const hasOrigin = await hasRemoteOrigin(repoPath)
  if (!hasOrigin) {
    return { pushed: false, message: 'Repo chưa có remote origin để push nhánh.' }
  }
  const res = await runGit(repoPath, ['push', '-u', 'origin', cleanBranch])
  if (res.code !== 0) {
    return { pushed: false, message: (res.stderr || res.stdout || 'git push thất bại').trim() }
  }
  return { pushed: true, message: `Đã push nhánh "${cleanBranch}" lên origin.` }
}

export async function createLocalGitTag(
  repoPath: string,
  input: { tagName: string; ref?: string; message?: string; push?: boolean },
): Promise<{ created: boolean; alreadyExisted: boolean; pushed: boolean; message: string }> {
  const tagName = input.tagName.trim()
  if (!tagName || !isValidBaseRef(tagName)) {
    return { created: false, alreadyExisted: false, pushed: false, message: `Tag không hợp lệ: "${input.tagName}"` }
  }
  const existing = await refExists(repoPath, `refs/tags/${tagName}`)
  let created = false
  if (!existing) {
    const refTarget = input.ref?.trim() || 'HEAD'
    const tagRes = await runGit(repoPath, [
      '-c',
      'tag.gpgSign=false',
      'tag',
      '-a',
      tagName,
      refTarget,
      '-m',
      input.message?.trim() || `Release tag ${tagName}`,
    ])
    if (tagRes.code !== 0) {
      return {
        created: false,
        alreadyExisted: false,
        pushed: false,
        message: (tagRes.stderr || 'Tạo git tag cục bộ thất bại').trim(),
      }
    }
    created = true
  }
  let pushed = false
  if (input.push && (await hasRemoteOrigin(repoPath))) {
    const pushRes = await runGit(repoPath, ['push', 'origin', tagName])
    pushed = pushRes.code === 0
  }
  return {
    created,
    alreadyExisted: existing,
    pushed,
    message: existing ? `Tag "${tagName}" đã tồn tại ở local.` : `Đã tạo tag "${tagName}".`,
  }
}

export type PreStagingGateCheck = {
  id: string
  label: string
  severity: 'pass' | 'warn' | 'fail'
  message: string
  blocking: boolean
}

export type PreStagingGateResult = {
  ready: boolean
  blocked: boolean
  repoPath: string
  branchName: string
  stagingRef: string | null
  stgFreezeActive: boolean
  stgFreezeReason: string | null
  pastCutoff: CutoffEvaluation
  contamination: BranchContaminationAudit
  foreignCommitsCount: number
  hasConflictInProgress: boolean
  checks: PreStagingGateCheck[]
  recommendedAction: 'create_staging_mr' | 'rebuild_v2' | 'wait_unfreeze' | 'resolve_conflicts'
}

export async function evaluatePreStagingGate(
  repoPath: string,
  opts?: {
    branchName?: string
    expectedIssueKey?: string
    conflictStatus?: ConflictStatus | null
    policy?: WorkflowPolicy
    now?: Date
  },
): Promise<PreStagingGateResult> {
  const policy = opts?.policy ?? readWorkflowPolicy()
  const now = opts?.now ?? new Date()
  const opState = await detectGitOperationState(repoPath)
  const branchName = opts?.branchName?.trim() || opState.currentBranch || ''
  const [contamination, stagingAudit] = await Promise.all([
    auditBranchContamination(repoPath, branchName || 'HEAD', policy),
    auditStagingCommits(repoPath, {
      branchName: branchName || 'HEAD',
      expectedIssueKey: opts?.expectedIssueKey,
      policy,
    }),
  ])

  const pastCutoff = isPastStagingCutoff(policy, now)
  const effectiveFreeze = resolveEffectiveStgFreeze(policy, getLiveActiveHotfixes())
  const stgFreezeActive = effectiveFreeze.active
  const stgFreezeReason = effectiveFreeze.reason
  const hasConflictInProgress =
    opState.inProgress !== null ||
    opState.conflictedFiles.length > 0 ||
    opts?.conflictStatus === 'conflict'

  const foreignCommitsCount = stagingAudit.commits.filter(
    (c) => c.isMerge || (opts?.expectedIssueKey ? !c.mentionsIssueKey : false),
  ).length

  const checks: PreStagingGateCheck[] = []

  // 1. STG Freeze lock
  if (stgFreezeActive) {
    checks.push({
      id: 'stg_freeze',
      label: 'STG Freeze đang bật',
      severity: 'fail',
      message: stgFreezeReason || 'Môi trường Staging đang tạm đóng băng (manualOverride).',
      blocking: true,
    })
  } else {
    checks.push({
      id: 'stg_freeze',
      label: 'Staging không Freeze',
      severity: 'pass',
      message: 'Chưa bật khóa STG Freeze.',
      blocking: false,
    })
  }

  // 2. Active Conflict / Merge in-progress
  if (hasConflictInProgress) {
    checks.push({
      id: 'conflict_in_progress',
      label: 'Đang có Conflict chưa giải quyết',
      severity: 'fail',
      message:
        opState.conflictedFiles.length > 0
          ? `Có ${opState.conflictedFiles.length} file conflict cần giải quyết trước khi tạo MR Staging.`
          : 'Phát hiện xung đột merge/conflict trên nhánh hiện tại.',
      blocking: true,
    })
  } else {
    checks.push({
      id: 'conflict_in_progress',
      label: 'Không conflict dở dang',
      severity: 'pass',
      message: 'Working tree không có conflict dở dang.',
      blocking: false,
    })
  }

  // 3. Develop contamination check (reusing false-positive-free auditBranchContamination)
  if (!contamination.clean) {
    checks.push({
      id: 'develop_contamination',
      label: 'Nhánh nhiễm develop',
      severity: 'fail',
      message: `Phát hiện ${contamination.suspiciousCommits.length} commit từ ${policy.branches.develop}. Hãy tách nhánh ${policy.branches.cleanRebuildSuffix} trước khi đẩy Staging.`,
      blocking: true,
    })
  } else {
    checks.push({
      id: 'develop_contamination',
      label: 'Nhánh sạch khỏi develop',
      severity: 'pass',
      message: `Nhánh không bị nhiễm commit từ ${policy.branches.develop}.`,
      blocking: false,
    })
  }

  // 4. Staging Cutoff warning / block
  if (pastCutoff.isPastCutoff) {
    checks.push({
      id: 'staging_cutoff',
      label: pastCutoff.shouldBlock ? 'Quá Cutoff Staging (Chặn)' : 'Quá mốc Cutoff Staging',
      severity: pastCutoff.shouldBlock ? 'fail' : 'warn',
      message: pastCutoff.reason || `Đã qua mốc cutoff ${pastCutoff.cutoffTimeLabel}.`,
      blocking: pastCutoff.shouldBlock,
    })
  } else {
    checks.push({
      id: 'staging_cutoff',
      label: 'Trong hạn Cutoff Staging',
      severity: 'pass',
      message: `Hiện tại (${pastCutoff.currentTimeLabel}) trước mốc cutoff ${pastCutoff.cutoffTimeLabel}.`,
      blocking: false,
    })
  }

  // 5. Foreign commits warning (cho phép tiếp tục nhưng cảnh báo vàng)
  if (foreignCommitsCount > 0) {
    checks.push({
      id: 'foreign_commits',
      label: `${foreignCommitsCount} commit lạ / merge trong dải Staging`,
      severity: 'warn',
      message: 'Có commit merge hoặc không gắn mã ticket trong dải commit vào Staging — kiểm tra lại nếu cần tách -v2.',
      blocking: false,
    })
  }

  const blocked = checks.some((c) => c.severity === 'fail' && c.blocking)
  const recommendedAction: PreStagingGateResult['recommendedAction'] = hasConflictInProgress
    ? 'resolve_conflicts'
    : !contamination.clean
      ? 'rebuild_v2'
      : stgFreezeActive || pastCutoff.shouldBlock
        ? 'wait_unfreeze'
        : 'create_staging_mr'

  return {
    ready: !blocked,
    blocked,
    repoPath,
    branchName,
    stagingRef: contamination.stagingRef,
    stgFreezeActive,
    stgFreezeReason,
    pastCutoff,
    contamination,
    foreignCommitsCount,
    hasConflictInProgress,
    checks,
    recommendedAction,
  }
}
