import fs from 'node:fs'
import path from 'node:path'
import { getConfig, normalizeIssueKey } from '../config'
import { collectRuntimeSecretsList } from '../utils/diagnostics'
import { ApiError } from '../utils/http'
import { withFileLock, writeJsonAtomic, writeTextAtomic } from '../utils/json-file'
import { detectSecrets, redactText } from '../utils/secret-guard'
import { assertSchemaNotNewer, SUPPORTED_SCHEMA_VERSION } from '../utils/storage-guard'
import { computeWorkspaceRootHash, safeTaskDir } from '../utils/task-graph'
import { attachRepoRuntimes } from './repo-runtime-store'
import {
  auditBranchContamination,
  detectGitOperationState,
  getBranchChangedFiles,
  scanRepoTags,
} from './git-guard.service'
import { readWorkflowPolicy } from './workflow-policy.service'

export const RELEASE_MANIFESTS_SCHEMA_VERSION = SUPPORTED_SCHEMA_VERSION

export type ManifestChecklist = {
  localBuildPass: boolean
  unitTestsPass: boolean
  selfTestedAc: boolean
}

export type ManifestServiceImpact = {
  repoId: string
  repoName?: string
  branch?: string
  baseBranch?: string
  headCommitSha?: string
  role?: string
  buildProfile?: string
  deployTarget?: string
  changedFilesCount?: number
  deployOrder?: number
  dependsOn?: string[]
  previousProdTag?: string | null
  qcTag?: string | null
}

export type ManifestMigration = {
  hasMigration: boolean
  scripts: string[]
  rollbackSteps: string
}

export type ManifestConfigChange = {
  hasConfigChange: boolean
  keys: string[]
  note: string
}

export type ReleaseManifestRecord = {
  schemaVersion: 1
  issueKey: string
  parentKey?: string | null
  folderKey: string
  workspaceRootHash: string
  checklist: ManifestChecklist
  services: ManifestServiceImpact[]
  dependencyOrder: string[]
  migration: ManifestMigration
  configChange: ManifestConfigChange
  releaseNotesInternal: string
  releaseNotesUser: string
  rollbackPlan: string
  rollbackTag?: string | null
  qcTag?: string | null
  riskLevel?: 'low' | 'medium' | 'high'
  hasDowntime?: boolean
  dependsOnIssueKey?: string | null
  dependsOnBranch?: string | null
  devMr?: {
    iid: number
    webUrl: string
    sourceBranch: string
    targetBranch: string
    repoId: string
  } | null
  stagingMr?: {
    iid: number
    webUrl: string
    sourceBranch: string
    targetBranch: string
    isDraft: boolean
    repoId: string
  } | null
  flowType?: 'standard' | 'hotfix'
  hotfixSeverity?: 'critical' | 'high'
  hotfixStartedAt?: string | null
  hotfixMeta?: {
    reason: string
    impact: string
    linkedBug: string
    expeditedReason: string
    followupIssueKey?: string | null
  } | null
  aiDraftUsed: boolean
  aiDraftWarnings: string[]
  approvedByUser: boolean
  approvedAt?: string | null
  updatedAt: string
  exportedPath?: string | null
}

export type ReleaseManifestWorkspaceBucket = {
  workspaceRootHash: string
  updatedAt: string
  manifests: Record<string, ReleaseManifestRecord>
}

export type ReleaseManifestsLedger = {
  schemaVersion: 1
  updatedAt: string
  workspaces: Record<string, ReleaseManifestWorkspaceBucket>
}

let releaseManifestsFileOverride: string | null = null

export function setReleaseManifestsFileForTests(filePath: string | null): void {
  releaseManifestsFileOverride = filePath
}

export function resolveReleaseManifestsPath(explicitFilePath?: string): string {
  if (explicitFilePath) return path.resolve(explicitFilePath)
  if (releaseManifestsFileOverride) return path.resolve(releaseManifestsFileOverride)
  return path.join(getConfig().dataDir, 'release-manifests.json')
}

export function readReleaseManifestsLedger(explicitFilePath?: string): ReleaseManifestsLedger {
  const filePath = resolveReleaseManifestsPath(explicitFilePath)
  if (!fs.existsSync(filePath)) {
    return {
      schemaVersion: RELEASE_MANIFESTS_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      workspaces: {},
    }
  }
  const rawText = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    return {
      schemaVersion: RELEASE_MANIFESTS_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      workspaces: {},
    }
  }
  assertSchemaNotNewer(parsed, 'release-manifests.json')
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      schemaVersion: RELEASE_MANIFESTS_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      workspaces: {},
    }
  }
  const rawObj = parsed as Partial<ReleaseManifestsLedger>
  return {
    schemaVersion: RELEASE_MANIFESTS_SCHEMA_VERSION,
    updatedAt: typeof rawObj.updatedAt === 'string' ? rawObj.updatedAt : new Date().toISOString(),
    workspaces: rawObj.workspaces && typeof rawObj.workspaces === 'object' && !Array.isArray(rawObj.workspaces)
      ? rawObj.workspaces
      : {},
  }
}

export function listApprovedManifests(options?: {
  tasksRootOverride?: string
  manifestsFileOverride?: string
}): ReleaseManifestRecord[] {
  const tasksRoot = path.resolve(options?.tasksRootOverride ?? getConfig().aiTasksRoot)
  const hash = computeWorkspaceRootHash(tasksRoot)
  const ledger = readReleaseManifestsLedger(options?.manifestsFileOverride)
  const bucket = ledger.workspaces[hash]
  if (!bucket || !bucket.manifests) return []
  return Object.values(bucket.manifests).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function getStoredManifest(
  issueKeyRaw: string,
  options?: { tasksRootOverride?: string; manifestsFileOverride?: string },
): ReleaseManifestRecord | null {
  const issueKey = normalizeIssueKey(issueKeyRaw) || issueKeyRaw.trim().toUpperCase()
  const tasksRoot = path.resolve(options?.tasksRootOverride ?? getConfig().aiTasksRoot)
  const hash = computeWorkspaceRootHash(tasksRoot)
  const ledger = readReleaseManifestsLedger(options?.manifestsFileOverride)
  return ledger.workspaces[hash]?.manifests?.[issueKey] ?? null
}

type AiManifestDraftRaw = {
  checklist?: Partial<ManifestChecklist>
  dependencyOrder?: unknown
  migration?: Partial<ManifestMigration>
  configChange?: Partial<ManifestConfigChange>
  releaseNotesInternal?: unknown
  releaseNotesUser?: unknown
  rollbackPlan?: unknown
}

export type ParsedAiManifestDraft = {
  found: boolean
  draft: AiManifestDraftRaw | null
  warnings: string[]
}

const MIGRATION_PATH_RE = /(^|\/)(migrations?|db\/migrate|flyway|liquibase|sql)(\/|$)|\.sql$/i

function toCleanStringArray(value: unknown, max = 30): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
    .slice(0, max)
}

export function readAiManifestDraft(folderKey: string, tasksRootOverride?: string): ParsedAiManifestDraft {
  const tasksRoot = path.resolve(tasksRootOverride ?? getConfig().aiTasksRoot)
  const { dir } = safeTaskDir(tasksRoot, folderKey)
  const draftPath = path.join(dir, 'deployment-manifest.draft.json')
  if (!fs.existsSync(draftPath)) {
    return { found: false, draft: null, warnings: [] }
  }
  const warnings: string[] = []
  let rawText = ''
  try {
    rawText = fs.readFileSync(draftPath, 'utf8').replace(/^\uFEFF/, '')
  } catch {
    return {
      found: true,
      draft: null,
      warnings: ['Không đọc được file deployment-manifest.draft.json.'],
    }
  }

  const secretFindings = detectSecrets(rawText, { runtimeSecrets: collectRuntimeSecretsList() })
  if (secretFindings.length > 0) {
    warnings.push(
      `Phát hiện ${secretFindings.length} chuỗi nhạy cảm trong deployment-manifest.draft.json; sẽ tự che bằng Secret Guard khi lưu.`,
    )
  }

  try {
    const parsed = JSON.parse(rawText) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        found: true,
        draft: null,
        warnings: [...warnings, 'File deployment-manifest.draft.json không đúng cấu trúc JSON object.'],
      }
    }
    return {
      found: true,
      draft: parsed as AiManifestDraftRaw,
      warnings,
    }
  } catch {
    return {
      found: true,
      draft: null,
      warnings: [...warnings, 'File deployment-manifest.draft.json chưa hợp lệ JSON — đang dùng dữ liệu Git thực tế.'],
    }
  }
}

export async function buildHydratedManifestDraft(opts: {
  issueKey: string
  parentKey?: string | null
  folderKey?: string
  tasksRootOverride?: string
  manifestsFileOverride?: string
  verificationExists?: boolean
}): Promise<ReleaseManifestRecord> {
  const issueKey = normalizeIssueKey(opts.issueKey) || opts.issueKey.trim().toUpperCase()
  const folderKey = (opts.folderKey?.trim() || issueKey).toUpperCase()
  const tasksRoot = path.resolve(opts.tasksRootOverride ?? getConfig().aiTasksRoot)
  const hash = computeWorkspaceRootHash(tasksRoot)
  const policy = readWorkflowPolicy()
  const runtimeRepos = attachRepoRuntimes(getConfig().repos)

  const existing = getStoredManifest(issueKey, {
    tasksRootOverride: tasksRoot,
    manifestsFileOverride: opts.manifestsFileOverride,
  })
  const aiDraft = readAiManifestDraft(folderKey, tasksRoot)
  const warnings = [...aiDraft.warnings]

  // 70% truth from live Git repos
  const services: ManifestServiceImpact[] = []
  const detectedMigrationFiles: string[] = []
  let rollbackTag: string | null = null
  let qcTag: string | null = null

  for (const repo of runtimeRepos) {
    if (!repo.path || !fs.existsSync(path.join(repo.path, '.git'))) continue
    const [opState, contamination, tagScan] = await Promise.all([
      detectGitOperationState(repo.path),
      auditBranchContamination(repo.path, 'HEAD', policy),
      scanRepoTags(repo.path, { fetch: false, policy }),
    ])
    if (!rollbackTag && tagScan.previousStableProdTag) rollbackTag = tagScan.previousStableProdTag
    if (!qcTag && tagScan.latestQcTag) qcTag = tagScan.latestQcTag

    const changedFiles = await getBranchChangedFiles(
      repo.path,
      contamination.stagingRef,
      opState.currentBranch,
    )
    const migrationHits = changedFiles.filter((file) => MIGRATION_PATH_RE.test(file))
    detectedMigrationFiles.push(...migrationHits.map((file) => `${repo.id}:${file}`))

    const branchMatchesIssue = opState.currentBranch
      ? opState.currentBranch.toUpperCase().includes(issueKey)
      : false
    const hasCommits = changedFiles.length > 0 || contamination.aheadOfStagingCount > 0

    if (branchMatchesIssue || hasCommits) {
      services.push({
        repoId: repo.id,
        repoName: repo.name,
        branch: opState.currentBranch ?? undefined,
        baseBranch: repo.baseBranch || policy.branches.staging,
        headCommitSha: opState.headSha ?? undefined,
        role: repo.runtime?.role || 'other',
        buildProfile: 'production',
        deployTarget: `prod/${repo.id}`,
        changedFilesCount: changedFiles.length,
      })
    }
  }

  const draftObj = aiDraft.draft
  const draftMigrationScripts = toCleanStringArray(draftObj?.migration?.scripts)
  const mergedScripts = Array.from(new Set([...detectedMigrationFiles, ...draftMigrationScripts]))
  const hasMigration =
    Boolean(draftObj?.migration?.hasMigration) ||
    mergedScripts.length > 0 ||
    Boolean(existing?.migration.hasMigration)

  const defaultRollback = rollbackTag
    ? `Revert/redeploy tag ${rollbackTag} cho các service bị ảnh hưởng và chạy bước hoàn tác dữ liệu nếu cần.`
    : ''

  const dependencyOrder =
    existing?.dependencyOrder.length
      ? existing.dependencyOrder
      : toCleanStringArray(draftObj?.dependencyOrder).length
        ? toCleanStringArray(draftObj?.dependencyOrder)
        : services.map((s) => s.repoId)

  const verificationPassDefault = opts.verificationExists === true

  const record: ReleaseManifestRecord = {
    schemaVersion: RELEASE_MANIFESTS_SCHEMA_VERSION,
    issueKey,
    parentKey: opts.parentKey ?? existing?.parentKey ?? null,
    folderKey,
    workspaceRootHash: hash,
    checklist: {
      localBuildPass:
        existing?.checklist.localBuildPass ??
        (typeof draftObj?.checklist?.localBuildPass === 'boolean'
          ? draftObj.checklist.localBuildPass
          : verificationPassDefault),
      unitTestsPass:
        existing?.checklist.unitTestsPass ??
        (typeof draftObj?.checklist?.unitTestsPass === 'boolean'
          ? draftObj.checklist.unitTestsPass
          : verificationPassDefault),
      selfTestedAc:
        existing?.checklist.selfTestedAc ??
        (typeof draftObj?.checklist?.selfTestedAc === 'boolean'
          ? draftObj.checklist.selfTestedAc
          : false),
    },
    services: services.length > 0 ? services : existing?.services ?? [],
    dependencyOrder,
    migration: {
      hasMigration,
      scripts: mergedScripts,
      rollbackSteps:
        existing?.migration.rollbackSteps ||
        (typeof draftObj?.migration?.rollbackSteps === 'string' ? draftObj.migration.rollbackSteps.trim() : ''),
    },
    configChange: {
      hasConfigChange:
        existing?.configChange.hasConfigChange ?? Boolean(draftObj?.configChange?.hasConfigChange),
      keys: existing?.configChange.keys ?? toCleanStringArray(draftObj?.configChange?.keys),
      note:
        existing?.configChange.note ||
        (typeof draftObj?.configChange?.note === 'string' ? draftObj.configChange.note.trim() : ''),
    },
    releaseNotesInternal:
      existing?.releaseNotesInternal ||
      (typeof draftObj?.releaseNotesInternal === 'string' ? draftObj.releaseNotesInternal.trim() : ''),
    releaseNotesUser:
      existing?.releaseNotesUser ||
      (typeof draftObj?.releaseNotesUser === 'string' ? draftObj.releaseNotesUser.trim() : ''),
    rollbackPlan:
      existing?.rollbackPlan ||
      (typeof draftObj?.rollbackPlan === 'string' ? draftObj.rollbackPlan.trim() : '') ||
      defaultRollback,
    rollbackTag: existing?.rollbackTag ?? rollbackTag,
    qcTag: existing?.qcTag ?? qcTag,
    aiDraftUsed: Boolean(draftObj),
    aiDraftWarnings: warnings,
    approvedByUser: existing?.approvedByUser ?? false,
    approvedAt: existing?.approvedAt ?? null,
    updatedAt: existing?.updatedAt ?? new Date().toISOString(),
    exportedPath: existing?.exportedPath ?? null,
  }

  return record
}

export type ApproveManifestInput = {
  issueKey: string
  parentKey?: string | null
  folderKey?: string
  checklist?: Partial<ManifestChecklist>
  services?: ManifestServiceImpact[]
  dependencyOrder?: string[]
  migration?: Partial<ManifestMigration>
  configChange?: Partial<ManifestConfigChange>
  releaseNotesInternal?: string
  releaseNotesUser?: string
  rollbackPlan?: string
  rollbackTag?: string | null
  qcTag?: string | null
}

function redactManifestField(value: string, includeEmailsAndPaths = true): string {
  if (!value) return ''
  return redactText(value, { runtimeSecrets: collectRuntimeSecretsList(), includeEmailsAndPaths }).trim()
}

export async function approveManifest(
  input: ApproveManifestInput,
  options?: { tasksRootOverride?: string; manifestsFileOverride?: string },
): Promise<ReleaseManifestRecord> {
  const issueKey = normalizeIssueKey(input.issueKey)
  if (!issueKey) {
    throw new ApiError(400, `Mã Jira không hợp lệ: "${input.issueKey}"`)
  }
  const folderKey = (input.folderKey?.trim() || issueKey).toUpperCase()
  const tasksRoot = path.resolve(options?.tasksRootOverride ?? getConfig().aiTasksRoot)
  const { dir: taskDir } = safeTaskDir(tasksRoot, folderKey)
  const hash = computeWorkspaceRootHash(tasksRoot)
  const policy = readWorkflowPolicy()

  const baseDraft = await buildHydratedManifestDraft({
    issueKey,
    parentKey: input.parentKey,
    folderKey,
    tasksRootOverride: tasksRoot,
    manifestsFileOverride: options?.manifestsFileOverride,
  })

  const migration: ManifestMigration = {
    hasMigration: input.migration?.hasMigration ?? baseDraft.migration.hasMigration,
    scripts: (input.migration?.scripts ?? baseDraft.migration.scripts)
      .map((s) => redactManifestField(s, false))
      .filter(Boolean),
    rollbackSteps: redactManifestField(input.migration?.rollbackSteps ?? baseDraft.migration.rollbackSteps),
  }
  const rollbackPlan = redactManifestField(input.rollbackPlan ?? baseDraft.rollbackPlan)

  if (
    policy.approvals.requireRollbackForMigration &&
    migration.hasMigration &&
    !rollbackPlan &&
    !migration.rollbackSteps
  ) {
    throw new ApiError(
      400,
      'Policy yêu cầu nhập Rollback Plan hoặc bước Rollback DB khi task có Migration trước khi xác nhận.',
    )
  }

  const nowIso = new Date().toISOString()
  const exportFilePath = path.join(taskDir, 'deployment-manifest.json')
  const approved: ReleaseManifestRecord = {
    schemaVersion: RELEASE_MANIFESTS_SCHEMA_VERSION,
    issueKey,
    parentKey: input.parentKey ?? baseDraft.parentKey ?? null,
    folderKey,
    workspaceRootHash: hash,
    checklist: {
      localBuildPass: input.checklist?.localBuildPass ?? baseDraft.checklist.localBuildPass,
      unitTestsPass: input.checklist?.unitTestsPass ?? baseDraft.checklist.unitTestsPass,
      selfTestedAc: input.checklist?.selfTestedAc ?? baseDraft.checklist.selfTestedAc,
    },
    services: (input.services ?? baseDraft.services).map((svc) => ({
      ...svc,
      branch: svc.branch ? redactManifestField(svc.branch, false) : undefined,
      deployTarget: svc.deployTarget ? redactManifestField(svc.deployTarget, false) : undefined,
    })),
    dependencyOrder: (input.dependencyOrder ?? baseDraft.dependencyOrder)
      .map((s) => redactManifestField(s, false))
      .filter(Boolean),
    migration,
    configChange: {
      hasConfigChange: input.configChange?.hasConfigChange ?? baseDraft.configChange.hasConfigChange,
      keys: (input.configChange?.keys ?? baseDraft.configChange.keys)
        .map((s) => redactManifestField(s, false))
        .filter(Boolean),
      note: redactManifestField(input.configChange?.note ?? baseDraft.configChange.note),
    },
    releaseNotesInternal: redactManifestField(input.releaseNotesInternal ?? baseDraft.releaseNotesInternal),
    releaseNotesUser: redactManifestField(input.releaseNotesUser ?? baseDraft.releaseNotesUser),
    rollbackPlan,
    rollbackTag: input.rollbackTag !== undefined ? input.rollbackTag : baseDraft.rollbackTag ?? null,
    qcTag: input.qcTag !== undefined ? input.qcTag : baseDraft.qcTag ?? null,
    aiDraftUsed: baseDraft.aiDraftUsed,
    aiDraftWarnings: baseDraft.aiDraftWarnings,
    approvedByUser: true,
    approvedAt: nowIso,
    updatedAt: nowIso,
    exportedPath: exportFilePath,
  }

  const ledgerPath = resolveReleaseManifestsPath(options?.manifestsFileOverride)
  await withFileLock('release-manifests', async () => {
    const ledger = readReleaseManifestsLedger(ledgerPath)
    const currentBucket = ledger.workspaces[hash] ?? {
      workspaceRootHash: hash,
      updatedAt: nowIso,
      manifests: {},
    }
    currentBucket.manifests[issueKey] = approved
    currentBucket.updatedAt = nowIso
    ledger.workspaces[hash] = currentBucket
    ledger.updatedAt = nowIso
    await writeJsonAtomic(ledgerPath, ledger)
  })

  // 1-way export to .ai/tasks/<folderKey>/deployment-manifest.json (after Secret Guard)
  fs.mkdirSync(taskDir, { recursive: true })
  const exportPayload = redactManifestField(JSON.stringify(approved, null, 2))
  // Wait: JSON stringify must stay valid JSON — redact per-field above already handles all string fields safely,
  // and run final secret scan check without breaking JSON syntax unless a non-field somehow leaks.
  const leftoverSecrets = detectSecrets(exportPayload, { runtimeSecrets: collectRuntimeSecretsList() })
  if (leftoverSecrets.length > 0) {
    throw new ApiError(400, 'Phát hiện chuỗi nhạy cảm không thể xuất sang deployment-manifest.json.')
  }
  await writeTextAtomic(exportFilePath, `${JSON.stringify(approved, null, 2)}\n`)

  return approved
}

export async function saveManifestQcTag(
  issueKeyRaw: string,
  qcTagRaw: string,
  options?: { folderKey?: string; tasksRootOverride?: string; manifestsFileOverride?: string },
): Promise<ReleaseManifestRecord> {
  const issueKey = normalizeIssueKey(issueKeyRaw)
  if (!issueKey) {
    throw new ApiError(400, `Mã Jira không hợp lệ: "${issueKeyRaw}"`)
  }
  const qcTag = qcTagRaw.trim()
  if (!qcTag) {
    throw new ApiError(400, 'Thiếu qcTag để lưu vào Manifest')
  }
  const folderKey = (options?.folderKey?.trim() || issueKey).toUpperCase()
  const tasksRoot = path.resolve(options?.tasksRootOverride ?? getConfig().aiTasksRoot)
  const hash = computeWorkspaceRootHash(tasksRoot)
  const ledgerPath = resolveReleaseManifestsPath(options?.manifestsFileOverride)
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
        folderKey,
        tasksRootOverride: tasksRoot,
        manifestsFileOverride: ledgerPath,
      }))
    updated = {
      ...existing,
      qcTag,
      updatedAt: nowIso,
    }
    bucket.manifests[issueKey] = updated
    bucket.updatedAt = nowIso
    ledger.workspaces[hash] = bucket
    ledger.updatedAt = nowIso
    await writeJsonAtomic(ledgerPath, ledger)
  })

  // Keep 1-way export fresh if manifest had already been approved
  if (updated.approvedByUser) {
    const { dir: taskDir } = safeTaskDir(tasksRoot, updated.folderKey || folderKey)
    fs.mkdirSync(taskDir, { recursive: true })
    const exportPath = path.join(taskDir, 'deployment-manifest.json')
    await writeTextAtomic(exportPath, `${JSON.stringify(updated, null, 2)}\n`)
  }

  return updated
}

export async function saveManifestMrLinks(
  issueKeyRaw: string,
  patch: {
    folderKey?: string
    dependsOnIssueKey?: string | null
    devMr?: ReleaseManifestRecord['devMr']
    stagingMr?: ReleaseManifestRecord['stagingMr']
    tasksRootOverride?: string
    manifestsFileOverride?: string
  },
): Promise<ReleaseManifestRecord> {
  const issueKey = normalizeIssueKey(issueKeyRaw)
  if (!issueKey) {
    throw new ApiError(400, `Mã Jira không hợp lệ: "${issueKeyRaw}"`)
  }
  const folderKey = (patch.folderKey?.trim() || issueKey).toUpperCase()
  const tasksRoot = path.resolve(patch.tasksRootOverride ?? getConfig().aiTasksRoot)
  const hash = computeWorkspaceRootHash(tasksRoot)
  const ledgerPath = resolveReleaseManifestsPath(patch.manifestsFileOverride)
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
        folderKey,
        tasksRootOverride: tasksRoot,
        manifestsFileOverride: ledgerPath,
      }))
    updated = {
      ...existing,
      dependsOnIssueKey: patch.dependsOnIssueKey !== undefined ? patch.dependsOnIssueKey : existing.dependsOnIssueKey,
      devMr: patch.devMr !== undefined ? patch.devMr : existing.devMr,
      stagingMr: patch.stagingMr !== undefined ? patch.stagingMr : existing.stagingMr,
      updatedAt: nowIso,
    }
    bucket.manifests[issueKey] = updated
    bucket.updatedAt = nowIso
    ledger.workspaces[hash] = bucket
    ledger.updatedAt = nowIso
    await writeJsonAtomic(ledgerPath, ledger)
  })
  return updated
}
