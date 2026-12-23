import type { ManifestServiceImpact, ReleaseManifestRecord } from '../services/release-manifest.service'
import { detectSecrets, redactText } from './secret-guard'
import type { WorkflowPolicy } from './workflow-policy'

export type HotfixSeverity = 'critical' | 'high'

export type HotfixMandatoryMeta = {
  reason: string
  impact: string
  linkedBug: string
  expeditedReason: string
  followupIssueKey?: string | null
}

export type HotfixMandatoryValidation = {
  valid: boolean
  missingFields: Array<'reason' | 'impact' | 'linkedBug' | 'expeditedReason'>
}

export type HotfixSlaStatus = {
  severity: HotfixSeverity
  targetMinutes: number
  elapsedMinutes: number
  remainingMinutes: number
  status: 'on_track' | 'warning' | 'breached'
  startedAt: string
  deadlineIso: string
}

export type LiveHotfixTicket = {
  issueKey: string
  summary: string
  status: string
  severity: HotfixSeverity
  createdAt: string
  url?: string | null
}

export type EffectiveStgFreezeState = {
  active: boolean
  source: 'manual' | 'jira_live_sync' | 'both' | 'none'
  overriddenOff: boolean
  manualOverride: boolean
  manualUnfreezeOverride: boolean
  autoSyncFromJiraHotfix: boolean
  reason: string | null
  activeHotfixKeys: string[]
  activeHotfixes: LiveHotfixTicket[]
}

export type BackportBranchStatusItem = {
  key: 'production' | 'staging' | 'develop'
  ref: string
  merged: boolean
  detectionMethod: 'ancestor' | 'cherry_pick_key' | 'none'
  matchedCommitSha?: string | null
  openMr?: {
    iid: number
    webUrl: string
    state: string
  } | null
}

export type RollbackServiceRow = {
  rollbackOrder: number
  deployOrder: number | null
  serviceName: string
  repoId: string
  deployTarget: string | null
  currentTag: string | null
  previousProdTag: string | null
  hasMigration: boolean
  migrationRollback: string | null
}

export type RollbackRunbookResult = {
  issueKey: string
  servicesOrderedForRollback: RollbackServiceRow[]
  missingPreviousProdTags: string[]
  missingMigrationRollbacks: string[]
  markdown: string
  redactedCount: number
}

/**
 * Khóa cứng 4 trường bắt buộc cho luồng Hotfix khẩn cấp (DO-075).
 */
export function validateHotfixMandatoryFields(
  meta: Partial<HotfixMandatoryMeta> | null | undefined,
): HotfixMandatoryValidation {
  const missingFields: Array<'reason' | 'impact' | 'linkedBug' | 'expeditedReason'> = []
  if (!meta?.reason?.trim()) missingFields.push('reason')
  if (!meta?.impact?.trim()) missingFields.push('impact')
  if (!meta?.linkedBug?.trim()) missingFields.push('linkedBug')
  if (!meta?.expeditedReason?.trim()) missingFields.push('expeditedReason')
  return {
    valid: missingFields.length === 0,
    missingFields,
  }
}

/**
 * Tính đồng hồ đếm ngược SLA Hotfix (Critical: 120m, High: 240m mặc định theo policy).
 */
export function computeHotfixSlaStatus(input: {
  severity: HotfixSeverity
  startedAt: string
  policy?: Pick<WorkflowPolicy, 'hotfixSlaMinutes'>
  now?: Date
}): HotfixSlaStatus {
  const nowMs = (input.now ?? new Date()).getTime()
  const parsedStart = Date.parse(input.startedAt)
  const startMs = Number.isFinite(parsedStart) ? parsedStart : nowMs
  const targetMinutes =
    input.severity === 'critical'
      ? input.policy?.hotfixSlaMinutes?.critical ?? 120
      : input.policy?.hotfixSlaMinutes?.high ?? 240
  const elapsedMinutes = Math.max(0, Math.floor((nowMs - startMs) / 60_000))
  const remainingMinutes = targetMinutes - elapsedMinutes
  const deadlineIso = new Date(startMs + targetMinutes * 60_000).toISOString()

  let status: HotfixSlaStatus['status'] = 'on_track'
  if (remainingMinutes <= 0) {
    status = 'breached'
  } else if (remainingMinutes <= Math.ceil(targetMinutes * 0.25)) {
    status = 'warning'
  }

  return {
    severity: input.severity,
    targetMinutes,
    elapsedMinutes,
    remainingMinutes,
    status,
    startedAt: new Date(startMs).toISOString(),
    deadlineIso,
  }
}

/**
 * Nguồn chân lý duy nhất cho trạng thái STG Freeze (DO-075):
 * active = manualOverride || (autoSyncFromJiraHotfix && liveHotfixes.length > 0 && !manualUnfreezeOverride)
 */
export function resolveEffectiveStgFreeze(
  policy: Pick<WorkflowPolicy, 'stgFreeze'>,
  liveHotfixes: readonly LiveHotfixTicket[] = [],
): EffectiveStgFreezeState {
  const manualOverride = Boolean(policy.stgFreeze?.manualOverride)
  const manualUnfreezeOverride = Boolean(policy.stgFreeze?.manualUnfreezeOverride)
  const autoSyncFromJiraHotfix = policy.stgFreeze?.autoSyncFromJiraHotfix !== false
  const activeHotfixKeys = liveHotfixes.map((h) => h.issueKey)
  const liveTriggered = autoSyncFromJiraHotfix && liveHotfixes.length > 0 && !manualUnfreezeOverride
  const overriddenOff = !manualOverride && autoSyncFromJiraHotfix && liveHotfixes.length > 0 && manualUnfreezeOverride
  const active = manualOverride || liveTriggered

  let source: EffectiveStgFreezeState['source'] = 'none'
  if (manualOverride && liveTriggered) source = 'both'
  else if (manualOverride) source = 'manual'
  else if (liveTriggered) source = 'jira_live_sync'

  const policyReason = policy.stgFreeze?.reason?.trim() || null
  let reason: string | null = null
  if (active) {
    if (source === 'both') {
      reason = policyReason
        ? `${policyReason} (Hotfix đang mở: ${activeHotfixKeys.join(', ')})`
        : `STG Freeze thủ công + Hotfix đang mở (${activeHotfixKeys.join(', ')}).`
    } else if (source === 'manual') {
      reason = policyReason || 'STG Freeze đang được bật thủ công.'
    } else {
      reason = `Tự động đóng băng Staging do Hotfix đang mở: ${activeHotfixKeys.join(', ')}.`
    }
  } else if (overriddenOff) {
    reason = policyReason || `Tech Lead đã tạm mở khóa STG Freeze dù đang có Hotfix (${activeHotfixKeys.join(', ')}).`
  }

  return {
    active,
    source,
    overriddenOff,
    manualOverride,
    manualUnfreezeOverride,
    autoSyncFromJiraHotfix,
    reason,
    activeHotfixKeys,
    activeHotfixes: [...liveHotfixes],
  }
}

function resolveDeployOrder(svc: ManifestServiceImpact, manifest: ReleaseManifestRecord): number | null {
  if (typeof svc.deployOrder === 'number' && Number.isInteger(svc.deployOrder) && svc.deployOrder >= 1) {
    return svc.deployOrder
  }
  const idx = (manifest.dependencyOrder ?? []).findIndex((id) => id.toLowerCase() === svc.repoId.toLowerCase())
  return idx >= 0 ? idx + 1 : null
}

/**
 * Dựng Thẻ Rollback khẩn cấp rút 100% từ release-manifests.json (thứ tự hạ ngược deployOrder).
 */
export function buildRollbackRunbookMarkdown(input: {
  issueKey: string
  manifest: ReleaseManifestRecord
  reason?: string
  runtimeSecrets?: readonly string[]
}): RollbackRunbookResult {
  const { manifest, runtimeSecrets } = input
  const issueKey = input.issueKey.trim().toUpperCase()
  const rawServices = (manifest.services ?? []).map((svc) => ({
    deployOrder: resolveDeployOrder(svc, manifest),
    serviceName: (svc.repoName || svc.repoId).trim(),
    repoId: svc.repoId,
    deployTarget: svc.deployTarget?.trim() || null,
    currentTag: (svc.qcTag ?? manifest.qcTag ?? '').trim() || null,
    previousProdTag: (svc.previousProdTag ?? manifest.rollbackTag ?? '').trim() || null,
    hasMigration: Boolean(manifest.migration?.hasMigration),
    migrationRollback: manifest.migration?.hasMigration ? manifest.migration.rollbackSteps.trim() || null : null,
  }))

  // Sắp theo deployOrder GIẢM DẦN (ngược chiều deploy để hạ service phụ thuộc trước)
  const ordered = [...rawServices]
    .sort((a, b) => {
      const oa = a.deployOrder ?? -1
      const ob = b.deployOrder ?? -1
      if (oa !== ob) return ob - oa
      return b.serviceName.localeCompare(a.serviceName)
    })
    .map((row, idx): RollbackServiceRow => ({
      rollbackOrder: idx + 1,
      ...row,
    }))

  const missingPreviousProdTags = ordered.filter((r) => !r.previousProdTag).map((r) => r.serviceName)
  const missingMigrationRollbacks = ordered
    .filter((r) => r.hasMigration && !r.migrationRollback)
    .map((r) => r.serviceName)

  const lines: string[] = []
  lines.push(`# [EMERGENCY ROLLBACK] ${issueKey}`)
  if (input.reason?.trim()) {
    lines.push(`- **Lý do Rollback:** ${input.reason.trim()}`)
  }
  lines.push(`- **Số Service cần hạ:** ${ordered.length} (theo thứ tự ngược \`deployOrder\`)`)
  lines.push('')

  lines.push('## 1. Bảng Hạ Phiên Bản (Ngược Thứ Tự Deploy)')
  lines.push('| Bước hạ | Deploy # | Service | Target | Tag hiện tại | Previous PROD Tag (Hạ về) |')
  lines.push('| --- | --- | --- | --- | --- | --- |')
  for (const row of ordered) {
    lines.push(
      `| #${row.rollbackOrder} | ${row.deployOrder ?? '—'} | ${row.serviceName} | ${row.deployTarget ?? '—'} | \`${row.currentTag ?? '—'}\` | \`${row.previousProdTag ?? 'THIẾU TAG'}\` |`,
    )
  }
  lines.push('')

  lines.push('## 2. DB Migration Rollback')
  if (!manifest.migration?.hasMigration) {
    lines.push('- Không có DB Migration cần hoàn tác.')
  } else {
    lines.push(`- **Scripts đã chạy (Up):** ${manifest.migration.scripts.join(', ') || '—'}`)
    lines.push(
      `- **Lệnh / File Rollback DB:** ${manifest.migration.rollbackSteps.trim() || 'CẢNH BÁO: CHƯA KHAI BÁO ROLLBACK SCRIPT'}`,
    )
  }
  lines.push('')

  lines.push('## 3. Hoàn tác Env / Config / Feature Flag')
  if (!manifest.configChange?.hasConfigChange) {
    lines.push('- Không có thay đổi cấu hình cần hoàn tác.')
  } else {
    lines.push(`- **Keys:** \`${manifest.configChange.keys.join(', ') || 'Config'}\``)
    if (manifest.configChange.note.trim()) {
      lines.push(`- **Ghi chú:** ${manifest.configChange.note.trim()}`)
    }
  }
  lines.push('')

  lines.push('## 4. Checklist Xác Minh Sau Hạ Bản')
  lines.push('- [ ] Xác nhận toàn bộ service đã chuyển về đúng `previousProdTag` và healthcheck trả `200 OK`.')
  if (manifest.migration?.hasMigration) {
    lines.push('- [ ] Xác nhận schema DB sau khi chạy script rollback ổn định, không còn lock / error log.')
  }
  lines.push('- [ ] Kiểm tra log lỗi (5xx) và thông báo lại cho QA / PM / On-call.')

  const rawMd = lines.join('\n')
  const findings = detectSecrets(rawMd, { runtimeSecrets })
  const safeMd = redactText(rawMd, { runtimeSecrets, includeEmailsAndPaths: false }).trim()

  return {
    issueKey,
    servicesOrderedForRollback: ordered,
    missingPreviousProdTags,
    missingMigrationRollbacks,
    markdown: safeMd,
    redactedCount: findings.length,
  }
}

/**
 * Sinh khung Post-Mortem 5 mục chuẩn lưu vào Sổ tay Playbook (100% qua secret-guard.ts).
 */
export function buildPostMortemMarkdown(input: {
  hotfixIssueKey: string
  summary: string
  hotfixMeta?: Partial<HotfixMandatoryMeta> | null
  sla?: HotfixSlaStatus | null
  backport?: { commitHash?: string | null; branches: readonly BackportBranchStatusItem[] } | null
  rollbackServices?: readonly RollbackServiceRow[]
  followupIssueKey?: string | null
  runtimeSecrets?: readonly string[]
}): { title: string; markdown: string; redactedCount: number } {
  const key = input.hotfixIssueKey.trim().toUpperCase()
  const rawTitle = `Post-Mortem: ${key} — ${input.summary.trim() || 'Production Hotfix'}`
  const lines: string[] = []
  lines.push(`# ${rawTitle}`)
  lines.push('')

  lines.push('## 1. Tóm tắt sự cố & SLA')
  lines.push(`- **Ticket Hotfix:** ${key}`)
  if (input.hotfixMeta?.linkedBug) {
    lines.push(`- **Incident / Bug liên quan:** ${input.hotfixMeta.linkedBug.trim()}`)
  }
  if (input.sla) {
    lines.push(
      `- **SLA (${input.sla.severity.toUpperCase()}):** Mục tiêu ${input.sla.targetMinutes}m · Đã trôi qua ${input.sla.elapsedMinutes}m · Trạng thái **${input.sla.status.toUpperCase()}**`,
    )
  }
  if (input.hotfixMeta?.expeditedReason) {
    lines.push(`- **Lý do đẩy gấp:** ${input.hotfixMeta.expeditedReason.trim()}`)
  }
  lines.push('')

  lines.push('## 2. Nguyên nhân gốc (Root Cause) & Phạm vi ảnh hưởng')
  lines.push(`- **Nguyên nhân:** ${input.hotfixMeta?.reason?.trim() || 'Cần bổ sung phân tích nguyên nhân gốc.'}`)
  lines.push(`- **Phạm vi ảnh hưởng PROD:** ${input.hotfixMeta?.impact?.trim() || 'Chưa ghi nhận chi tiết.'}`)
  lines.push('')

  lines.push('## 3. Biện pháp xử lý tức thời & 3-Way Backport')
  if (input.backport?.commitHash) {
    lines.push(`- **Hotfix Commit:** \`${input.backport.commitHash}\``)
  }
  if (input.backport && input.backport.branches.length > 0) {
    for (const br of input.backport.branches) {
      lines.push(`- **${br.key} (\`${br.ref}\`):** ${br.merged ? `ĐÃ MERGE (${br.detectionMethod})` : 'CHƯA BACKPORT'}`)
    }
  } else {
    lines.push('- Cần xác nhận merge đủ 3 nhánh: `production` → `staging` → `develop`.')
  }
  lines.push('')

  lines.push('## 4. Đường lùi Rollback đã chuẩn bị')
  if (input.rollbackServices && input.rollbackServices.length > 0) {
    for (const svc of input.rollbackServices) {
      lines.push(
        `- **#${svc.rollbackOrder} ${svc.serviceName}:** hạ về \`${svc.previousProdTag ?? 'CHƯA CÓ TAG'}\`${svc.hasMigration ? ` · DB Rollback: ${svc.migrationRollback ?? 'CHƯA CÓ'}` : ''}`,
      )
    }
  } else {
    lines.push('- Tham chiếu thẻ Rollback trong Release & Hotfix Hub.')
  }
  lines.push('')

  lines.push('## 5. Hành động phòng ngừa (Follow-up)')
  if (input.followupIssueKey?.trim()) {
    lines.push(`- **Follow-up Root Cause Ticket:** ${input.followupIssueKey.trim().toUpperCase()}`)
  } else {
    lines.push('- [ ] Tạo Follow-up Root Cause Ticket & bổ sung regression test / alerting.')
  }

  const rawMd = lines.join('\n')
  const findings = [
    ...detectSecrets(rawTitle, { runtimeSecrets: input.runtimeSecrets }),
    ...detectSecrets(rawMd, { runtimeSecrets: input.runtimeSecrets }),
  ]

  return {
    title: redactText(rawTitle, { runtimeSecrets: input.runtimeSecrets, includeEmailsAndPaths: false }).trim(),
    markdown: redactText(rawMd, { runtimeSecrets: input.runtimeSecrets, includeEmailsAndPaths: false }).trim(),
    redactedCount: findings.length,
  }
}
