import { detectSecrets, redactText } from './secret-guard'
import { isValidQcTag, type WorkflowPolicy } from './workflow-policy'

export type EnterpriseMrManifestLike = {
  dependencyOrder?: string[]
  migration?: {
    hasMigration: boolean
    scripts: string[]
    rollbackSteps: string
  }
  configChange?: {
    hasConfigChange: boolean
    keys: string[]
    note: string
  }
  releaseNotesInternal?: string
  releaseNotesUser?: string
  rollbackPlan?: string
  rollbackTag?: string | null
} | null

export type EnterpriseMrPayloadInput = {
  issueKey: string
  parentKey?: string | null
  summary: string
  jiraUrl?: string | null
  sourceBranch: string
  targetBranch: string
  isStagingTarget?: boolean
  isDraft?: boolean
  mrTitleFormat?: 'bracket' | 'dash'
  dependsOnIssueKey?: string | null
  repoName?: string | null
  manifest?: EnterpriseMrManifestLike
  verification?: {
    exists: boolean
    status?: string | null
    checkedCount?: number
    totalChecks?: number
    previewMarkdown?: string | null
  } | null
  impactNote?: string
  runtimeSecrets?: readonly string[]
}

export type EnterpriseMrPayloadResult = {
  title: string
  description: string
  redactedCount: number
}

function extractVerificationBullets(markdown: string | null | undefined): string[] {
  if (!markdown) return []
  const items: string[] = []
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line === '---') continue
    if (/^-\s*\[[xX]\]\s+/.test(line)) {
      items.push(line.replace(/^-\s*\[[xX]\]\s+/, '').trim())
    } else if (/^\|[^|]+\|\s*PASS\b/i.test(line)) {
      const cells = line.split('|').map((c) => c.trim()).filter(Boolean)
      if (cells.length >= 2) items.push(`${cells[0]}: ${cells.slice(1).join(' / ')}`)
    }
    if (items.length >= 6) break
  }
  return items
}

/**
 * Pure generator cho MR chuẩn Mục 5.6 (DO-073): dựng từ release-manifests.json + verification-report.md
 * và lọc bắt buộc qua secret-guard.ts.
 */
export function buildEnterpriseMrPayload(input: EnterpriseMrPayloadInput): EnterpriseMrPayloadResult {
  const key = input.issueKey.trim().toUpperCase()
  const parentKey = input.parentKey?.trim().toUpperCase() || null
  const cleanSummary = input.summary.trim() || 'Implement task changes'
  const coreTitle =
    input.mrTitleFormat === 'dash'
      ? `[${key}] - ${cleanSummary}`
      : input.isStagingTarget
        ? `[${key}][STG] ${cleanSummary}`
        : `[${key}] ${cleanSummary}`
  const rawTitle = input.isDraft && !/^Draft:/i.test(coreTitle) ? `Draft: ${coreTitle}` : coreTitle

  const lines: string[] = []
  if (input.dependsOnIssueKey?.trim()) {
    lines.push(`Phụ thuộc: ${input.dependsOnIssueKey.trim().toUpperCase()}`)
    lines.push('')
  }
  lines.push('## 1. Link Jira & Nhánh')
  lines.push(`- **Jira Issue:** ${key}${input.jiraUrl ? ` (${input.jiraUrl})` : ''}`)
  if (parentKey && parentKey !== key) {
    lines.push(`- **Parent / US:** ${parentKey}`)
  }
  if (input.repoName) {
    lines.push(`- **Service / Repo:** ${input.repoName}`)
  }
  lines.push(`- **Nhánh:** \`${input.sourceBranch}\` → \`${input.targetBranch}\``)
  lines.push('')

  lines.push('## 2. Tóm tắt thay đổi')
  const internalNotes = input.manifest?.releaseNotesInternal?.trim()
  const userNotes = input.manifest?.releaseNotesUser?.trim()
  if (internalNotes) {
    lines.push(`- ${internalNotes}`)
  } else {
    lines.push(`- ${cleanSummary}`)
  }
  if (userNotes) {
    lines.push(`- Ghi chú nghiệp vụ: ${userNotes}`)
  }
  lines.push('')

  lines.push('## 3. Bằng chứng tự kiểm (`verification-report.md`)')
  const ver = input.verification
  if (!ver || !ver.exists) {
    lines.push('- Chưa có `verification-report.md` trong Task Pack (cần bổ sung hoặc đính kèm log test).')
  } else {
    const counts =
      typeof ver.totalChecks === 'number' && ver.totalChecks > 0
        ? ` (${ver.checkedCount ?? 0}/${ver.totalChecks} mục đạt)`
        : ''
    lines.push(`- Trạng thái: **${ver.status ?? 'UNKNOWN'}**${counts}`)
    for (const item of extractVerificationBullets(ver.previewMarkdown)) {
      lines.push(`- ${item}`)
    }
  }
  lines.push('')

  lines.push('## 4. DB Migration (Up & Rollback)')
  const mig = input.manifest?.migration
  if (mig?.hasMigration) {
    lines.push(`- **Scripts (Up):** ${mig.scripts.length > 0 ? mig.scripts.join(', ') : 'Có thay đổi migration'}`)
    lines.push(`- **Rollback DB:** ${mig.rollbackSteps.trim() || '(Xem Rollback Plan bên dưới)'}`)
  } else {
    lines.push('- Không có DB Migration.')
  }
  lines.push('')

  lines.push('## 5. Env / Config / Feature Flag')
  const cfg = input.manifest?.configChange
  if (cfg?.hasConfigChange) {
    const keysText = cfg.keys.length > 0 ? cfg.keys.join(', ') : 'Có thay đổi cấu hình'
    lines.push(`- **Keys:** ${keysText}`)
    if (cfg.note.trim()) lines.push(`- **Lưu ý DevOps:** ${cfg.note.trim()}`)
  } else {
    lines.push('- Không có thay đổi Env / Config.')
  }
  lines.push('')

  lines.push('## 6. Ảnh hưởng module khác & Rollback Plan')
  const depOrder = input.manifest?.dependencyOrder ?? []
  if (input.impactNote?.trim()) {
    lines.push(`- ${input.impactNote.trim()}`)
  } else if (depOrder.length > 1) {
    lines.push(`- Thứ tự deploy service: \`${depOrder.join(' -> ')}\``)
  } else {
    lines.push('- Không ghi nhận ảnh hưởng ngoài phạm vi.')
  }
  if (input.manifest?.rollbackPlan?.trim()) {
    lines.push(`- **Rollback Plan:** ${input.manifest.rollbackPlan.trim()}`)
  }
  if (input.manifest?.rollbackTag) {
    lines.push(`- **Prod Tag dự phòng:** \`${input.manifest.rollbackTag}\``)
  }

  const rawDescription = lines.join('\n')
  const findings = [
    ...detectSecrets(rawTitle, { runtimeSecrets: input.runtimeSecrets }),
    ...detectSecrets(rawDescription, { runtimeSecrets: input.runtimeSecrets }),
  ]

  const safeTitle = redactText(rawTitle, {
    runtimeSecrets: input.runtimeSecrets,
    includeEmailsAndPaths: false,
  }).trim()
  const safeDescription = redactText(rawDescription, {
    runtimeSecrets: input.runtimeSecrets,
    includeEmailsAndPaths: false,
  }).trim()

  return {
    title: safeTitle,
    description: safeDescription,
    redactedCount: findings.length,
  }
}

/**
 * Gợi ý tag QC kế tiếp từ `latestQcTag` (vd `qc-v1.4.2` -> `qc-v1.4.3`), mặc định `qc-v1.0.0`.
 */
export function suggestNextQcTag(latestQcTag?: string | null, policy?: WorkflowPolicy): string {
  const raw = (latestQcTag ?? '').trim()
  let candidate = 'qc-v1.0.0'
  const match = /^(.*?)(\d+)\.(\d+)\.(\d+)$/.exec(raw)
  if (match) {
    const prefix = match[1] ?? 'qc-v'
    const major = match[2]!
    const minor = match[3]!
    const nextPatch = Number.parseInt(match[4]!, 10) + 1
    candidate = `${prefix}${major}.${minor}.${nextPatch}`
  }
  if (policy && !isValidQcTag(candidate, policy)) {
    return 'qc-v1.0.0'
  }
  return candidate
}

export function buildQcTagJiraComment(input: {
  issueKey: string
  tagName: string
  stagingStatusName: string
  mrUrls?: readonly string[]
  notes?: string
  runtimeSecrets?: readonly string[]
}): { comment: string; redactedCount: number } {
  const lines: string[] = []
  lines.push(`[Staging Release] Đã gắn tag \`${input.tagName.trim()}\` và chuyển ${input.issueKey.trim().toUpperCase()} sang **${input.stagingStatusName.trim()}**.`)
  const mrs = (input.mrUrls ?? []).map((u) => u.trim()).filter(Boolean)
  if (mrs.length > 0) {
    lines.push('')
    lines.push('Merge Requests lên Staging:')
    for (const url of mrs) {
      lines.push(`- ${url}`)
    }
  }
  if (input.notes?.trim()) {
    lines.push('')
    lines.push(`Ghi chú: ${input.notes.trim()}`)
  }

  const raw = lines.join('\n')
  const findings = detectSecrets(raw, { runtimeSecrets: input.runtimeSecrets })
  const safe = redactText(raw, {
    runtimeSecrets: input.runtimeSecrets,
    includeEmailsAndPaths: false,
  }).trim()

  return { comment: safe, redactedCount: findings.length }
}

export function buildDualMrsJiraComment(input: {
  issueKey: string
  repoName?: string | null
  repoRole?: string | null
  devMrUrl?: string | null
  stagingMrUrl?: string | null
  stagingIsDraft?: boolean
  replacedOldMrUrl?: string | null
  dependsOnIssueKey?: string | null
  runtimeSecrets?: readonly string[]
}): { comment: string; redactedCount: number } {
  const key = input.issueKey.trim().toUpperCase()
  const roleTag = input.repoRole ? ` (${input.repoRole.toUpperCase()})` : ''
  const repoLabel = input.repoName ? ` [${input.repoName}${roleTag}]` : roleTag
  const lines: string[] = []
  lines.push(`[GitLab MR]${repoLabel} Cập nhật Merge Requests cho ${key}:`)
  if (input.dependsOnIssueKey?.trim()) {
    lines.push(`- **Phụ thuộc:** ${input.dependsOnIssueKey.trim().toUpperCase()}`)
  }
  if (input.devMrUrl?.trim()) {
    lines.push(`- **MR vào \`develop\`:** ${input.devMrUrl.trim()}`)
  }
  if (input.stagingMrUrl?.trim()) {
    const draftLabel = input.stagingIsDraft ? ' (Draft — giữ tới khi Ready Staging)' : ' (Ready)'
    lines.push(`- **MR vào \`staging\`${draftLabel}:** ${input.stagingMrUrl.trim()}`)
  }
  if (input.replacedOldMrUrl?.trim()) {
    lines.push(`- **Đã đóng MR cũ:** ${input.replacedOldMrUrl.trim()}`)
  }
  const raw = lines.join('\n')
  const findings = detectSecrets(raw, { runtimeSecrets: input.runtimeSecrets })
  const safe = redactText(raw, {
    runtimeSecrets: input.runtimeSecrets,
    includeEmailsAndPaths: false,
  }).trim()
  return { comment: safe, redactedCount: findings.length }
}
