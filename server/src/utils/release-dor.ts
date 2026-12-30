import type { ManifestServiceImpact, ReleaseManifestRecord } from '../services/release-manifest.service'
import { detectSecrets, redactText } from './secret-guard'
import { isValidProdTag, isValidQcTag, type WorkflowPolicy } from './workflow-policy'

export type DorStatus = 'ready' | 'warning' | 'blocked'

export type DorCheckItem = {
  id:
    | 'manifestApproved'
    | 'verificationPass'
    | 'commitHash'
    | 'qcTag'
    | 'previousProdTag'
    | 'deployOrder'
    | 'migrationPair'
    | 'buildAndTarget'
    | 'releaseNotes'
    | 'hasServices'
  label: string
  severity: 'pass' | 'warn' | 'fail'
  blocking: boolean
  message: string
}

export type DorEvaluation = {
  score: number
  status: DorStatus
  checks: DorCheckItem[]
  missingFields: string[]
}

export type ReleaseCandidateStoryInput = {
  issueKey: string
  summary: string
  status: string
  issueType?: string
  url?: string | null
  assigneeName?: string | null
  sprintName?: string | null
  updatedAt?: string | null
  manifest: ReleaseManifestRecord | null
  verificationStatus: string | null
}

export type AggregatedMigrationEntry = {
  issueKey: string
  scripts: string[]
  rollbackSteps: string
}

export type AggregatedConfigEntry = {
  issueKey: string
  keys: string[]
  note: string
}

export type AggregatedReleaseService = {
  serviceKey: string
  serviceName: string
  repoId: string
  repoPath: string | null
  role: string | null
  issueKeys: string[]
  branch: string | null
  commitHash: string | null
  qcTag: string | null
  previousProdTag: string | null
  buildProfile: string | null
  deployTarget: string | null
  deployOrder: number | null
  dependsOn: string[]
  migrations: AggregatedMigrationEntry[]
  envOrConfigChanges: AggregatedConfigEntry[]
  releaseNotesInternal: string[]
  releaseNotesUser: string[]
  dor: DorEvaluation
}

export type DependencyIssue = {
  type: 'cycle' | 'order_conflict' | 'external_dependency'
  severity: 'fail' | 'warn'
  services: string[]
  message: string
}

function summarizeChecks(checks: DorCheckItem[]): DorEvaluation {
  const total = checks.length || 1
  let points = 0
  for (const c of checks) {
    if (c.severity === 'pass') points += 1
    else if (c.severity === 'warn') points += 0.5
  }
  const hasFail = checks.some((c) => c.blocking && c.severity === 'fail')
  const hasWarn = checks.some((c) => c.severity === 'warn')
  const status: DorStatus = hasFail ? 'blocked' : hasWarn ? 'warning' : 'ready'
  const score = Math.round((points / total) * 100)
  const missingFields = checks.filter((c) => c.severity !== 'pass').map((c) => c.id)
  return { score, status, checks, missingFields }
}

function resolveServiceDeployOrder(
  svc: Partial<ManifestServiceImpact>,
  manifest: ReleaseManifestRecord | null,
): number | null {
  if (typeof svc.deployOrder === 'number' && Number.isInteger(svc.deployOrder) && svc.deployOrder >= 1) {
    return svc.deployOrder
  }
  if (manifest && Array.isArray(manifest.dependencyOrder) && svc.repoId) {
    const idx = manifest.dependencyOrder.findIndex((id) => id.toLowerCase() === svc.repoId!.toLowerCase())
    if (idx >= 0) return idx + 1
  }
  return null
}

/**
 * Chấm điểm DoR Production cho 1 service entry trên Manifest (pure helper).
 */
export function evaluateServiceDor(input: {
  service: Partial<ManifestServiceImpact>
  manifest: ReleaseManifestRecord | null
  verificationStatus: string | null
  policy: WorkflowPolicy
}): DorEvaluation {
  const { service, manifest, verificationStatus, policy } = input
  const checks: DorCheckItem[] = []

  const approved = Boolean(manifest?.approvedByUser)
  checks.push({
    id: 'manifestApproved',
    label: 'Manifest Approved',
    severity: approved ? 'pass' : 'fail',
    blocking: true,
    message: approved ? 'Manifest đã được duyệt.' : 'Manifest chưa duyệt (vẫn ở trạng thái draft).',
  })

  const verifiedPass = (verificationStatus ?? '').toUpperCase() === 'PASS'
  checks.push({
    id: 'verificationPass',
    label: 'Verification Report PASS',
    severity: verifiedPass ? 'pass' : 'fail',
    blocking: true,
    message: verifiedPass
      ? 'verification-report.md đạt PASS.'
      : `verification-report.md hiện ở trạng thái "${verificationStatus ?? 'CHƯA CÓ'}".`,
  })

  const commitHash = (service.headCommitSha ?? '').trim()
  const hasCommit = /^[0-9a-f]{7,40}$/i.test(commitHash)
  checks.push({
    id: 'commitHash',
    label: 'Commit Hash',
    severity: hasCommit ? 'pass' : 'fail',
    blocking: true,
    message: hasCommit ? `Commit ${commitHash.slice(0, 7)}.` : 'Thiếu commitHash hợp lệ (>= 7 ký tự hex).',
  })

  const qcTag = (service.qcTag ?? manifest?.qcTag ?? '').trim()
  const qcOk = Boolean(qcTag) && isValidQcTag(qcTag, policy)
  checks.push({
    id: 'qcTag',
    label: 'Tag QC',
    severity: qcOk ? 'pass' : 'fail',
    blocking: true,
    message: qcOk
      ? `QC Tag ${qcTag} hợp lệ.`
      : qcTag
        ? `QC Tag "${qcTag}" không khớp mẫu ${policy.tags.qcPattern}.`
        : 'Thiếu qcTag trên Manifest.',
  })

  const prevProdTag = (service.previousProdTag ?? manifest?.rollbackTag ?? '').trim()
  const prodOk = Boolean(prevProdTag) && isValidProdTag(prevProdTag, policy)
  checks.push({
    id: 'previousProdTag',
    label: 'Previous PROD Tag',
    severity: prodOk ? 'pass' : 'fail',
    blocking: true,
    message: prodOk
      ? `Điểm lùi Rollback: ${prevProdTag}.`
      : prevProdTag
        ? `Previous PROD Tag "${prevProdTag}" không khớp mẫu ${policy.tags.prodPattern}.`
        : 'Thiếu previousProdTag để Rollback khẩn cấp.',
  })

  const deployOrder = resolveServiceDeployOrder(service, manifest)
  const orderOk = typeof deployOrder === 'number' && Number.isInteger(deployOrder) && deployOrder >= 1
  checks.push({
    id: 'deployOrder',
    label: 'Thứ tự Deploy',
    severity: orderOk ? 'pass' : 'fail',
    blocking: true,
    message: orderOk ? `Thứ tự #${deployOrder}.` : 'Thiếu deployOrder (>= 1).',
  })

  const hasMig = Boolean(manifest?.migration?.hasMigration)
  if (hasMig) {
    const hasUp = (manifest?.migration?.scripts ?? []).some((s) => s.trim().length > 0)
    const hasRollback = Boolean(manifest?.migration?.rollbackSteps?.trim())
    const pairOk = hasUp && hasRollback
    checks.push({
      id: 'migrationPair',
      label: 'DB Migration (Up & Rollback)',
      severity: pairOk ? 'pass' : 'fail',
      blocking: true,
      message: pairOk
        ? 'Đã đủ script Migration Up & Rollback.'
        : !hasUp && !hasRollback
          ? 'Bật hasMigration nhưng thiếu cả migrationUp và migrationRollback.'
          : !hasUp
            ? 'Thiếu đường dẫn/script Migration Up.'
            : 'Thiếu bước Rollback DB (migrationRollback).',
    })
  } else {
    checks.push({
      id: 'migrationPair',
      label: 'DB Migration',
      severity: 'pass',
      blocking: true,
      message: 'Không có DB Migration.',
    })
  }

  const hasBuildProfile = Boolean(service.buildProfile?.trim())
  const hasDeployTarget = Boolean(service.deployTarget?.trim())
  checks.push({
    id: 'buildAndTarget',
    label: 'Build Profile & Deploy Target',
    severity: hasBuildProfile && hasDeployTarget ? 'pass' : 'warn',
    blocking: false,
    message:
      hasBuildProfile && hasDeployTarget
        ? `${service.buildProfile} → ${service.deployTarget}`
        : `Nên bổ sung ${!hasBuildProfile ? 'buildProfile' : ''}${!hasBuildProfile && !hasDeployTarget ? ' & ' : ''}${!hasDeployTarget ? 'deployTarget' : ''}.`,
  })

  const hasInternal = Boolean(manifest?.releaseNotesInternal?.trim())
  const hasUser = Boolean(manifest?.releaseNotesUser?.trim())
  checks.push({
    id: 'releaseNotes',
    label: 'Release Notes',
    severity: hasInternal && hasUser ? 'pass' : 'warn',
    blocking: false,
    message:
      hasInternal && hasUser
        ? 'Đã có đủ Release Notes nội bộ & End-user.'
        : 'Nên điền đủ cả Release Notes nội bộ và End-user.',
  })

  return summarizeChecks(checks)
}

/**
 * Chấm điểm DoR tổng cho một User Story trên Release Hub.
 */
export function evaluateStoryDor(input: {
  manifest: ReleaseManifestRecord | null
  verificationStatus: string | null
  policy: WorkflowPolicy
}): DorEvaluation {
  const { manifest, verificationStatus, policy } = input
  const services = manifest?.services ?? []
  if (services.length === 0) {
    const baseEval = evaluateServiceDor({
      service: {},
      manifest,
      verificationStatus,
      policy,
    })
    const checks: DorCheckItem[] = [
      ...baseEval.checks.filter((c) => c.id !== 'commitHash' && c.id !== 'deployOrder'),
      {
        id: 'hasServices',
        label: 'Danh sách Service',
        severity: 'fail',
        blocking: true,
        message: 'Manifest chưa khai báo service/repo nào bị ảnh hưởng.',
      },
    ]
    return summarizeChecks(checks)
  }

  const perService = services.map((service) =>
    evaluateServiceDor({ service, manifest, verificationStatus, policy }),
  )
  const mergedChecks = perService[0]!.checks.map((firstCheck, idx) => {
    const group = perService.map((ev) => ev.checks[idx]!)
    const worstFail = group.find((c) => c.severity === 'fail')
    if (worstFail) return worstFail
    const worstWarn = group.find((c) => c.severity === 'warn')
    return worstWarn ?? firstCheck
  })
  return summarizeChecks(mergedChecks)
}

/**
 * Hợp nhất đa service từ các US chọn vào đợt Release, sắp theo deployOrder tăng dần.
 */
export function aggregateReleaseServices(
  stories: readonly ReleaseCandidateStoryInput[],
  policy: WorkflowPolicy,
  repoPathMap: Record<string, string> = {},
): { services: AggregatedReleaseService[]; dependencyIssues: DependencyIssue[] } {
  const byKey = new Map<
    string,
    {
      serviceKey: string
      serviceName: string
      repoId: string
      repoPath: string | null
      role: string | null
      issueKeys: Set<string>
      branch: string | null
      commitHash: string | null
      qcTag: string | null
      previousProdTag: string | null
      buildProfile: string | null
      deployTarget: string | null
      deployOrder: number | null
      dependsOn: Set<string>
      migrationsByIssue: Map<string, AggregatedMigrationEntry>
      configByIssue: Map<string, AggregatedConfigEntry>
      releaseNotesInternal: Set<string>
      releaseNotesUser: Set<string>
      evaluations: DorEvaluation[]
    }
  >()

  for (const story of stories) {
    const manifest = story.manifest
    if (!manifest) continue
    for (const svc of manifest.services ?? []) {
      const displayName = (svc.repoName || svc.repoId || '').trim()
      if (!displayName) continue
      const serviceKey = displayName.toLowerCase()
      const deployOrder = resolveServiceDeployOrder(svc, manifest)
      const qcTag = (svc.qcTag ?? manifest.qcTag ?? '').trim() || null
      const previousProdTag = (svc.previousProdTag ?? manifest.rollbackTag ?? '').trim() || null
      const dor = evaluateServiceDor({
        service: svc,
        manifest,
        verificationStatus: story.verificationStatus,
        policy,
      })

      let bucket = byKey.get(serviceKey)
      if (!bucket) {
        bucket = {
          serviceKey,
          serviceName: displayName,
          repoId: svc.repoId,
          repoPath: repoPathMap[svc.repoId] ?? null,
          role: svc.role ?? null,
          issueKeys: new Set(),
          branch: null,
          commitHash: null,
          qcTag: null,
          previousProdTag: null,
          buildProfile: null,
          deployTarget: null,
          deployOrder: null,
          dependsOn: new Set(),
          migrationsByIssue: new Map(),
          configByIssue: new Map(),
          releaseNotesInternal: new Set(),
          releaseNotesUser: new Set(),
          evaluations: [],
        }
        byKey.set(serviceKey, bucket)
      }

      bucket.issueKeys.add(story.issueKey)
      if (svc.branch?.trim()) bucket.branch = svc.branch.trim()
      if (svc.headCommitSha?.trim()) bucket.commitHash = svc.headCommitSha.trim()
      if (qcTag) bucket.qcTag = qcTag
      if (previousProdTag) bucket.previousProdTag = previousProdTag
      if (svc.buildProfile?.trim()) bucket.buildProfile = svc.buildProfile.trim()
      if (svc.deployTarget?.trim()) bucket.deployTarget = svc.deployTarget.trim()
      if (!bucket.repoPath && repoPathMap[svc.repoId]) bucket.repoPath = repoPathMap[svc.repoId]!
      if (deployOrder !== null) {
        bucket.deployOrder = bucket.deployOrder === null ? deployOrder : Math.min(bucket.deployOrder, deployOrder)
      }
      for (const dep of svc.dependsOn ?? []) {
        const cleanDep = dep.trim()
        if (cleanDep && cleanDep.toLowerCase() !== serviceKey && cleanDep.toLowerCase() !== svc.repoId.toLowerCase()) {
          bucket.dependsOn.add(cleanDep)
        }
      }
      if (manifest.migration?.hasMigration) {
        bucket.migrationsByIssue.set(story.issueKey, {
          issueKey: story.issueKey,
          scripts: [...manifest.migration.scripts],
          rollbackSteps: manifest.migration.rollbackSteps,
        })
      }
      if (manifest.configChange?.hasConfigChange) {
        bucket.configByIssue.set(story.issueKey, {
          issueKey: story.issueKey,
          keys: [...manifest.configChange.keys],
          note: manifest.configChange.note,
        })
      }
      if (manifest.releaseNotesInternal?.trim()) {
        bucket.releaseNotesInternal.add(`${story.issueKey}: ${manifest.releaseNotesInternal.trim()}`)
      }
      if (manifest.releaseNotesUser?.trim()) {
        bucket.releaseNotesUser.add(manifest.releaseNotesUser.trim())
      }
      bucket.evaluations.push(dor)
    }
  }

  const services: AggregatedReleaseService[] = Array.from(byKey.values())
    .map((b) => {
      const mergedChecks = b.evaluations[0]!.checks.map((firstCheck, idx) => {
        const group = b.evaluations.map((ev) => ev.checks[idx]!)
        return group.find((c) => c.severity === 'fail') ?? group.find((c) => c.severity === 'warn') ?? firstCheck
      })
      return {
        serviceKey: b.serviceKey,
        serviceName: b.serviceName,
        repoId: b.repoId,
        repoPath: b.repoPath,
        role: b.role,
        issueKeys: Array.from(b.issueKeys).sort(),
        branch: b.branch,
        commitHash: b.commitHash,
        qcTag: b.qcTag,
        previousProdTag: b.previousProdTag,
        buildProfile: b.buildProfile,
        deployTarget: b.deployTarget,
        deployOrder: b.deployOrder,
        dependsOn: Array.from(b.dependsOn),
        migrations: Array.from(b.migrationsByIssue.values()),
        envOrConfigChanges: Array.from(b.configByIssue.values()),
        releaseNotesInternal: Array.from(b.releaseNotesInternal),
        releaseNotesUser: Array.from(b.releaseNotesUser),
        dor: summarizeChecks(mergedChecks),
      }
    })
    .sort((a, b) => {
      const oa = a.deployOrder ?? Number.MAX_SAFE_INTEGER
      const ob = b.deployOrder ?? Number.MAX_SAFE_INTEGER
      if (oa !== ob) return oa - ob
      return a.serviceName.localeCompare(b.serviceName)
    })

  return {
    services,
    dependencyIssues: detectDependencyIssues(services),
  }
}

/**
 * Phát hiện vòng phụ thuộc (cycle) và xung đột thứ tự deployOrder giữa các service trong đợt Release.
 */
export function detectDependencyIssues(services: readonly AggregatedReleaseService[]): DependencyIssue[] {
  const issues: DependencyIssue[] = []
  const byIdentifier = new Map<string, AggregatedReleaseService>()
  for (const svc of services) {
    byIdentifier.set(svc.serviceKey, svc)
    if (svc.repoId.trim()) {
      byIdentifier.set(svc.repoId.trim().toLowerCase(), svc)
    }
  }

  // 1. Order conflicts & external dependency warnings
  for (const svc of services) {
    for (const depRaw of svc.dependsOn) {
      const dep = byIdentifier.get(depRaw.trim().toLowerCase())
      if (!dep) {
        issues.push({
          type: 'external_dependency',
          severity: 'warn',
          services: [svc.serviceName, depRaw],
          message: `Service "${svc.serviceName}" phụ thuộc "${depRaw}" không nằm trong đợt Release hiện tại.`,
        })
        continue
      }
      if (dep.serviceKey === svc.serviceKey) continue
      if (
        svc.deployOrder !== null &&
        dep.deployOrder !== null &&
        svc.deployOrder <= dep.deployOrder
      ) {
        issues.push({
          type: 'order_conflict',
          severity: 'fail',
          services: [svc.serviceName, dep.serviceName],
          message: `"${svc.serviceName}" (#${svc.deployOrder}) phụ thuộc "${dep.serviceName}" (#${dep.deployOrder}) nhưng lại đặt deployOrder nhỏ hơn hoặc bằng.`,
        })
      }
    }
  }

  // 2. Cycle detection via DFS
  const color = new Map<string, 0 | 1 | 2>()
  const reportedCycles = new Set<string>()

  function dfs(key: string, stack: string[]) {
    color.set(key, 1)
    const node = byIdentifier.get(key)
    for (const depRaw of node?.dependsOn ?? []) {
      const dep = byIdentifier.get(depRaw.trim().toLowerCase())
      if (!dep || dep.serviceKey === key) continue
      const c = color.get(dep.serviceKey) ?? 0
      if (c === 1) {
        const idx = stack.indexOf(dep.serviceKey)
        const cycleKeys = idx >= 0 ? [...stack.slice(idx), dep.serviceKey] : [key, dep.serviceKey]
        const signature = [...new Set(cycleKeys)].sort().join('|')
        if (!reportedCycles.has(signature)) {
          reportedCycles.add(signature)
          const names = cycleKeys.map((k) => byIdentifier.get(k)?.serviceName ?? k)
          issues.push({
            type: 'cycle',
            severity: 'fail',
            services: names,
            message: `Phát hiện vòng phụ thuộc (cycle): ${names.join(' → ')}.`,
          })
        }
      } else if (c === 0) {
        dfs(dep.serviceKey, [...stack, dep.serviceKey])
      }
    }
    color.set(key, 2)
  }

  for (const svc of services) {
    if ((color.get(svc.serviceKey) ?? 0) === 0) {
      dfs(svc.serviceKey, [svc.serviceKey])
    }
  }

  return issues
}

export function buildBuildSubtaskSummary(serviceName: string): string {
  return `[Build] ${serviceName.trim()}`
}

export function buildServiceSubtaskSpec(
  service: AggregatedReleaseService,
  context?: {
    releaseTitle?: string
    releaseWindow?: string
    runtimeSecrets?: readonly string[]
  },
): { summary: string; description: string; redactedCount: number } {
  const rawSummary = buildBuildSubtaskSummary(service.serviceName)
  const lines: string[] = []
  lines.push(`## Build & Deploy Verification — ${service.serviceName}`)
  if (context?.releaseTitle?.trim()) {
    lines.push(`- **Đợt Release:** ${context.releaseTitle.trim()}`)
  }
  if (context?.releaseWindow?.trim()) {
    lines.push(`- **Khung giờ triển khai:** ${context.releaseWindow.trim()}`)
  }
  lines.push(`- **User Stories đi kèm:** ${service.issueKeys.join(', ') || '—'}`)
  lines.push(`- **Thứ tự Deploy:** ${service.deployOrder !== null ? `#${service.deployOrder}` : 'Chưa đặt'}`)
  if (service.dependsOn.length > 0) {
    lines.push(`- **Phụ thuộc (Deploy sau):** ${service.dependsOn.join(', ')}`)
  }
  lines.push(`- **Nhánh & Commit:** \`${service.branch ?? '—'}\` @ \`${service.commitHash ?? '—'}\``)
  lines.push(`- **QC Tag:** \`${service.qcTag ?? '—'}\``)
  lines.push(`- **Previous PROD Tag (Rollback):** \`${service.previousProdTag ?? '—'}\``)
  lines.push(`- **Build Profile:** ${service.buildProfile ?? '—'}`)
  lines.push(`- **Deploy Target:** ${service.deployTarget ?? '—'}`)
  lines.push('')

  lines.push('### DB Migration (Up & Rollback)')
  if (service.migrations.length === 0) {
    lines.push('- Không có DB Migration.')
  } else {
    for (const mig of service.migrations) {
      lines.push(`- **${mig.issueKey} Up:** ${mig.scripts.join(', ') || '—'}`)
      lines.push(`- **${mig.issueKey} Rollback:** ${mig.rollbackSteps || '—'}`)
    }
  }
  lines.push('')

  lines.push('### Env / Config / Feature Flags')
  if (service.envOrConfigChanges.length === 0) {
    lines.push('- Không có thay đổi cấu hình.')
  } else {
    for (const cfg of service.envOrConfigChanges) {
      lines.push(`- **${cfg.issueKey}:** ${cfg.keys.join(', ') || 'Config update'}${cfg.note ? ` (${cfg.note})` : ''}`)
    }
  }

  const rawDescription = lines.join('\n')
  const findings = [
    ...detectSecrets(rawSummary, { runtimeSecrets: context?.runtimeSecrets }),
    ...detectSecrets(rawDescription, { runtimeSecrets: context?.runtimeSecrets }),
  ]

  return {
    summary: redactText(rawSummary, { runtimeSecrets: context?.runtimeSecrets, includeEmailsAndPaths: false }).trim(),
    description: redactText(rawDescription, { runtimeSecrets: context?.runtimeSecrets, includeEmailsAndPaths: false }).trim(),
    redactedCount: findings.length,
  }
}

export function buildProdDeployPackMarkdown(input: {
  releaseTitle?: string
  sprintName?: string | null
  releaseWindowLabel: string
  stories: readonly ReleaseCandidateStoryInput[]
  services: readonly AggregatedReleaseService[]
  dependencyIssues: readonly DependencyIssue[]
  runtimeSecrets?: readonly string[]
}): { title: string; markdown: string; redactedCount: number } {
  const title = input.releaseTitle?.trim() || `[PROD Deploy] Release Pack (${input.stories.length} US · ${input.services.length} Services)`
  const lines: string[] = []
  lines.push(`# ${title}`)
  lines.push('')
  lines.push('## 1. Thông tin đợt Release')
  if (input.sprintName) lines.push(`- **Sprint:** ${input.sprintName}`)
  lines.push(`- **Khung giờ Release (Policy):** ${input.releaseWindowLabel}`)
  lines.push(`- **Phạm vi:** ${input.stories.length} User Stories · ${input.services.length} Services`)
  const blockedCount = input.services.filter((s) => s.dor.status === 'blocked').length
  const warnCount = input.services.filter((s) => s.dor.status === 'warning').length
  lines.push(
    `- **DoR Production:** ${blockedCount === 0 ? (warnCount === 0 ? 'READY (100%)' : `READY WITH WARNINGS (${warnCount})`) : `BLOCKED (${blockedCount} service thiếu điều kiện bắt buộc)`}`,
  )
  if (input.dependencyIssues.length > 0) {
    lines.push('- **Cảnh báo Dependency:**')
    for (const issue of input.dependencyIssues) {
      lines.push(`  - [${issue.severity.toUpperCase()}] ${issue.message}`)
    }
  }
  lines.push('')

  lines.push('## 2. Thứ tự Deploy từng Service')
  lines.push('| # | Service | Commit | QC Tag | Prev PROD Tag | Target / Profile | Dependency | DoR |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const svc of input.services) {
    const order = svc.deployOrder !== null ? String(svc.deployOrder) : '—'
    const commit = svc.commitHash ? svc.commitHash.slice(0, 7) : '—'
    const target = [svc.deployTarget, svc.buildProfile].filter(Boolean).join(' · ') || '—'
    const deps = svc.dependsOn.length > 0 ? svc.dependsOn.join(', ') : '—'
    lines.push(
      `| ${order} | ${svc.serviceName} (${svc.issueKeys.join(', ')}) | \`${commit}\` | \`${svc.qcTag ?? '—'}\` | \`${svc.previousProdTag ?? '—'}\` | ${target} | ${deps} | ${svc.dor.status.toUpperCase()} (${svc.dor.score}%) |`,
    )
  }
  lines.push('')

  lines.push('## 3. DB Migration (Up & Rollback)')
  const migRows = input.services.flatMap((svc) =>
    svc.migrations.map((m) => ({ serviceName: svc.serviceName, deployOrder: svc.deployOrder, ...m })),
  )
  if (migRows.length === 0) {
    lines.push('- Không có DB Migration trong đợt này.')
  } else {
    for (const row of migRows) {
      lines.push(
        `- **[${row.serviceName} · #${row.deployOrder ?? '?'} · ${row.issueKey}] (Chạy trước service phụ thuộc):**`,
      )
      lines.push(`  - Up: ${row.scripts.join(', ') || '—'}`)
      lines.push(`  - Rollback: ${row.rollbackSteps || 'CHƯA CÓ ROLLBACK SCRIPT'}`)
    }
  }
  lines.push('')

  lines.push('## 4. Env / Config / Feature Flags')
  const cfgRows = input.services.flatMap((svc) =>
    svc.envOrConfigChanges.map((c) => ({ serviceName: svc.serviceName, ...c })),
  )
  if (cfgRows.length === 0) {
    lines.push('- Không có thay đổi biến môi trường / config.')
  } else {
    for (const row of cfgRows) {
      lines.push(`- **${row.serviceName} (${row.issueKey}):** \`${row.keys.join(', ') || 'Config'}\`${row.note ? ` — ${row.note}` : ''}`)
    }
  }
  lines.push('')

  lines.push('## 5. Release Notes & Rủi ro')
  const anyDowntime = input.stories.some((s) => s.manifest?.hasDowntime)
  const highestRisk = input.stories.some((s) => s.manifest?.riskLevel === 'high')
    ? 'HIGH'
    : input.stories.some((s) => s.manifest?.riskLevel === 'medium')
      ? 'MEDIUM'
      : 'LOW'
  lines.push(`- **Mức rủi ro:** ${highestRisk} · **Downtime:** ${anyDowntime ? 'CÓ DOWNTIME (cần thông báo)' : 'Không downtime'}`)
  for (const s of input.stories) {
    const internal = s.manifest?.releaseNotesInternal?.trim()
    const endUser = s.manifest?.releaseNotesUser?.trim()
    if (internal || endUser) {
      lines.push(`- **${s.issueKey} (${s.summary}):**${internal ? ` Nội bộ: ${internal}.` : ''}${endUser ? ` End-user: ${endUser}` : ''}`)
    }
  }
  lines.push('')

  lines.push('## 6. Checklist Rollback nhanh (Thứ tự ngược deployOrder)')
  const reverseServices = [...input.services].reverse()
  for (const svc of reverseServices) {
    lines.push(`- [ ] **${svc.serviceName}** → Redeploy PROD tag \`${svc.previousProdTag ?? 'CHƯA KHAI BÁO'}\``)
    for (const m of svc.migrations) {
      lines.push(`  - [ ] Chạy Rollback DB (${m.issueKey}): ${m.rollbackSteps || 'CHƯA CÓ SCRIPT'}`)
    }
  }

  const rawMarkdown = lines.join('\n')
  const findings = [
    ...detectSecrets(title, { runtimeSecrets: input.runtimeSecrets }),
    ...detectSecrets(rawMarkdown, { runtimeSecrets: input.runtimeSecrets }),
  ]

  return {
    title: redactText(title, { runtimeSecrets: input.runtimeSecrets, includeEmailsAndPaths: false }).trim(),
    markdown: redactText(rawMarkdown, { runtimeSecrets: input.runtimeSecrets, includeEmailsAndPaths: false }).trim(),
    redactedCount: findings.length,
  }
}
