import fs from 'node:fs'
import path from 'node:path'
import { getConfig, normalizeIssueKey } from '../config'
import { withActiveSubmission } from '../utils/active-submissions'
import { collectRuntimeSecretsList } from '../utils/diagnostics'
import { ApiError, axiosFailure, createPatClient } from '../utils/http'
import { withFileLock, writeJsonAtomic, writeTextAtomic } from '../utils/json-file'
import { matchesWorkflowStatus } from '../utils/jira-workflow-machine'
import {
  aggregateReleaseServices,
  buildProdDeployPackMarkdown,
  buildServiceSubtaskSpec,
  evaluateStoryDor,
  type AggregatedReleaseService,
  type DependencyIssue,
  type DorEvaluation,
  type ReleaseCandidateStoryInput,
} from '../utils/release-dor'
import { redactText } from '../utils/secret-guard'
import { safeTaskDir, computeWorkspaceRootHash } from '../utils/task-graph'
import type { BulkCreateSubtasksResult, BulkSubtaskItemInput, SubtaskCreateMeta } from '../utils/us-breakdown'
import { isPastStagingCutoff, type CutoffEvaluation, type WorkflowPolicy } from '../utils/workflow-policy'
import { invalidateActivityCache } from './activity.service'
import { getLiveActiveHotfixes, recordLocalMutation, type LocalMutationChange } from './jira-sync.service'
import { resolveEffectiveStgFreeze, type LiveHotfixTicket } from '../utils/hotfix-rules'
import {
  addComment,
  createBulkSubtasks,
  getSubtaskCreateMeta,
  type BulkSubtasksIo,
  type SubtaskMetaIo,
} from './jira.service'
import {
  buildHydratedManifestDraft,
  listApprovedManifests,
  readReleaseManifestsLedger,
  resolveReleaseManifestsPath,
  type ReleaseManifestRecord,
} from './release-manifest.service'
import { readVerificationReport } from './taskpack.service'
import { readWorkflowPolicy } from './workflow-policy.service'

export const RELEASE_READINESS_CACHE_TTL_MS = 60_000
const RELEASE_MAX_RESULTS = 80

export type RawReleaseSearchIssue = {
  key: string
  fields: {
    summary?: string
    updated?: string
    status?: { name?: string }
    issuetype?: { name?: string }
    assignee?: { displayName?: string; name?: string } | null
    [key: string]: unknown
  }
}

export type ReleaseCandidateStoryView = {
  issueKey: string
  summary: string
  status: string
  issueType: string
  url: string | null
  assigneeName: string | null
  sprintName: string | null
  updatedAt: string | null
  manifest: ReleaseManifestRecord | null
  verificationStatus: string | null
  dor: DorEvaluation
  missingFields: string[]
}

export type ReleaseReadinessResponse = {
  sprintName: string | null
  schedule: {
    cutoff: CutoffEvaluation
    releaseDayLabel: string
    releaseWindow: string
    stgFreezeActive: boolean
    stgFreezeReason: string | null
  }
  cache: {
    cached: boolean
    fetchedAt: string
    ttlSeconds: number
  }
  readyForProd: ReleaseCandidateStoryView[]
  onStagingWatch: ReleaseCandidateStoryView[]
  services: AggregatedReleaseService[]
  dependencyIssues: DependencyIssue[]
  summary: {
    readyForProdCount: number
    onStagingCount: number
    readyServicesCount: number
    blockedServicesCount: number
    warningServicesCount: number
  }
  warnings: string[]
}

export type ReleaseServiceInlinePatch = {
  serviceName: string
  repoId?: string
  deployOrder?: number | null
  buildProfile?: string
  deployTarget?: string
  dependsOn?: string[]
  previousProdTag?: string | null
  qcTag?: string | null
  headCommitSha?: string
}

export type ReleaseManifestProdPatch = {
  previousProdTag?: string | null
  qcTag?: string | null
  releaseNotesInternal?: string
  releaseNotesUser?: string
  rollbackPlan?: string
  riskLevel?: 'low' | 'medium' | 'high'
  hasDowntime?: boolean
  approvedByUser?: boolean
  migration?: {
    hasMigration?: boolean
    scripts?: string[]
    rollbackSteps?: string
  }
  configChange?: {
    hasConfigChange?: boolean
    keys?: string[]
    note?: string
  }
  servicePatch?: ReleaseServiceInlinePatch
}

export type BuildSubtaskPreviewItem = {
  serviceKey: string
  serviceName: string
  issueKeys: string[]
  deployOrder: number | null
  qcTag: string | null
  previousProdTag: string | null
  summary: string
  description: string
  redactedCount: number
  alreadyExists: boolean
  existingKey: string | null
  dorStatus: 'ready' | 'warning' | 'blocked'
}

export type BuildSubtasksPreviewResponse = {
  parentIssueKey: string
  meta: SubtaskCreateMeta
  items: BuildSubtaskPreviewItem[]
  dependencyIssues: DependencyIssue[]
  redactedCount: number
}

export type BuildSubtaskExecutionItem = {
  serviceName: string
  summary: string
  status: 'created' | 'skipped' | 'failed'
  issueKey?: string
  url?: string
  error?: string
  retryable: boolean
}

export type BuildSubtasksExecutionResult = {
  ok: boolean
  partialSuccess: boolean
  parentIssueKey: string
  createdCount: number
  skippedCount: number
  failedCount: number
  items: BuildSubtaskExecutionItem[]
  redactedCount: number
  warnings: string[]
}

export type ProdDeployPackResult = {
  ok: boolean
  title: string
  markdown: string
  redactedCount: number
  publishedIssueKey: string | null
}

export type ReleasePackIo = {
  now?: () => number
  readPolicy?: () => WorkflowPolicy
  hasJiraPat?: () => boolean
  getJiraBaseUrl?: () => string
  getRepoPathsById?: () => Record<string, string>
  searchIssues?: (jql: string, fields: string) => Promise<RawReleaseSearchIssue[]>
  listManifests?: () => ReleaseManifestRecord[]
  readVerificationStatus?: (folderKey: string) => string | null
  manifestsFileOverride?: string
  tasksRootOverride?: string
  getSubtaskMeta?: (parentKey: string) => Promise<SubtaskCreateMeta>
  createBulkSubtasksFn?: (
    parentKey: string,
    input: {
      issueTypeId?: string | null
      inheritComponents?: boolean
      inheritPriority?: boolean
      items: BulkSubtaskItemInput[]
    },
  ) => Promise<BulkCreateSubtasksResult>
  subtaskMetaIo?: SubtaskMetaIo
  bulkSubtasksIo?: BulkSubtasksIo
  addCommentFn?: (key: string, body: string) => Promise<void>
  recordMutation?: (key: string, change?: LocalMutationChange) => void
  invalidateCache?: () => void
  runtimeSecrets?: () => string[]
  getLiveHotfixes?: () => LiveHotfixTicket[]
}

let readinessCache: { key: string; expiresAt: number; value: ReleaseReadinessResponse } | null = null

export function invalidateReleaseReadinessCache(): void {
  readinessCache = null
}

function escapeJqlValue(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function buildReleaseCandidatesJql(policy: WorkflowPolicy, projectKey?: string): string {
  const ready = escapeJqlValue(policy.jiraStatuses.story.readyForProd)
  const onStaging = escapeJqlValue(policy.jiraStatuses.story.onStaging)
  const scopeParts: string[] = [
    `(status = "${ready}" OR status = "${onStaging}")`,
    'issuetype != Sub-task',
    'sprint in openSprints()',
  ]
  const cleanProj = projectKey?.trim().toUpperCase()
  if (cleanProj && /^[A-Z][A-Z0-9_]{0,19}$/.test(cleanProj)) {
    scopeParts.unshift(`project = "${cleanProj}"`)
  }
  return `${scopeParts.join(' AND ')} ORDER BY updated DESC`
}

async function defaultSearchReleaseIssues(jql: string, fields: string): Promise<RawReleaseSearchIssue[]> {
  const cfg = getConfig()
  const client = createPatClient(cfg.jiraBaseUrl, cfg.jiraPat, cfg.allowSelfSignedSsl)
  const res = await client.get<{ issues?: RawReleaseSearchIssue[] }>('/rest/api/2/search', {
    params: { jql, fields, startAt: 0, maxResults: RELEASE_MAX_RESULTS },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  return Array.isArray(res.data?.issues) ? res.data.issues : []
}

function defaultRepoPathsMap(): Record<string, string> {
  const map: Record<string, string> = {}
  try {
    for (const r of getConfig().repos) {
      map[r.id] = r.path
    }
  } catch {
    // Ignore when config uninitialized in isolated unit tests
  }
  return map
}

function extractSprintNameFromFields(fields: Record<string, unknown>): string | null {
  for (const val of Object.values(fields)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && /name=([^,\]]+)/.test(item)) {
          const m = /name=([^,\]]+)/.exec(item)
          if (m?.[1]) return m[1].trim()
        } else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
          const n = ((item as { name: string }).name).trim()
          if (n) return n
        }
      }
    }
  }
  return null
}

function resolveReleaseDayLabel(policy: WorkflowPolicy): string {
  const dayNames = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy']
  return dayNames[policy.schedule.releaseDay] ?? 'Thứ Năm'
}

export async function getReleaseReadiness(
  options?: {
    projectKey?: string
    selectedIssueKeys?: string[]
    refresh?: boolean
  },
  io: ReleasePackIo = {},
): Promise<ReleaseReadinessResponse> {
  const useSharedCache = Object.keys(io).length === 0
  const nowMs = (io.now ?? Date.now)()
  const policy = (io.readPolicy ?? readWorkflowPolicy)()
  const cleanProj = options?.projectKey?.trim().toUpperCase() || ''
  const selectionSig = (options?.selectedIssueKeys ?? []).map((k) => k.trim().toUpperCase()).sort().join(',')
  const cacheKey = `${cleanProj}|${selectionSig}|${policy.updatedAt ?? ''}|${policy.stgFreeze?.manualOverride ? '1' : '0'}`

  if (useSharedCache && !options?.refresh && readinessCache && readinessCache.key === cacheKey && readinessCache.expiresAt > nowMs) {
    return {
      ...readinessCache.value,
      cache: { ...readinessCache.value.cache, cached: true },
    }
  }

  const warnings: string[] = []
  const manifests = (io.listManifests ?? (() => listApprovedManifests({ tasksRootOverride: io.tasksRootOverride, manifestsFileOverride: io.manifestsFileOverride })))()
  const manifestByKey = new Map<string, ReleaseManifestRecord>()
  for (const m of manifests) {
    manifestByKey.set(m.issueKey.toUpperCase(), m)
  }

  const jiraBaseUrl = (io.getJiraBaseUrl ?? (() => {
    try { return getConfig().jiraBaseUrl.replace(/\/+$/, '') } catch { return '' }
  }))()
  const hasPat = (io.hasJiraPat ?? (() => {
    try { return Boolean(getConfig().jiraPat) } catch { return false }
  }))()
  const readVerStatus =
    io.readVerificationStatus ??
    ((folderKey: string) => {
      try {
        const rep = readVerificationReport(folderKey)
        return rep.exists ? rep.status : null
      } catch {
        return null
      }
    })

  let searchedIssues: RawReleaseSearchIssue[] = []
  if (io.searchIssues || hasPat) {
    try {
      const jql = buildReleaseCandidatesJql(policy, cleanProj || undefined)
      searchedIssues = await (io.searchIssues ?? defaultSearchReleaseIssues)(
        jql,
        'summary,status,issuetype,assignee,updated',
      )
    } catch (err) {
      warnings.push(
        `Không truy vấn được Jira JQL openSprints (${err instanceof Error ? err.message : 'lỗi kết nối'}) — đang hiển thị từ Manifest cục bộ.`,
      )
    }
  } else {
    warnings.push('Chưa cấu hình JIRA_PAT — đang tổng hợp danh sách từ Release Manifest cục bộ.')
  }

  const readyForProd: ReleaseCandidateStoryView[] = []
  const onStagingWatch: ReleaseCandidateStoryView[] = []
  const seenKeys = new Set<string>()
  let detectedSprintName: string | null = null

  for (const raw of searchedIssues) {
    const key = raw.key?.trim().toUpperCase()
    if (!key || seenKeys.has(key)) continue
    seenKeys.add(key)

    const status = (raw.fields.status?.name ?? '').trim()
    const sprintName = extractSprintNameFromFields(raw.fields)
    if (!detectedSprintName && sprintName) detectedSprintName = sprintName

    const manifest = manifestByKey.get(key) ?? null
    const folderKey = manifest?.folderKey || key
    const verificationStatus = readVerStatus(folderKey)
    const dor = evaluateStoryDor({ manifest, verificationStatus, policy })

    const view: ReleaseCandidateStoryView = {
      issueKey: key,
      summary: (raw.fields.summary ?? '').trim() || key,
      status: status || policy.jiraStatuses.story.readyForProd,
      issueType: (raw.fields.issuetype?.name ?? 'Story').trim(),
      url: jiraBaseUrl ? `${jiraBaseUrl}/browse/${key}` : null,
      assigneeName: raw.fields.assignee?.displayName ?? raw.fields.assignee?.name ?? null,
      sprintName,
      updatedAt: raw.fields.updated ?? manifest?.updatedAt ?? null,
      manifest,
      verificationStatus,
      dor,
      missingFields: dor.missingFields,
    }

    if (matchesWorkflowStatus(status, policy.jiraStatuses.story.readyForProd)) {
      readyForProd.push(view)
    } else if (matchesWorkflowStatus(status, policy.jiraStatuses.story.onStaging)) {
      onStagingWatch.push(view)
    }
  }

  // Fallback / Merge manifests not returned by openSprints (e.g. local-only drafts or Kanban)
  if (searchedIssues.length === 0) {
    for (const manifest of manifests) {
      const key = manifest.issueKey.toUpperCase()
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      const verificationStatus = readVerStatus(manifest.folderKey || key)
      const dor = evaluateStoryDor({ manifest, verificationStatus, policy })
      readyForProd.push({
        issueKey: key,
        summary: manifest.releaseNotesUser || manifest.releaseNotesInternal || key,
        status: policy.jiraStatuses.story.readyForProd,
        issueType: 'Story',
        url: jiraBaseUrl ? `${jiraBaseUrl}/browse/${key}` : null,
        assigneeName: null,
        sprintName: null,
        updatedAt: manifest.updatedAt,
        manifest,
        verificationStatus,
        dor,
        missingFields: dor.missingFields,
      })
    }
  }

  const allCandidates = [...readyForProd, ...onStagingWatch]
  const selectedSet =
    options?.selectedIssueKeys && options.selectedIssueKeys.length > 0
      ? new Set(options.selectedIssueKeys.map((k) => k.trim().toUpperCase()))
      : null

  const activeStories: ReleaseCandidateStoryInput[] = (
    selectedSet ? allCandidates.filter((s) => selectedSet.has(s.issueKey)) : readyForProd
  ).map((s) => ({
    issueKey: s.issueKey,
    summary: s.summary,
    status: s.status,
    issueType: s.issueType,
    url: s.url,
    assigneeName: s.assigneeName,
    sprintName: s.sprintName,
    updatedAt: s.updatedAt,
    manifest: s.manifest,
    verificationStatus: s.verificationStatus,
  }))

  const repoPathMap = (io.getRepoPathsById ?? defaultRepoPathsMap)()
  const { services, dependencyIssues } = aggregateReleaseServices(activeStories, policy, repoPathMap)
  const effectiveFreeze = resolveEffectiveStgFreeze(
    policy,
    io.getLiveHotfixes ? io.getLiveHotfixes() : getLiveActiveHotfixes(),
  )

  const response: ReleaseReadinessResponse = {
    sprintName: detectedSprintName,
    schedule: {
      cutoff: isPastStagingCutoff(policy, new Date(nowMs)),
      releaseDayLabel: resolveReleaseDayLabel(policy),
      releaseWindow: `${resolveReleaseDayLabel(policy)} ${policy.schedule.releaseWindowStart}–${policy.schedule.releaseWindowEnd} (${policy.schedule.timezone})`,
      stgFreezeActive: effectiveFreeze.active,
      stgFreezeReason: effectiveFreeze.reason,
    },
    cache: {
      cached: false,
      fetchedAt: new Date(nowMs).toISOString(),
      ttlSeconds: Math.round(RELEASE_READINESS_CACHE_TTL_MS / 1000),
    },
    readyForProd,
    onStagingWatch,
    services,
    dependencyIssues,
    summary: {
      readyForProdCount: readyForProd.length,
      onStagingCount: onStagingWatch.length,
      readyServicesCount: services.filter((s) => s.dor.status === 'ready').length,
      blockedServicesCount: services.filter((s) => s.dor.status === 'blocked').length,
      warningServicesCount: services.filter((s) => s.dor.status === 'warning').length,
    },
    warnings,
  }

  if (useSharedCache) {
    readinessCache = { key: cacheKey, expiresAt: nowMs + RELEASE_READINESS_CACHE_TTL_MS, value: response }
  }
  return response
}

export async function patchReleaseManifestProdFields(
  issueKeyRaw: string,
  patch: ReleaseManifestProdPatch,
  io: ReleasePackIo = {},
): Promise<ReleaseManifestRecord> {
  const issueKey = normalizeIssueKey(issueKeyRaw)
  if (!issueKey) {
    throw new ApiError(400, `Mã Jira không hợp lệ: "${issueKeyRaw}"`)
  }
  const runtimeSecrets = (io.runtimeSecrets ?? collectRuntimeSecretsList)()
  const cleanText = (v: string | null | undefined, includeEmailsAndPaths = true) =>
    v ? redactText(v, { runtimeSecrets, includeEmailsAndPaths }).trim() : ''

  const tasksRoot = path.resolve(io.tasksRootOverride ?? getConfig().aiTasksRoot)
  const hash = computeWorkspaceRootHash(tasksRoot)
  const ledgerPath = resolveReleaseManifestsPath(io.manifestsFileOverride)
  const nowIso = new Date().toISOString()

  let updated!: ReleaseManifestRecord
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

    const nextServices = [...(existing.services ?? [])]
    if (patch.servicePatch?.serviceName?.trim()) {
      const sp = patch.servicePatch
      const targetLower = sp.serviceName.trim().toLowerCase()
      const idx = nextServices.findIndex(
        (s) =>
          (s.repoName ?? '').trim().toLowerCase() === targetLower ||
          s.repoId.trim().toLowerCase() === targetLower ||
          (sp.repoId && s.repoId.trim().toLowerCase() === sp.repoId.trim().toLowerCase()),
      )
      const current = idx >= 0 ? nextServices[idx]! : { repoId: sp.repoId?.trim() || sp.serviceName.trim(), repoName: sp.serviceName.trim() }
      const nextSvc = {
        ...current,
        ...(sp.deployOrder !== undefined
          ? { deployOrder: sp.deployOrder === null ? undefined : Math.max(1, Math.trunc(sp.deployOrder)) }
          : {}),
        ...(sp.buildProfile !== undefined ? { buildProfile: cleanText(sp.buildProfile, false) } : {}),
        ...(sp.deployTarget !== undefined ? { deployTarget: cleanText(sp.deployTarget, false) } : {}),
        ...(sp.dependsOn !== undefined
          ? { dependsOn: sp.dependsOn.map((d) => cleanText(d, false)).filter(Boolean) }
          : {}),
        ...(sp.previousProdTag !== undefined
          ? { previousProdTag: sp.previousProdTag ? cleanText(sp.previousProdTag, false) : null }
          : {}),
        ...(sp.qcTag !== undefined ? { qcTag: sp.qcTag ? cleanText(sp.qcTag, false) : null } : {}),
        ...(sp.headCommitSha !== undefined ? { headCommitSha: cleanText(sp.headCommitSha, false) } : {}),
      }
      if (idx >= 0) nextServices[idx] = nextSvc
      else nextServices.push(nextSvc)
    }

    const nextRollbackTag =
      patch.previousProdTag !== undefined
        ? patch.previousProdTag
          ? cleanText(patch.previousProdTag, false)
          : null
        : patch.servicePatch?.previousProdTag !== undefined
          ? patch.servicePatch.previousProdTag
            ? cleanText(patch.servicePatch.previousProdTag, false)
            : null
          : existing.rollbackTag

    const nextQcTag =
      patch.qcTag !== undefined
        ? patch.qcTag
          ? cleanText(patch.qcTag, false)
          : null
        : patch.servicePatch?.qcTag !== undefined
          ? patch.servicePatch.qcTag
            ? cleanText(patch.servicePatch.qcTag, false)
            : null
          : existing.qcTag

    const nextMigration = patch.migration
      ? {
          hasMigration: patch.migration.hasMigration ?? existing.migration.hasMigration,
          scripts:
            patch.migration.scripts !== undefined
              ? patch.migration.scripts.map((s) => cleanText(s, false)).filter(Boolean)
              : existing.migration.scripts,
          rollbackSteps:
            patch.migration.rollbackSteps !== undefined
              ? cleanText(patch.migration.rollbackSteps)
              : existing.migration.rollbackSteps,
        }
      : existing.migration

    const nextConfig = patch.configChange
      ? {
          hasConfigChange: patch.configChange.hasConfigChange ?? existing.configChange.hasConfigChange,
          keys:
            patch.configChange.keys !== undefined
              ? patch.configChange.keys.map((s) => cleanText(s, false)).filter(Boolean)
              : existing.configChange.keys,
          note: patch.configChange.note !== undefined ? cleanText(patch.configChange.note) : existing.configChange.note,
        }
      : existing.configChange

    const approvedByUser = patch.approvedByUser ?? existing.approvedByUser
    updated = {
      ...existing,
      services: nextServices,
      migration: nextMigration,
      configChange: nextConfig,
      rollbackTag: nextRollbackTag,
      qcTag: nextQcTag,
      releaseNotesInternal:
        patch.releaseNotesInternal !== undefined ? cleanText(patch.releaseNotesInternal) : existing.releaseNotesInternal,
      releaseNotesUser:
        patch.releaseNotesUser !== undefined ? cleanText(patch.releaseNotesUser) : existing.releaseNotesUser,
      rollbackPlan: patch.rollbackPlan !== undefined ? cleanText(patch.rollbackPlan) : existing.rollbackPlan,
      riskLevel: patch.riskLevel ?? existing.riskLevel,
      hasDowntime: patch.hasDowntime ?? existing.hasDowntime,
      approvedByUser,
      approvedAt: approvedByUser ? existing.approvedAt || nowIso : null,
      updatedAt: nowIso,
    }

    bucket.manifests[issueKey] = updated
    bucket.updatedAt = nowIso
    ledger.workspaces[hash] = bucket
    ledger.updatedAt = nowIso
    await writeJsonAtomic(ledgerPath, ledger)
  })

  if (updated.approvedByUser) {
    const { dir: taskDir } = safeTaskDir(tasksRoot, updated.folderKey || issueKey)
    if (fs.existsSync(taskDir)) {
      await writeTextAtomic(path.join(taskDir, 'deployment-manifest.json'), `${JSON.stringify(updated, null, 2)}\n`)
    }
  }

  invalidateReleaseReadinessCache()
  return updated
}

export async function previewBuildSubtasks(
  input: {
    parentIssueKey: string
    issueKeys?: string[]
    serviceNames?: string[]
    projectKey?: string
    releaseTitle?: string
  },
  io: ReleasePackIo = {},
): Promise<BuildSubtasksPreviewResponse> {
  const parentIssueKey = normalizeIssueKey(input.parentIssueKey)
  if (!parentIssueKey) {
    throw new ApiError(400, `Mã ticket Release cha không hợp lệ: "${input.parentIssueKey}"`)
  }

  const [readiness, meta] = await Promise.all([
    getReleaseReadiness({ projectKey: input.projectKey, selectedIssueKeys: input.issueKeys }, io),
    (io.getSubtaskMeta ?? ((k) => getSubtaskCreateMeta(k, io.subtaskMetaIo ?? {})))(parentIssueKey),
  ])

  const filterSet =
    input.serviceNames && input.serviceNames.length > 0
      ? new Set(input.serviceNames.map((n) => n.trim().toLowerCase()))
      : null
  const targetServices = filterSet
    ? readiness.services.filter((s) => filterSet.has(s.serviceKey) || filterSet.has(s.repoId.toLowerCase()))
    : readiness.services

  const existingBySummary = new Map<string, string>()
  for (const existing of meta.existingSubtasks ?? []) {
    existingBySummary.set(existing.summary.trim().toLowerCase(), existing.key)
  }

  const runtimeSecrets = (io.runtimeSecrets ?? collectRuntimeSecretsList)()
  let totalRedacted = 0
  const items: BuildSubtaskPreviewItem[] = targetServices.map((svc) => {
    const spec = buildServiceSubtaskSpec(svc, {
      releaseTitle: input.releaseTitle,
      releaseWindow: readiness.schedule.releaseWindow,
      runtimeSecrets,
    })
    totalRedacted += spec.redactedCount
    const existingKey = existingBySummary.get(spec.summary.trim().toLowerCase()) ?? null
    return {
      serviceKey: svc.serviceKey,
      serviceName: svc.serviceName,
      issueKeys: svc.issueKeys,
      deployOrder: svc.deployOrder,
      qcTag: svc.qcTag,
      previousProdTag: svc.previousProdTag,
      summary: spec.summary,
      description: spec.description,
      redactedCount: spec.redactedCount,
      alreadyExists: Boolean(existingKey),
      existingKey,
      dorStatus: svc.dor.status,
    }
  })

  return {
    parentIssueKey,
    meta,
    items,
    dependencyIssues: readiness.dependencyIssues,
    redactedCount: totalRedacted,
  }
}

export async function createBuildSubtasks(
  input: {
    parentIssueKey: string
    issueKeys?: string[]
    serviceNames?: string[]
    issueTypeId?: string | null
    assigneeUsername?: string | null
    inheritComponents?: boolean
    inheritPriority?: boolean
    releaseTitle?: string
  },
  io: ReleasePackIo = {},
): Promise<BuildSubtasksExecutionResult> {
  const preview = await previewBuildSubtasks(
    {
      parentIssueKey: input.parentIssueKey,
      issueKeys: input.issueKeys,
      serviceNames: input.serviceNames,
      releaseTitle: input.releaseTitle,
    },
    io,
  )
  const parentIssueKey = preview.parentIssueKey
  const skippedItems = preview.items.filter((item) => item.alreadyExists)
  const toCreate = preview.items.filter((item) => !item.alreadyExists)

  const outItems: BuildSubtaskExecutionItem[] = skippedItems.map((item) => ({
    serviceName: item.serviceName,
    summary: item.summary,
    status: 'skipped',
    issueKey: item.existingKey ?? undefined,
    retryable: false,
  }))

  let createdCount = 0
  let failedCount = 0
  const warnings: string[] = []

  if (toCreate.length > 0) {
    const bulkItems: BulkSubtaskItemInput[] = toCreate.map((svc) => ({
      summary: svc.summary,
      description: svc.description,
      scope: svc.serviceName,
      assignee: input.assigneeUsername?.trim() ? { name: input.assigneeUsername.trim() } : undefined,
    }))

    const bulkRes = await withActiveSubmission(async () => {
      const fn =
        io.createBulkSubtasksFn ??
        ((k: string, payload: Parameters<typeof createBulkSubtasks>[1]) =>
          createBulkSubtasks(k, payload, io.bulkSubtasksIo ?? {}))
      const res = await fn(parentIssueKey, {
        issueTypeId: input.issueTypeId,
        inheritComponents: input.inheritComponents,
        inheritPriority: input.inheritPriority,
        items: bulkItems,
      })
      const rec = io.recordMutation ?? recordLocalMutation
      rec(parentIssueKey, { touched: true })
      for (const r of res.results) {
        if (r.ok && r.key) rec(r.key, { touched: true })
      }
      ;(io.invalidateCache ?? invalidateActivityCache)()
      return res
    })

    for (let i = 0; i < toCreate.length; i += 1) {
      const svc = toCreate[i]!
      const resRow = bulkRes.results.find((r) => r.index === i) ?? bulkRes.results[i]
      if (resRow?.ok && resRow.key) {
        createdCount += 1
        outItems.push({
          serviceName: svc.serviceName,
          summary: svc.summary,
          status: 'created',
          issueKey: resRow.key,
          url: resRow.url ?? undefined,
          retryable: false,
        })
      } else {
        failedCount += 1
        outItems.push({
          serviceName: svc.serviceName,
          summary: svc.summary,
          status: 'failed',
          error: resRow?.error || 'Tạo Subtask [Build] thất bại',
          retryable: true,
        })
      }
    }
  } else {
    warnings.push('Tất cả Service được chọn đã có Subtask [Build] trên ticket cha.')
  }

  return {
    ok: failedCount === 0,
    partialSuccess: failedCount > 0 && (createdCount > 0 || skippedItems.length > 0),
    parentIssueKey,
    createdCount,
    skippedCount: skippedItems.length,
    failedCount,
    items: outItems,
    redactedCount: preview.redactedCount,
    warnings,
  }
}

export async function generateProdDeployPack(
  input: {
    issueKeys?: string[]
    releaseTitle?: string
    releaseWindowOverride?: string
    publishToIssueKey?: string | null
    projectKey?: string
  },
  io: ReleasePackIo = {},
): Promise<ProdDeployPackResult> {
  const readiness = await getReleaseReadiness(
    { projectKey: input.projectKey, selectedIssueKeys: input.issueKeys },
    io,
  )
  const selectedSet =
    input.issueKeys && input.issueKeys.length > 0
      ? new Set(input.issueKeys.map((k) => k.trim().toUpperCase()))
      : null
  const allStories = [...readiness.readyForProd, ...readiness.onStagingWatch]
  const chosenStories: ReleaseCandidateStoryInput[] = (
    selectedSet ? allStories.filter((s) => selectedSet.has(s.issueKey)) : readiness.readyForProd
  ).map((s) => ({
    issueKey: s.issueKey,
    summary: s.summary,
    status: s.status,
    issueType: s.issueType,
    url: s.url,
    assigneeName: s.assigneeName,
    sprintName: s.sprintName,
    updatedAt: s.updatedAt,
    manifest: s.manifest,
    verificationStatus: s.verificationStatus,
  }))

  const runtimeSecrets = (io.runtimeSecrets ?? collectRuntimeSecretsList)()
  const built = buildProdDeployPackMarkdown({
    releaseTitle: input.releaseTitle,
    sprintName: readiness.sprintName,
    releaseWindowLabel: input.releaseWindowOverride?.trim() || readiness.schedule.releaseWindow,
    stories: chosenStories,
    services: readiness.services,
    dependencyIssues: readiness.dependencyIssues,
    runtimeSecrets,
  })

  let publishedIssueKey: string | null = null
  const rawTarget = input.publishToIssueKey?.trim()
  if (rawTarget) {
    const normalizedTarget = normalizeIssueKey(rawTarget)
    if (!normalizedTarget) {
      throw new ApiError(400, `Mã ticket Jira nhận comment không hợp lệ: "${rawTarget}"`)
    }
    await withActiveSubmission(async () => {
      await (io.addCommentFn ?? addComment)(normalizedTarget, built.markdown)
      ;(io.recordMutation ?? recordLocalMutation)(normalizedTarget, { commentsAdded: 1 })
      ;(io.invalidateCache ?? invalidateActivityCache)()
    })
    publishedIssueKey = normalizedTarget
  }

  return {
    ok: true,
    title: built.title,
    markdown: built.markdown,
    redactedCount: built.redactedCount,
    publishedIssueKey,
  }
}
