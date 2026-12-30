import { getConfig, type RepoConfig } from '../config'
import { resolveEffectiveStgFreeze, type EffectiveStgFreezeState } from '../utils/hotfix-rules'
import {
  readTaskAiArtifacts,
  type ParsedVerificationReport,
  type TaskAiArtifactsSnapshot,
} from '../utils/verification-report'
import type { WorkflowPolicy } from '../utils/workflow-policy'
import { eventHub, type ServerEventName } from './event-hub'
import {
  detectGitOperationState,
  evaluatePreUndraftAudit,
  findUnappliedCommitsForDevBranch,
  type PreUndraftAuditResult,
} from './git-guard.service'
import { getLiveActiveHotfixes, jiraSyncService } from './jira-sync.service'
import { readReleaseManifestsLedger, type ReleaseManifestRecord } from './release-manifest.service'
import { computeWorkspaceRootHash } from '../utils/task-graph'
import { readWorkflowPolicy } from './workflow-policy.service'
import path from 'node:path'

export type PipelineAlertFlag =
  | 'dev_drift'
  | 'missing_code_risk'
  | 'ai_proof_missing'
  | 'draft_stale'
  | 'reopen_pending'
  | 'dependency_blocked'
  | 'staging_conflict'

export type PipelineBucket = 'active' | 'done_cleanup'

export type PipelineRepoStatus = {
  repoId: string
  repoName: string
  role: string
  rootBranch: string | null
  devBranch: string | null
  inProgressGitOp: 'merge' | 'cherry-pick' | 'rebase' | null
  hasConflict: boolean
  unappliedDevCommits: number
  missingOnStagingCount: number
  stagingVsDevelopDiffCount: number
  mergeTreeConflict: boolean
  preUndraftReady: boolean
  blockingReasons: string[]
}

export type PipelineNextAction = {
  kind:
    | 'create_staging_conflict_branch'
    | 'sync_dev_branch'
    | 'check_dependency'
    | 'undraft_staging_mr'
    | 'create_dual_mrs'
    | 'review_manifest'
    | 'audit_staging'
    | 'open_workspace'
  label: string
  tone: 'primary' | 'warning' | 'danger' | 'success' | 'neutral'
  focusAction?: string
}

export type PipelineTaskRow = {
  issueKey: string
  parentKey: string | null
  folderKey: string
  summary: string
  jiraStatus: string
  jiraStatusCategory: string | null
  bucket: PipelineBucket
  dependsOnIssueKey: string | null
  repos: PipelineRepoStatus[]
  aiArtifacts: {
    hasVerificationReport: boolean
    hasHandover: boolean
    verdict: ParsedVerificationReport['verdict']
    checks: ParsedVerificationReport['checks']
    uiNotTested: boolean
    visualProofCount: number
    summaryExcerpt?: string
    locked: boolean
  }
  mrs: {
    devMr: ReleaseManifestRecord['devMr'] | null
    stagingMr: ReleaseManifestRecord['stagingMr'] | null
    draftAgeDays: number | null
  }
  flags: PipelineAlertFlag[]
  needsAction: boolean
  nextAction: PipelineNextAction
  updatedAt: string
}

export type PipelineSummaryResponse = {
  enabled: boolean
  automationLevel: 'copilot' | 'smart_auto'
  stgFreeze: EffectiveStgFreezeState
  activeCount: number
  doneCleanupCount: number
  needsActionCount: number
  flagCounts: Record<PipelineAlertFlag, number>
  lastScannedAt: string
}

export type PipelineRadarResponse = PipelineSummaryResponse & {
  rows: PipelineTaskRow[]
  visible: boolean
}

export type TaskPipelineDeps = {
  readWorkflowPolicy: () => WorkflowPolicy
  listManifests: () => ReleaseManifestRecord[]
  getJiraSnapshot: (issueKey: string) => {
    key: string
    summary: string
    status: string
    statusCategory: string | null
    updated: string | null
  } | null
  readArtifacts: (folderKey: string) => TaskAiArtifactsSnapshot
  findUnapplied: typeof findUnappliedCommitsForDevBranch
  auditPreUndraft: typeof evaluatePreUndraftAudit
  detectGitOp: typeof detectGitOperationState
  getRepos: () => RepoConfig[]
  getEffectiveFreeze: (policy: WorkflowPolicy) => EffectiveStgFreezeState
  publishEvent: (event: ServerEventName, data: unknown) => void
  subscribeEventHub: (listener: (event: ServerEventName, data: unknown) => void) => () => void
  isDemoMode: () => boolean
  now: () => number
}

const CACHE_TTL_MS = 90_000
const MAX_REPO_CONCURRENCY = 3
const ALL_FLAGS: readonly PipelineAlertFlag[] = [
  'dev_drift',
  'missing_code_risk',
  'ai_proof_missing',
  'draft_stale',
  'reopen_pending',
  'dependency_blocked',
  'staging_conflict',
]

function emptyFlagCounts(): Record<PipelineAlertFlag, number> {
  return {
    dev_drift: 0,
    missing_code_risk: 0,
    ai_proof_missing: 0,
    draft_stale: 0,
    reopen_pending: 0,
    dependency_blocked: 0,
    staging_conflict: 0,
  }
}

function defaultListManifests(): ReleaseManifestRecord[] {
  try {
    const cfg = getConfig()
    const hash = computeWorkspaceRootHash(path.resolve(cfg.aiTasksRoot))
    const ledger = readReleaseManifestsLedger()
    const bucket = ledger.workspaces[hash]
    if (!bucket) return []
    return Object.values(bucket.manifests)
  } catch {
    return []
  }
}

function createDefaultDeps(): TaskPipelineDeps {
  return {
    readWorkflowPolicy,
    listManifests: defaultListManifests,
    getJiraSnapshot: (key) => jiraSyncService.getIssueSnapshot(key),
    readArtifacts: (folderKey) => readTaskAiArtifacts(folderKey),
    findUnapplied: findUnappliedCommitsForDevBranch,
    auditPreUndraft: evaluatePreUndraftAudit,
    detectGitOp: detectGitOperationState,
    getRepos: () => {
      try {
        return getConfig().repos
      } catch {
        return []
      }
    },
    getEffectiveFreeze: (policy) => resolveEffectiveStgFreeze(policy, getLiveActiveHotfixes()),
    publishEvent: (event, data) => eventHub.publish(event, data),
    subscribeEventHub: (listener) => eventHub.subscribe(listener),
    isDemoMode: () => process.env.DEV_ORCHESTRATOR_DEMO_MODE === 'true',
    now: () => Date.now(),
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let nextIdx = 0
  const runners = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx
      nextIdx += 1
      results[idx] = await worker(items[idx]!, idx)
    }
  })
  await Promise.all(runners)
  return results
}

function matchesAnyKeyword(status: string, keywords: readonly string[]): boolean {
  const norm = status.trim().toLowerCase()
  if (!norm) return false
  return keywords.some((kw) => norm.includes(kw.trim().toLowerCase()))
}

function resolveBucket(
  jiraStatus: string,
  statusCategory: string | null,
  policy: WorkflowPolicy,
): PipelineBucket {
  const cat = (statusCategory ?? '').trim().toLowerCase()
  if (cat === 'done') return 'done_cleanup'
  const doneName = policy.jiraStatuses.story.done.trim().toLowerCase()
  if (jiraStatus.trim().toLowerCase() === doneName) return 'done_cleanup'
  const cancelledKeywords = policy.jiraStatuses.story.cancelledKeywords ?? ['Cancelled', 'Canceled', "Won't Do"]
  if (matchesAnyKeyword(jiraStatus, cancelledKeywords)) return 'done_cleanup'
  return 'active'
}

function computeNextAction(
  flags: readonly PipelineAlertFlag[],
  bucket: PipelineBucket,
  jiraStatus: string,
  stagingMr: ReleaseManifestRecord['stagingMr'] | null,
  policy: WorkflowPolicy,
): PipelineNextAction {
  if (bucket === 'done_cleanup') {
    return { kind: 'open_workspace', label: 'Xem lại / Dọn nhánh', tone: 'neutral' }
  }
  if (flags.includes('staging_conflict')) {
    return {
      kind: 'create_staging_conflict_branch',
      label: 'Gỡ conflict (-staging)',
      tone: 'danger',
      focusAction: 'create_staging_conflict_branch',
    }
  }
  if (flags.includes('reopen_pending') || flags.includes('dev_drift')) {
    return {
      kind: 'sync_dev_branch',
      label: 'Sync -dev (Cherry-pick)',
      tone: 'warning',
      focusAction: 'sync_dev_branch',
    }
  }
  if (flags.includes('missing_code_risk')) {
    return {
      kind: 'audit_staging',
      label: 'Kiểm Mục 4',
      tone: 'danger',
      focusAction: 'audit_staging',
    }
  }
  if (flags.includes('ai_proof_missing')) {
    return {
      kind: 'open_workspace',
      label: 'Bổ sung bằng chứng AI',
      tone: 'warning',
    }
  }
  if (flags.includes('dependency_blocked')) {
    return {
      kind: 'check_dependency',
      label: 'Kiểm phụ thuộc',
      tone: 'warning',
      focusAction: 'check_dependency',
    }
  }
  const readyStagingName = (policy.jiraStatuses.story.readyForStaging || 'Ready for Staging').trim().toLowerCase()
  if (stagingMr?.isDraft && jiraStatus.trim().toLowerCase() === readyStagingName) {
    return {
      kind: 'undraft_staging_mr',
      label: 'Bỏ Draft MR Staging',
      tone: 'success',
      focusAction: 'undraft_staging_mr',
    }
  }
  if (!stagingMr) {
    return {
      kind: 'create_dual_mrs',
      label: 'Mở 2 MR',
      tone: 'primary',
      focusAction: 'create_dual_mrs',
    }
  }
  return {
    kind: 'open_workspace',
    label: 'Mở Workspace',
    tone: 'neutral',
  }
}

/**
 * Live Task Radar Engine (v1.3.2):
 * - Chỉ thực hiện đọc/kiểm cục bộ (0 thao tác ghi Git/GitLab/Jira kể cả ở chế độ `smart_auto`).
 * - RAM cache TTL 90s, concurrency cap <= 3 khi quét đa repo.
 * - Artifact watcher 2.5s (dedupe theo signature/mtime, bỏ qua EBUSY/EPERM/ENOENT).
 * - Lắng nghe `jira:sync-events` qua `event-hub.ts` và phát `pipeline:snapshot-updated` / `pipeline:artifact-ready`.
 */
export class TaskPipelineService {
  private readonly deps: TaskPipelineDeps
  private cachedSnapshot: PipelineRadarResponse | null = null
  private cachedAtMs = 0
  private visible = true
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private unsubscribeHub: (() => void) | null = null
  private readonly lastArtifactSignatures = new Map<string, string>()
  private readonly reopenedKeys = new Set<string>()
  private started = false

  constructor(depsOverride?: Partial<TaskPipelineDeps>) {
    this.deps = { ...createDefaultDeps(), ...depsOverride }
  }

  start(): void {
    if (this.started) return
    this.started = true
    if (this.deps.isDemoMode()) return

    this.unsubscribeHub = this.deps.subscribeEventHub((event, data) => {
      if (event !== 'jira:sync-events') return
      this.handleJiraSyncEvents(data)
    })

    const policy = this.safePolicy()
    const intervalMs = Math.min(10_000, Math.max(1500, policy.radar?.artifactPollIntervalMs ?? 2500))
    this.pollTimer = setInterval(() => {
      if (!this.visible) return
      const curPolicy = this.safePolicy()
      if (!curPolicy.enabled || curPolicy.radar?.artifactPollEnabled === false) return
      this.pollArtifactsOnce()
    }, intervalMs)
    if (typeof this.pollTimer.unref === 'function') {
      this.pollTimer.unref()
    }
  }

  stop(): void {
    this.started = false
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.unsubscribeHub) {
      this.unsubscribeHub()
      this.unsubscribeHub = null
    }
  }

  setVisibility(visible: boolean): { visible: boolean } {
    this.visible = Boolean(visible)
    return { visible: this.visible }
  }

  invalidateCache(): void {
    this.cachedSnapshot = null
    this.cachedAtMs = 0
  }

  /** Test/watcher hook: quét 1 lượt artifacts cục bộ và chỉ phát SSE khi signature thay đổi. */
  pollArtifactsOnce(): Array<{ issueKey: string; folderKey: string; verdict: string }> {
    const changed: Array<{ issueKey: string; folderKey: string; verdict: string }> = []
    const manifests = this.deps.listManifests()
    for (const manifest of manifests) {
      const folderKey = (manifest.folderKey || manifest.issueKey).toUpperCase()
      const artifacts = this.deps.readArtifacts(folderKey)
      if (artifacts.locked) continue
      const prev = this.lastArtifactSignatures.get(folderKey)
      if (prev === artifacts.signature) continue
      this.lastArtifactSignatures.set(folderKey, artifacts.signature)
      if (prev !== undefined) {
        const eventPayload = {
          issueKey: manifest.issueKey,
          folderKey,
          verdict: artifacts.verification.verdict,
          visualProofCount: artifacts.totalVisualProofCount,
          at: new Date(this.deps.now()).toISOString(),
        }
        changed.push({ issueKey: manifest.issueKey, folderKey, verdict: artifacts.verification.verdict })
        this.deps.publishEvent('pipeline:artifact-ready', eventPayload)
      }
    }
    if (changed.length > 0) {
      this.invalidateCache()
      this.deps.publishEvent('pipeline:snapshot-updated', {
        reason: 'artifact_changed',
        issueKeys: changed.map((c) => c.issueKey),
        at: new Date(this.deps.now()).toISOString(),
      })
    }
    return changed
  }

  private handleJiraSyncEvents(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return
    const payload = raw as { events?: Array<{ issueKey?: string; toStatus?: string; type?: string }> }
    const events = Array.isArray(payload.events) ? payload.events : []
    if (events.length === 0) return

    const policy = this.safePolicy()
    if (!policy.enabled) return

    const reopenedKeywords = policy.jiraStatuses.story.reopenedKeywords ?? ['Reopen', 'Re-Open', 'Reopened']
    const touchedKeys: string[] = []
    for (const ev of events) {
      const key = typeof ev.issueKey === 'string' ? ev.issueKey.trim().toUpperCase() : ''
      if (!key) continue
      touchedKeys.push(key)
      if (ev.toStatus && matchesAnyKeyword(ev.toStatus, reopenedKeywords)) {
        this.reopenedKeys.add(key)
      }
    }

    if (touchedKeys.length > 0) {
      this.invalidateCache()
      this.deps.publishEvent('pipeline:snapshot-updated', {
        reason: 'jira_sync_events',
        issueKeys: Array.from(new Set(touchedKeys)),
        at: new Date(this.deps.now()).toISOString(),
      })
    }
  }

  async getRadar(opts?: { refresh?: boolean; fetch?: boolean }): Promise<PipelineRadarResponse> {
    const policy = this.safePolicy()
    const nowMs = this.deps.now()
    if (!opts?.refresh && this.cachedSnapshot && nowMs - this.cachedAtMs < CACHE_TTL_MS) {
      return this.cachedSnapshot
    }

    const automationLevel = policy.automationLevel ?? 'copilot'
    const stgFreeze = this.deps.getEffectiveFreeze(policy)
    if (!policy.enabled) {
      const empty: PipelineRadarResponse = {
        enabled: false,
        automationLevel,
        stgFreeze,
        activeCount: 0,
        doneCleanupCount: 0,
        needsActionCount: 0,
        flagCounts: emptyFlagCounts(),
        lastScannedAt: new Date(nowMs).toISOString(),
        rows: [],
        visible: this.visible,
      }
      this.cachedSnapshot = empty
      this.cachedAtMs = nowMs
      return empty
    }

    const manifests = this.deps.listManifests()
    const allRepos = this.deps.getRepos()
    const repoMap = new Map(allRepos.map((r) => [r.id, r]))
    const allowFetch = Boolean(opts?.fetch && automationLevel === 'smart_auto' && policy.radar?.autoFetchOnStatusChange)

    const rows: PipelineTaskRow[] = []
    for (const manifest of manifests) {
      const row = await this.evaluateSingleManifest(manifest, repoMap, policy, { fetch: allowFetch })
      rows.push(row)
    }

    const flagCounts = emptyFlagCounts()
    let activeCount = 0
    let doneCleanupCount = 0
    let needsActionCount = 0
    for (const row of rows) {
      if (row.bucket === 'done_cleanup') doneCleanupCount += 1
      else activeCount += 1
      if (row.needsAction && row.bucket === 'active') needsActionCount += 1
      if (row.bucket === 'active') {
        for (const f of row.flags) flagCounts[f] += 1
      }
    }

    const snapshot: PipelineRadarResponse = {
      enabled: true,
      automationLevel,
      stgFreeze,
      activeCount,
      doneCleanupCount,
      needsActionCount,
      flagCounts,
      lastScannedAt: new Date(nowMs).toISOString(),
      rows,
      visible: this.visible,
    }
    this.cachedSnapshot = snapshot
    this.cachedAtMs = nowMs
    return snapshot
  }

  async getSummary(opts?: { refresh?: boolean }): Promise<PipelineSummaryResponse> {
    const full = await this.getRadar({ refresh: opts?.refresh })
    return {
      enabled: full.enabled,
      automationLevel: full.automationLevel,
      stgFreeze: full.stgFreeze,
      activeCount: full.activeCount,
      doneCleanupCount: full.doneCleanupCount,
      needsActionCount: full.needsActionCount,
      flagCounts: full.flagCounts,
      lastScannedAt: full.lastScannedAt,
    }
  }

  async refreshTask(issueKeyRaw: string, opts?: { fetch?: boolean }): Promise<PipelineTaskRow | null> {
    const issueKey = issueKeyRaw.trim().toUpperCase()
    const policy = this.safePolicy()
    const manifests = this.deps.listManifests()
    const manifest = manifests.find((m) => m.issueKey.toUpperCase() === issueKey)
    if (!manifest) return null

    const repoMap = new Map(this.deps.getRepos().map((r) => [r.id, r]))
    const row = await this.evaluateSingleManifest(manifest, repoMap, policy, { fetch: Boolean(opts?.fetch) })
    this.invalidateCache()
    this.deps.publishEvent('pipeline:snapshot-updated', {
      reason: 'task_refreshed',
      issueKeys: [issueKey],
      at: new Date(this.deps.now()).toISOString(),
    })
    return row
  }

  private async evaluateSingleManifest(
    manifest: ReleaseManifestRecord,
    repoMap: Map<string, RepoConfig>,
    policy: WorkflowPolicy,
    opts: { fetch: boolean },
  ): Promise<PipelineTaskRow> {
    const issueKey = manifest.issueKey.toUpperCase()
    const folderKey = (manifest.folderKey || issueKey).toUpperCase()
    const jiraSnap = this.deps.getJiraSnapshot(issueKey)
    const jiraStatus = jiraSnap?.status ?? 'In Progress'
    const jiraStatusCategory = jiraSnap?.statusCategory ?? null
    const summary = jiraSnap?.summary || manifest.releaseNotesInternal || issueKey
    const bucket = resolveBucket(jiraStatus, jiraStatusCategory, policy)
    const devSuffix = policy.branches.devBranchSuffix || '-dev'

    const artifacts = this.deps.readArtifacts(folderKey)
    this.lastArtifactSignatures.set(folderKey, artifacts.signature)

    const services = manifest.services ?? []
    const repoStatuses = await mapWithConcurrency(services, MAX_REPO_CONCURRENCY, async (svc) => {
      const repoCfg = repoMap.get(svc.repoId)
      const rootBranch = svc.branch ?? null
      const devBranch = rootBranch ? `${rootBranch.endsWith(devSuffix) ? rootBranch.slice(0, -devSuffix.length) : rootBranch}${devSuffix}` : null
      if (!repoCfg?.path || !rootBranch) {
        return {
          repoId: svc.repoId,
          repoName: svc.repoName ?? svc.repoId,
          role: svc.role ?? 'other',
          rootBranch,
          devBranch,
          inProgressGitOp: null,
          hasConflict: false,
          unappliedDevCommits: 0,
          missingOnStagingCount: 0,
          stagingVsDevelopDiffCount: 0,
          mergeTreeConflict: false,
          preUndraftReady: true,
          blockingReasons: [],
        } satisfies PipelineRepoStatus
      }

      const opState = await this.deps.detectGitOp(repoCfg.path).catch(() => null)
      const limitBaseRef = manifest.dependsOnBranch || svc.baseBranch || policy.branches.staging
      const cherry =
        devBranch
          ? await this.deps
              .findUnapplied(repoCfg.path, rootBranch, devBranch, limitBaseRef)
              .catch(() => ({ ok: false, applied: [], unapplied: [] }))
          : { ok: false, applied: [], unapplied: [] }

      const audit: PreUndraftAuditResult | null = await this.deps
        .auditPreUndraft(repoCfg.path, {
          branchName: rootBranch,
          expectedIssueKey: issueKey,
          fetch: opts.fetch,
          policy,
        })
        .catch(() => null)

      return {
        repoId: svc.repoId,
        repoName: svc.repoName ?? repoCfg.name,
        role: svc.role ?? 'other',
        rootBranch,
        devBranch,
        inProgressGitOp: opState?.inProgress ?? null,
        hasConflict: Boolean(opState?.inProgress && (opState.conflictedFiles?.length ?? 0) > 0),
        unappliedDevCommits: cherry.ok ? cherry.unapplied.length : 0,
        missingOnStagingCount: audit?.missingOnStagingFromDevelop.length ?? 0,
        stagingVsDevelopDiffCount: audit?.stagingVsDevelopDiffs.length ?? 0,
        mergeTreeConflict: Boolean(audit?.mergeTreeConflict),
        preUndraftReady: audit ? audit.readyToUndraft : true,
        blockingReasons: audit?.blockingReasons ?? [],
      } satisfies PipelineRepoStatus
    })

    const flags = new Set<PipelineAlertFlag>()
    const reopenedKeywords = policy.jiraStatuses.story.reopenedKeywords ?? ['Reopen', 'Re-Open', 'Reopened']
    if (this.reopenedKeys.has(issueKey) || matchesAnyKeyword(jiraStatus, reopenedKeywords)) {
      flags.add('reopen_pending')
    }
    if (repoStatuses.some((r) => r.hasConflict || r.mergeTreeConflict)) {
      flags.add('staging_conflict')
    }
    if (repoStatuses.some((r) => r.unappliedDevCommits > 0)) {
      flags.add('dev_drift')
    }
    if (repoStatuses.some((r) => r.missingOnStagingCount > 0 || r.stagingVsDevelopDiffCount > 0)) {
      flags.add('missing_code_risk')
    }
    if (artifacts.verification.verdict !== 'PASS') {
      flags.add('ai_proof_missing')
    }
    if (manifest.dependsOnIssueKey) {
      const depSnap = this.deps.getJiraSnapshot(manifest.dependsOnIssueKey)
      if (depSnap && resolveBucket(depSnap.status, depSnap.statusCategory, policy) !== 'done_cleanup') {
        flags.add('dependency_blocked')
      }
    }

    const staleDaysThreshold = policy.radar?.staleDraftWarningDays ?? 5
    let draftAgeDays: number | null = null
    if (manifest.stagingMr?.isDraft && manifest.updatedAt) {
      const updatedMs = Date.parse(manifest.updatedAt)
      if (Number.isFinite(updatedMs)) {
        draftAgeDays = Math.max(0, Math.floor((this.deps.now() - updatedMs) / (24 * 60 * 60 * 1000)))
        if (draftAgeDays >= staleDaysThreshold) flags.add('draft_stale')
      }
    }

    const flagList = ALL_FLAGS.filter((f) => flags.has(f))
    const needsAction = bucket === 'active' && flagList.length > 0

    return {
      issueKey,
      parentKey: manifest.parentKey ?? null,
      folderKey,
      summary,
      jiraStatus,
      jiraStatusCategory,
      bucket,
      dependsOnIssueKey: manifest.dependsOnIssueKey ?? null,
      repos: repoStatuses,
      aiArtifacts: {
        hasVerificationReport: artifacts.hasVerificationReport,
        hasHandover: artifacts.hasHandover,
        verdict: artifacts.verification.verdict,
        checks: artifacts.verification.checks,
        uiNotTested: artifacts.verification.uiNotTested,
        visualProofCount: artifacts.totalVisualProofCount,
        summaryExcerpt: artifacts.verification.summaryExcerpt,
        locked: artifacts.locked,
      },
      mrs: {
        devMr: manifest.devMr ?? null,
        stagingMr: manifest.stagingMr ?? null,
        draftAgeDays,
      },
      flags: flagList,
      needsAction,
      nextAction: computeNextAction(flagList, bucket, jiraStatus, manifest.stagingMr ?? null, policy),
      updatedAt: manifest.updatedAt,
    }
  }

  private safePolicy(): WorkflowPolicy {
    return this.deps.readWorkflowPolicy()
  }
}

export const taskPipelineService = new TaskPipelineService()
