import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { getConfig, normalizeIssueKey } from '../config'
import {
  createMergeRequest,
  findLatestMergeRequest,
  resolveGitLabProjectId,
  resolveGitLabRuntimeConfig,
  type GitLabMergeRequestSummary,
} from '../connectors/gitlab.connector'
import { withActiveSubmission } from '../utils/active-submissions'
import { collectRuntimeSecretsList } from '../utils/diagnostics'
import {
  buildPostMortemMarkdown,
  buildRollbackRunbookMarkdown,
  computeHotfixSlaStatus,
  resolveEffectiveStgFreeze,
  validateHotfixMandatoryFields,
  type BackportBranchStatusItem,
  type EffectiveStgFreezeState,
  type HotfixMandatoryMeta,
  type HotfixMandatoryValidation,
  type HotfixSeverity,
  type HotfixSlaStatus,
  type LiveHotfixTicket,
  type RollbackRunbookResult,
} from '../utils/hotfix-rules'
import { ApiError, axiosFailure, createPatClient } from '../utils/http'
import { withFileLock, writeJsonAtomic } from '../utils/json-file'
import { detectSecrets, redactText } from '../utils/secret-guard'
import { buildBranchSlug } from '../utils/slugify'
import { computeWorkspaceRootHash } from '../utils/task-graph'
import type { WorkflowPolicy } from '../utils/workflow-policy'
import { invalidateActivityCache } from './activity.service'
import { createGuardedBranch, type GuardedBranchResult } from './git-guard.service'
import { getLiveActiveHotfixes, recordLocalMutation, type LocalMutationChange } from './jira-sync.service'
import { createNote, type NoteView } from './notes.service'
import {
  buildHydratedManifestDraft,
  getStoredManifest,
  listApprovedManifests,
  readReleaseManifestsLedger,
  resolveReleaseManifestsPath,
  type ReleaseManifestRecord,
} from './release-manifest.service'
import { invalidateReleaseReadinessCache } from './release-pack.service'
import { readWorkflowPolicy, saveWorkflowPolicy } from './workflow-policy.service'

const execFileAsync = promisify(execFile)

async function runGitSafe(repoPath: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: repoPath,
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 4 * 1024 * 1024,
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

export type ActiveHotfixItemView = {
  issueKey: string
  summary: string
  status: string
  severity: HotfixSeverity
  createdAt: string
  url: string | null
  sla: HotfixSlaStatus
  manifest: ReleaseManifestRecord | null
  hotfixMeta: HotfixMandatoryMeta | null
  mandatoryValidation: HotfixMandatoryValidation
}

export type RollbackCandidateSummary = {
  issueKey: string
  updatedAt: string
  servicesCount: number
  hasMigration: boolean
  previousProdTag: string | null
  qcTag: string | null
}

export type HotfixOverviewResponse = {
  enabled: boolean
  effectiveStgFreeze: EffectiveStgFreezeState
  activeHotfixes: ActiveHotfixItemView[]
  rollbackCandidates: RollbackCandidateSummary[]
  repos: Array<{ id: string; name: string; path: string }>
}

export type ThreeWayBackportInspection = {
  repoId: string | null
  repoPath: string
  issueKey: string | null
  commitHash: string | null
  complete3Way: boolean
  branches: BackportBranchStatusItem[]
  warnings: string[]
}

export type CreateBackportMrResult = {
  ok: boolean
  created: boolean
  targetBranchKey: 'staging' | 'develop'
  targetBranch: string
  mr: GitLabMergeRequestSummary | null
  fallbackCommand: string | null
  redactedCount: number
  warnings: string[]
}

export type FollowupRootCauseResult = {
  ok: boolean
  partialSuccess: boolean
  hotfixIssueKey: string
  createdKey: string
  createdUrl: string | null
  linked: boolean
  linkWarning: string | null
  redactedCount: number
}

export type PostMortemPlaybookResult = {
  ok: boolean
  noteId: string
  title: string
  mdRelativePath: string | null
  markdown: string
  redactedCount: number
}

export type HotfixServiceIo = {
  now?: () => Date
  readPolicy?: () => WorkflowPolicy
  savePolicy?: (patch: Parameters<typeof saveWorkflowPolicy>[0]) => Promise<WorkflowPolicy>
  getLiveHotfixes?: () => LiveHotfixTicket[]
  listManifests?: () => ReleaseManifestRecord[]
  getManifest?: (key: string) => ReleaseManifestRecord | null
  manifestsFileOverride?: string
  tasksRootOverride?: string
  getRepos?: () => Array<{ id: string; name: string; path: string }>
  getJiraBaseUrl?: () => string
  createGuardedBranchFn?: typeof createGuardedBranch
  resolveGitLabRuntimeFn?: typeof resolveGitLabRuntimeConfig
  resolveGitLabProjectFn?: typeof resolveGitLabProjectId
  findLatestMrFn?: typeof findLatestMergeRequest
  createMergeRequestFn?: typeof createMergeRequest
  createJiraIssueFn?: (fields: Record<string, unknown>) => Promise<{ status: number; data: unknown }>
  linkJiraIssuesFn?: (inwardKey: string, outwardKey: string) => Promise<void>
  createNoteFn?: (input: Parameters<typeof createNote>[0]) => Promise<NoteView>
  recordMutation?: (key: string, change?: LocalMutationChange) => void
  invalidateCache?: () => void
  runtimeSecrets?: () => string[]
}

function resolveRepoByIdOrPath(
  repoId: string | undefined,
  repoPath: string | undefined,
  io: HotfixServiceIo,
): { id: string | null; path: string } {
  const repos = (io.getRepos ?? (() => {
    try { return getConfig().repos.map((r) => ({ id: r.id, name: r.name, path: r.path })) } catch { return [] }
  }))()
  if (repoId?.trim()) {
    const matched = repos.find((r) => r.id === repoId.trim())
    if (matched) return { id: matched.id, path: matched.path }
  }
  if (repoPath?.trim()) {
    const matched = repos.find((r) => r.path === repoPath.trim())
    return { id: matched?.id ?? null, path: repoPath.trim() }
  }
  if (repos[0]) return { id: repos[0].id, path: repos[0].path }
  throw new ApiError(400, 'Thiếu repoId hoặc repoPath hợp lệ.')
}

export function getEffectiveFreezeStatus(io: HotfixServiceIo = {}): EffectiveStgFreezeState {
  const policy = (io.readPolicy ?? readWorkflowPolicy)()
  const liveHotfixes = (io.getLiveHotfixes ?? getLiveActiveHotfixes)()
  return resolveEffectiveStgFreeze(policy, liveHotfixes)
}

export async function updateFreezeOverride(
  patch: {
    manualOverride?: boolean
    manualUnfreezeOverride?: boolean
    autoSyncFromJiraHotfix?: boolean
    reason?: string
  },
  io: HotfixServiceIo = {},
): Promise<{ ok: boolean; effectiveStgFreeze: EffectiveStgFreezeState; policy: WorkflowPolicy }> {
  const saveFn = io.savePolicy ?? saveWorkflowPolicy
  const nextPolicy = await saveFn({
    stgFreeze: {
      ...(patch.manualOverride !== undefined ? { manualOverride: patch.manualOverride } : {}),
      ...(patch.manualUnfreezeOverride !== undefined
        ? { manualUnfreezeOverride: patch.manualUnfreezeOverride }
        : {}),
      ...(patch.autoSyncFromJiraHotfix !== undefined
        ? { autoSyncFromJiraHotfix: patch.autoSyncFromJiraHotfix }
        : {}),
      ...(patch.reason !== undefined ? { reason: patch.reason.trim() } : {}),
    },
  })
  invalidateReleaseReadinessCache()
  const liveHotfixes = (io.getLiveHotfixes ?? getLiveActiveHotfixes)()
  return {
    ok: true,
    effectiveStgFreeze: resolveEffectiveStgFreeze(nextPolicy, liveHotfixes),
    policy: nextPolicy,
  }
}

export function getHotfixOverview(io: HotfixServiceIo = {}): HotfixOverviewResponse {
  const now = (io.now ?? (() => new Date()))()
  const policy = (io.readPolicy ?? readWorkflowPolicy)()
  const liveHotfixes = (io.getLiveHotfixes ?? getLiveActiveHotfixes)()
  const manifests = (io.listManifests ?? (() =>
    listApprovedManifests({
      tasksRootOverride: io.tasksRootOverride,
      manifestsFileOverride: io.manifestsFileOverride,
    })
  ))()
  const manifestByKey = new Map<string, ReleaseManifestRecord>()
  for (const m of manifests) manifestByKey.set(m.issueKey.toUpperCase(), m)

  const seenHotfixKeys = new Set<string>()
  const activeHotfixes: ActiveHotfixItemView[] = []

  for (const live of liveHotfixes) {
    const key = live.issueKey.toUpperCase()
    seenHotfixKeys.add(key)
    const manifest = manifestByKey.get(key) ?? null
    const severity = manifest?.hotfixSeverity ?? live.severity
    const startedAt = manifest?.hotfixStartedAt ?? live.createdAt
    const hotfixMeta = manifest?.hotfixMeta ?? null
    activeHotfixes.push({
      issueKey: key,
      summary: live.summary,
      status: live.status,
      severity,
      createdAt: startedAt,
      url: live.url ?? null,
      sla: computeHotfixSlaStatus({ severity, startedAt, policy, now }),
      manifest,
      hotfixMeta,
      mandatoryValidation: validateHotfixMandatoryFields(hotfixMeta),
    })
  }

  for (const m of manifests) {
    if (m.flowType !== 'hotfix') continue
    const key = m.issueKey.toUpperCase()
    if (seenHotfixKeys.has(key)) continue
    seenHotfixKeys.add(key)
    const severity: HotfixSeverity = m.hotfixSeverity ?? 'high'
    const startedAt = m.hotfixStartedAt ?? m.updatedAt
    const hotfixMeta = m.hotfixMeta ?? null
    activeHotfixes.push({
      issueKey: key,
      summary: m.releaseNotesInternal || m.hotfixMeta?.reason || key,
      status: 'In Progress',
      severity,
      createdAt: startedAt,
      url: null,
      sla: computeHotfixSlaStatus({ severity, startedAt, policy, now }),
      manifest: m,
      hotfixMeta,
      mandatoryValidation: validateHotfixMandatoryFields(hotfixMeta),
    })
  }

  const rollbackCandidates: RollbackCandidateSummary[] = manifests
    .filter((m) => (m.services?.length ?? 0) > 0 || Boolean(m.rollbackTag))
    .map((m) => ({
      issueKey: m.issueKey,
      updatedAt: m.updatedAt,
      servicesCount: m.services?.length ?? 0,
      hasMigration: Boolean(m.migration?.hasMigration),
      previousProdTag: m.rollbackTag ?? m.services?.[0]?.previousProdTag ?? null,
      qcTag: m.qcTag ?? m.services?.[0]?.qcTag ?? null,
    }))

  const repos = (io.getRepos ?? (() => {
    try { return getConfig().repos.map((r) => ({ id: r.id, name: r.name, path: r.path })) } catch { return [] }
  }))()

  return {
    enabled: policy.enabled,
    effectiveStgFreeze: resolveEffectiveStgFreeze(policy, liveHotfixes),
    activeHotfixes,
    rollbackCandidates,
    repos,
  }
}

export async function startHotfixSession(
  input: {
    issueKey: string
    severity?: HotfixSeverity
    hotfixMeta: Partial<HotfixMandatoryMeta>
    summary?: string
    repoId?: string
    repoPath?: string
    createBranch?: boolean
  },
  io: HotfixServiceIo = {},
): Promise<{
  ok: boolean
  issueKey: string
  manifest: ReleaseManifestRecord
  sla: HotfixSlaStatus
  branchResult: GuardedBranchResult | null
}> {
  const issueKey = normalizeIssueKey(input.issueKey)
  if (!issueKey) {
    throw new ApiError(400, `Mã ticket Hotfix không hợp lệ: "${input.issueKey}"`)
  }
  const validation = validateHotfixMandatoryFields(input.hotfixMeta)
  if (!validation.valid) {
    throw new ApiError(
      400,
      `Thiếu trường Hotfix bắt buộc: ${validation.missingFields.join(', ')}`,
      { missingFields: validation.missingFields },
    )
  }

  const policy = (io.readPolicy ?? readWorkflowPolicy)()
  const runtimeSecrets = (io.runtimeSecrets ?? collectRuntimeSecretsList)()
  const clean = (val: string | undefined | null) =>
    val ? redactText(val, { runtimeSecrets, includeEmailsAndPaths: false }).trim() : ''

  const severity: HotfixSeverity = input.severity === 'critical' ? 'critical' : 'high'
  const now = (io.now ?? (() => new Date()))()
  const nowIso = now.toISOString()
  const tasksRoot = path.resolve(io.tasksRootOverride ?? getConfig().aiTasksRoot)
  const hash = computeWorkspaceRootHash(tasksRoot)
  const ledgerPath = resolveReleaseManifestsPath(io.manifestsFileOverride)

  let savedManifest!: ReleaseManifestRecord
  await withFileLock('release-manifests', async () => {
    const ledger = readReleaseManifestsLedger(ledgerPath)
    const bucket = ledger.workspaces[hash] ?? {
      workspaceRootHash: hash,
      updatedAt: nowIso,
      manifests: {},
    }
    const existing =
      bucket.manifests[issueKey] ??
      (await buildHydratedManifestDraft({
        issueKey,
        tasksRootOverride: tasksRoot,
        manifestsFileOverride: ledgerPath,
      }))

    savedManifest = {
      ...existing,
      flowType: 'hotfix',
      hotfixSeverity: severity,
      hotfixStartedAt: existing.hotfixStartedAt || nowIso,
      hotfixMeta: {
        reason: clean(input.hotfixMeta.reason),
        impact: clean(input.hotfixMeta.impact),
        linkedBug: clean(input.hotfixMeta.linkedBug).toUpperCase(),
        expeditedReason: clean(input.hotfixMeta.expeditedReason),
        followupIssueKey: existing.hotfixMeta?.followupIssueKey ?? null,
      },
      updatedAt: nowIso,
    }

    bucket.manifests[issueKey] = savedManifest
    bucket.updatedAt = nowIso
    ledger.workspaces[hash] = bucket
    ledger.updatedAt = nowIso
    await writeJsonAtomic(ledgerPath, ledger)
  })

  let branchResult: GuardedBranchResult | null = null
  if (input.createBranch) {
    const repo = resolveRepoByIdOrPath(input.repoId, input.repoPath, io)
    const slug = buildBranchSlug(input.summary || savedManifest.hotfixMeta?.reason || 'hotfix', { issueKey }) || 'hotfix'
    const branchName = `hotfix/${issueKey}-${slug}`
    branchResult = await (io.createGuardedBranchFn ?? createGuardedBranch)({
      repoPath: repo.path,
      branchName,
      isHotfix: true,
      fetch: true,
      policy,
    })
  }

  return {
    ok: true,
    issueKey,
    manifest: savedManifest,
    sla: computeHotfixSlaStatus({
      severity,
      startedAt: savedManifest.hotfixStartedAt || nowIso,
      policy,
      now,
    }),
    branchResult,
  }
}

/**
 * 3-Way Backport Tracker (DO-075): kiểm tra commit Hotfix đã vào đủ production -> staging -> develop
 * (nhận diện cả merge trực tiếp `ancestor` lẫn cherry-pick đổi SHA qua `--grep=<issueKey>`).
 */
export async function inspectThreeWayBackport(
  input: {
    repoId?: string
    repoPath?: string
    commitHash?: string
    branchName?: string
    issueKey?: string
  },
  io: HotfixServiceIo = {},
): Promise<ThreeWayBackportInspection> {
  const policy = (io.readPolicy ?? readWorkflowPolicy)()
  const repo = resolveRepoByIdOrPath(input.repoId, input.repoPath, io)
  const issueKey = input.issueKey?.trim().toUpperCase() || null
  const warnings: string[] = []

  let targetCommit = (input.commitHash ?? '').trim()
  if (!targetCommit) {
    const revTarget = input.branchName?.trim() || 'HEAD'
    const rev = await runGitSafe(repo.path, ['rev-parse', '--verify', `${revTarget}^{commit}`])
    if (rev.code === 0 && rev.stdout.trim()) {
      targetCommit = rev.stdout.trim()
    } else {
      warnings.push(`Không xác định được commit cho "${revTarget}" trong repo.`)
    }
  }

  const branchDefs: Array<{ key: 'production' | 'staging' | 'develop'; name: string }> = [
    { key: 'production', name: policy.branches.production },
    { key: 'staging', name: policy.branches.staging },
    { key: 'develop', name: policy.branches.develop },
  ]

  const glRuntime = (io.resolveGitLabRuntimeFn ?? resolveGitLabRuntimeConfig)()
  let glProjectId: string | null = null
  if (glRuntime.configured) {
    try {
      const resolved = await (io.resolveGitLabProjectFn ?? resolveGitLabProjectId)(repo.path, {
        repoId: repo.id ?? undefined,
      })
      glProjectId = resolved.projectId
    } catch {
      glProjectId = null
    }
  }

  const branches: BackportBranchStatusItem[] = []
  for (const def of branchDefs) {
    // Prefer origin/<branch>, fallback to local <branch>
    let resolvedRef = `origin/${def.name}`
    const checkOrigin = await runGitSafe(repo.path, ['rev-parse', '--verify', `refs/remotes/origin/${def.name}`])
    if (checkOrigin.code !== 0) {
      const checkLocal = await runGitSafe(repo.path, ['rev-parse', '--verify', `refs/heads/${def.name}`])
      if (checkLocal.code === 0) {
        resolvedRef = def.name
      } else {
        warnings.push(`Không tìm thấy ref "${def.name}" hay "origin/${def.name}".`)
        branches.push({
          key: def.key,
          ref: def.name,
          merged: false,
          detectionMethod: 'none',
          matchedCommitSha: null,
          openMr: null,
        })
        continue
      }
    }

    let merged = false
    let detectionMethod: BackportBranchStatusItem['detectionMethod'] = 'none'
    let matchedCommitSha: string | null = null

    if (targetCommit) {
      const anc = await runGitSafe(repo.path, ['merge-base', '--is-ancestor', targetCommit, resolvedRef])
      if (anc.code === 0) {
        merged = true
        detectionMethod = 'ancestor'
        matchedCommitSha = targetCommit
      }
    }

    if (!merged && issueKey) {
      const grepRes = await runGitSafe(repo.path, [
        'log',
        resolvedRef,
        '--grep',
        issueKey,
        '--fixed-strings',
        '--format=%H',
        '-n',
        '1',
      ])
      const hitSha = grepRes.stdout.trim().split(/\r?\n/)[0]?.trim() || ''
      if (grepRes.code === 0 && /^[0-9a-f]{7,40}$/i.test(hitSha)) {
        merged = true
        detectionMethod = 'cherry_pick_key'
        matchedCommitSha = hitSha
      }
    }

    let openMr: BackportBranchStatusItem['openMr'] = null
    if (!merged && glProjectId && input.branchName?.trim()) {
      try {
        const found = await (io.findLatestMrFn ?? findLatestMergeRequest)(
          glProjectId,
          input.branchName.trim(),
          def.name,
        )
        if (found && found.state === 'opened') {
          openMr = { iid: found.iid, webUrl: found.webUrl, state: found.state }
        }
      } catch {
        // Soft degrade
      }
    }

    branches.push({
      key: def.key,
      ref: resolvedRef,
      merged,
      detectionMethod,
      matchedCommitSha,
      openMr,
    })
  }

  return {
    repoId: repo.id,
    repoPath: repo.path,
    issueKey,
    commitHash: targetCommit || null,
    complete3Way: branches.every((b) => b.merged),
    branches,
    warnings,
  }
}

export async function createBackportMr(
  input: {
    repoId?: string
    repoPath?: string
    issueKey: string
    sourceBranch: string
    targetBranchKey: 'staging' | 'develop'
    commitHash?: string
  },
  io: HotfixServiceIo = {},
): Promise<CreateBackportMrResult> {
  const issueKey = normalizeIssueKey(input.issueKey)
  if (!issueKey) throw new ApiError(400, `Mã Hotfix không hợp lệ: "${input.issueKey}"`)
  const policy = (io.readPolicy ?? readWorkflowPolicy)()
  const repo = resolveRepoByIdOrPath(input.repoId, input.repoPath, io)
  const targetBranch =
    input.targetBranchKey === 'staging' ? policy.branches.staging : policy.branches.develop
  const sourceBranch = input.sourceBranch.trim()
  if (!sourceBranch) throw new ApiError(400, 'Thiếu sourceBranch để tạo MR Backport')

  const glRuntime = (io.resolveGitLabRuntimeFn ?? resolveGitLabRuntimeConfig)()
  const fallbackCmd = `git checkout ${targetBranch} && git pull origin ${targetBranch} && git cherry-pick -x ${input.commitHash?.trim() || sourceBranch}`

  if (!glRuntime.configured) {
    return {
      ok: true,
      created: false,
      targetBranchKey: input.targetBranchKey,
      targetBranch,
      mr: null,
      fallbackCommand: fallbackCmd,
      redactedCount: 0,
      warnings: ['Chưa cấu hình GitLab PAT — dùng lệnh git cherry-pick gợi ý bên dưới để backport thủ công.'],
    }
  }

  const runtimeSecrets = (io.runtimeSecrets ?? collectRuntimeSecretsList)()
  const rawTitle = `[Backport][${targetBranch}] ${issueKey} Hotfix backport`
  const rawDesc = [
    `## Backport Hotfix ${issueKey} → \`${targetBranch}\``,
    `- **Source branch:** \`${sourceBranch}\``,
    input.commitHash ? `- **Commit:** \`${input.commitHash}\`` : null,
    '- **Mục tiêu:** Đảm bảo 3-Way Backport (`production` → `staging` → `develop`) không bị trôi code Hotfix.',
  ]
    .filter(Boolean)
    .join('\n')

  const findings = [
    ...detectSecrets(rawTitle, { runtimeSecrets }),
    ...detectSecrets(rawDesc, { runtimeSecrets }),
  ]
  const safeTitle = redactText(rawTitle, { runtimeSecrets, includeEmailsAndPaths: false }).trim()
  const safeDesc = redactText(rawDesc, { runtimeSecrets, includeEmailsAndPaths: false }).trim()

  const project = await (io.resolveGitLabProjectFn ?? resolveGitLabProjectId)(repo.path, {
    repoId: repo.id ?? undefined,
  })
  const res = await (io.createMergeRequestFn ?? createMergeRequest)(project.projectId, {
    sourceBranch,
    targetBranch,
    title: safeTitle,
    description: safeDesc,
  })

  return {
    ok: true,
    created: res.created,
    targetBranchKey: input.targetBranchKey,
    targetBranch,
    mr: res.mr,
    fallbackCommand: null,
    redactedCount: findings.length,
    warnings: [],
  }
}

export function getRollbackCard(
  issueKeyRaw: string,
  reason?: string,
  io: HotfixServiceIo = {},
): RollbackRunbookResult {
  const issueKey = normalizeIssueKey(issueKeyRaw) || issueKeyRaw.trim().toUpperCase()
  const manifest = (io.getManifest ?? ((k) =>
    getStoredManifest(k, {
      tasksRootOverride: io.tasksRootOverride,
      manifestsFileOverride: io.manifestsFileOverride,
    })
  ))(issueKey)
  if (!manifest) {
    throw new ApiError(404, `Chưa có Release Manifest trong data/release-manifests.json cho ${issueKey}.`)
  }
  return buildRollbackRunbookMarkdown({
    issueKey,
    manifest,
    reason,
    runtimeSecrets: (io.runtimeSecrets ?? collectRuntimeSecretsList)(),
  })
}

export async function createFollowupRootCauseTicket(
  input: {
    hotfixIssueKey: string
    projectKey?: string
    summary: string
    description: string
    issueTypeName?: string
    priorityName?: string
    assigneeUsername?: string | null
    linkToHotfix?: boolean
  },
  io: HotfixServiceIo = {},
): Promise<FollowupRootCauseResult> {
  const hotfixIssueKey = normalizeIssueKey(input.hotfixIssueKey)
  if (!hotfixIssueKey) {
    throw new ApiError(400, `Mã Hotfix không hợp lệ: "${input.hotfixIssueKey}"`)
  }
  const projectKey = (input.projectKey?.trim() || hotfixIssueKey.split('-')[0] || '').toUpperCase()
  if (!projectKey) throw new ApiError(400, 'Thiếu projectKey')

  const runtimeSecrets = (io.runtimeSecrets ?? collectRuntimeSecretsList)()
  const rawSummary = input.summary.trim()
  const rawDescription = input.description.trim()
  if (!rawSummary) throw new ApiError(400, 'Thiếu tiêu đề Follow-up Root Cause Ticket')

  const findings = [
    ...detectSecrets(rawSummary, { runtimeSecrets }),
    ...detectSecrets(rawDescription, { runtimeSecrets }),
  ]
  const safeSummary = redactText(rawSummary, { runtimeSecrets, includeEmailsAndPaths: false }).trim()
  const safeDescription = redactText(rawDescription, { runtimeSecrets, includeEmailsAndPaths: false }).trim()

  const fields: Record<string, unknown> = {
    project: { key: projectKey },
    issuetype: { name: input.issueTypeName?.trim() || 'Task' },
    summary: safeSummary,
    description: safeDescription,
  }
  if (input.priorityName?.trim()) {
    fields.priority = { name: input.priorityName.trim() }
  }
  if (input.assigneeUsername?.trim()) {
    fields.assignee = { name: input.assigneeUsername.trim() }
  }

  return withActiveSubmission(async () => {
    const createFn =
      io.createJiraIssueFn ??
      (async (payloadFields: Record<string, unknown>) => {
        const cfg = getConfig()
        const client = createPatClient(cfg.jiraBaseUrl, cfg.jiraPat, cfg.allowSelfSignedSsl)
        const res = await client.post('/rest/api/2/issue', { fields: payloadFields })
        return { status: res.status, data: res.data }
      })

    const res = await createFn(fields)
    if (res.status >= 400) {
      throw axiosFailure(res.status, res.data, undefined, runtimeSecrets)
    }
    const createdKey =
      res.data && typeof res.data === 'object' && typeof (res.data as { key?: unknown }).key === 'string'
        ? (res.data as { key: string }).key.trim().toUpperCase()
        : ''
    if (!createdKey) {
      throw new ApiError(502, 'Jira không trả về mã issue khi tạo Follow-up Ticket.')
    }

    let linked = false
    let linkWarning: string | null = null
    if (input.linkToHotfix !== false) {
      try {
        const linkFn =
          io.linkJiraIssuesFn ??
          (async (inwardKey: string, outwardKey: string) => {
            const cfg = getConfig()
            const client = createPatClient(cfg.jiraBaseUrl, cfg.jiraPat, cfg.allowSelfSignedSsl)
            const linkRes = await client.post('/rest/api/2/issueLink', {
              type: { name: 'Relates' },
              inwardIssue: { key: inwardKey },
              outwardIssue: { key: outwardKey },
            })
            if (linkRes.status >= 400) {
              throw new Error(`HTTP ${linkRes.status}`)
            }
          })
        await linkFn(createdKey, hotfixIssueKey)
        linked = true
      } catch (err) {
        linkWarning = `Đã tạo ${createdKey} nhưng chưa gắn link tới ${hotfixIssueKey}: ${err instanceof Error ? err.message : 'lỗi liên kết'}`
      }
    }

    // Best-effort persist followupIssueKey on stored Hotfix manifest if present
    try {
      const tasksRoot = path.resolve(io.tasksRootOverride ?? getConfig().aiTasksRoot)
      const hash = computeWorkspaceRootHash(tasksRoot)
      const ledgerPath = resolveReleaseManifestsPath(io.manifestsFileOverride)
      await withFileLock('release-manifests', async () => {
        const ledger = readReleaseManifestsLedger(ledgerPath)
        const existing = ledger.workspaces[hash]?.manifests?.[hotfixIssueKey]
        if (existing) {
          existing.hotfixMeta = {
            reason: existing.hotfixMeta?.reason ?? '',
            impact: existing.hotfixMeta?.impact ?? '',
            linkedBug: existing.hotfixMeta?.linkedBug ?? '',
            expeditedReason: existing.hotfixMeta?.expeditedReason ?? '',
            followupIssueKey: createdKey,
          }
          existing.updatedAt = new Date().toISOString()
          await writeJsonAtomic(ledgerPath, ledger)
        }
      })
    } catch {
      // Ignore if manifest ledger not initialized
    }

    const rec = io.recordMutation ?? recordLocalMutation
    rec(hotfixIssueKey, { touched: true })
    rec(createdKey, { touched: true })
    ;(io.invalidateCache ?? invalidateActivityCache)()

    const baseUrl = (io.getJiraBaseUrl ?? (() => {
      try { return getConfig().jiraBaseUrl.replace(/\/+$/, '') } catch { return '' }
    }))()

    return {
      ok: true,
      partialSuccess: Boolean(linkWarning),
      hotfixIssueKey,
      createdKey,
      createdUrl: baseUrl ? `${baseUrl}/browse/${createdKey}` : null,
      linked,
      linkWarning,
      redactedCount: findings.length,
    }
  })
}

export async function savePostMortemToPlaybook(
  input: {
    hotfixIssueKey: string
    summary: string
    hotfixMeta?: Partial<HotfixMandatoryMeta> | null
    sla?: HotfixSlaStatus | null
    backport?: { commitHash?: string | null; branches: readonly BackportBranchStatusItem[] } | null
    followupIssueKey?: string | null
  },
  io: HotfixServiceIo = {},
): Promise<PostMortemPlaybookResult> {
  const hotfixIssueKey = normalizeIssueKey(input.hotfixIssueKey)
  if (!hotfixIssueKey) {
    throw new ApiError(400, `Mã Hotfix không hợp lệ: "${input.hotfixIssueKey}"`)
  }
  const manifest = (io.getManifest ?? ((k) =>
    getStoredManifest(k, {
      tasksRootOverride: io.tasksRootOverride,
      manifestsFileOverride: io.manifestsFileOverride,
    })
  ))(hotfixIssueKey)

  const rollbackServices = manifest
    ? buildRollbackRunbookMarkdown({
        issueKey: hotfixIssueKey,
        manifest,
        runtimeSecrets: (io.runtimeSecrets ?? collectRuntimeSecretsList)(),
      }).servicesOrderedForRollback
    : []

  const built = buildPostMortemMarkdown({
    hotfixIssueKey,
    summary: input.summary,
    hotfixMeta: input.hotfixMeta ?? manifest?.hotfixMeta ?? null,
    sla: input.sla ?? null,
    backport: input.backport ?? null,
    rollbackServices,
    followupIssueKey: input.followupIssueKey ?? manifest?.hotfixMeta?.followupIssueKey ?? null,
    runtimeSecrets: (io.runtimeSecrets ?? collectRuntimeSecretsList)(),
  })

  const note = await (io.createNoteFn ?? createNote)({
    title: built.title,
    body: built.markdown,
    scope: 'playbook',
    kind: 'debug_recipe',
    category: 'todo',
    linkedIssueKey: hotfixIssueKey,
    tags: ['post-mortem', 'hotfix'],
    maskSecrets: true,
  })

  return {
    ok: true,
    noteId: note.id,
    title: note.title,
    mdRelativePath: note.mdRelativePath ?? null,
    markdown: built.markdown,
    redactedCount: built.redactedCount,
  }
}
