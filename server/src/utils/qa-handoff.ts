import { buildSuggestedComment } from './commit-comment'
import { formatApiTestQaSection, type QaApiTestEvidence } from './api-test'
import { detectSecrets, redactText } from './secret-guard'

export type NumstatFile = {
  path: string
  added: number
  deleted: number
  binary: boolean
}

export type RepoDiffInput = {
  repoId: string
  repoName: string
  branch: string | null
  via: 'branch' | 'grep' | 'none'
  commits: ReadonlyArray<{ hash: string; date: string; subject: string }>
  files: readonly NumstatFile[]
  dirtyFiles?: readonly string[]
  error?: string | null
}

export type QaHandoffFlags = {
  hasMigrations: boolean
  hasConfigOrEnv: boolean
  hasPermissionsOrAuth: boolean
  hasUncommittedChanges: boolean
}

export type QaHandoffReport = {
  taskKey: string
  summary: string
  scopes: Array<'BE' | 'FE' | 'Other'>
  totalFiles: number
  totalAdded: number
  totalDeleted: number
  flags: QaHandoffFlags
  impactedAreas: string[]
  commitBullets: string[]
  suggestedChecklist: string[]
  repos: Array<{
    repoId: string
    repoName: string
    scope: 'BE' | 'FE' | 'Other'
    branch: string | null
    via: 'branch' | 'grep' | 'none'
    fileCount: number
    added: number
    deleted: number
    commitCount: number
    dirtyCount: number
    error: string | null
  }>
  apiEvidence?: QaApiTestEvidence | null
  renderedComment: string
}

export function parseGitNumstat(stdout: string): NumstatFile[] {
  const byPath = new Map<string, NumstatFile>()
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const rawAdded = parts[0]?.trim() ?? ''
    const rawDeleted = parts[1]?.trim() ?? ''
    const rawPath = parts.slice(2).join('\t').trim()
    if (!rawPath) continue
    const binary = rawAdded === '-' || rawDeleted === '-'
    const added = binary ? 0 : Math.max(0, Number.parseInt(rawAdded, 10) || 0)
    const deleted = binary ? 0 : Math.max(0, Number.parseInt(rawDeleted, 10) || 0)
    const prev = byPath.get(rawPath)
    if (prev) {
      prev.added += added
      prev.deleted += deleted
      prev.binary = prev.binary || binary
    } else {
      byPath.set(rawPath, { path: rawPath, added, deleted, binary })
    }
  }
  return [...byPath.values()]
}

function detectRepoScope(repoId: string, repoName: string, files: readonly NumstatFile[]): 'BE' | 'FE' | 'Other' {
  const blob = `${repoId} ${repoName}`.toLowerCase()
  if (/\b(be|backend|api|server)\b|-be\b/.test(blob)) return 'BE'
  if (/\b(fe|frontend|admin|web|client|ui)\b|-admin\b|-fe\b/.test(blob)) return 'FE'
  const csCount = files.filter((file) => /\.(cs|csproj|sln|sql)$/i.test(file.path)).length
  const feCount = files.filter((file) => /\.(tsx?|jsx?|vue|css|scss|html)$/i.test(file.path)).length
  if (csCount > feCount) return 'BE'
  if (feCount > csCount) return 'FE'
  return 'Other'
}

function extractAreaLabel(filePath: string, scope: 'BE' | 'FE' | 'Other'): string | null {
  const normalized = filePath.replace(/\\/g, '/')
  const base = normalized.split('/').pop() ?? ''
  if (!base) return null

  if (scope === 'BE') {
    const match = /^([A-Za-z0-9]+(?:Controller|AppService|DomainService|Service|Manager|Handler))\.cs$/i.exec(base)
    if (match) return `API/Service: ${match[1]}`
    const entity = /\/Entities\/([^/]+)\.cs$/i.exec(normalized)
    if (entity) return `Entity: ${entity[1]}`
    const dto = /\/(?:Dtos?|Contracts)\/([^/]+)\//i.exec(normalized)
    if (dto) return `Module BE: ${dto[1]}`
    return null
  }

  if (scope === 'FE') {
    const page = /\/(?:pages|views|screens|features|modules)\/([^/]+)(?:\/([^/.]+))?/i.exec(normalized)
    if (page) {
      const seg = page[2] && page[2].toLowerCase() !== 'index' ? `${page[1]}/${page[2]}` : page[1]
      return `Màn hình FE: ${seg}`
    }
    const comp = /\/components\/([^/.]+)\.(tsx|jsx|vue)$/i.exec(normalized)
    if (comp) return `UI: ${comp[1]}`
    return null
  }

  return null
}

function hasMigrationFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/')
  return /\/Migrations\/[^/]+\.(cs|sql|ts|js)$/i.test(normalized) || /\.sql$/i.test(normalized)
}

function hasConfigFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/')
  return /(?:^|\/)(?:appsettings(?:\.[^/]+)?\.json|\.env(?:\.[^/]+)?|docker-compose[^/]*\.ya?ml|Dockerfile|package\.json|vite\.config\.[^/]+|[^/]+\.csproj)$/i.test(
    normalized,
  )
}

function hasPermissionOrAuthFile(filePath: string): boolean {
  return /Permission|Authorize|Policy|Role|Auth/i.test(filePath)
}

export function analyzeQaHandoff(input: {
  taskKey: string
  summary?: string
  repos: readonly RepoDiffInput[]
  apiEvidence?: QaApiTestEvidence | null
}): QaHandoffReport {
  const scopesSet = new Set<'BE' | 'FE' | 'Other'>()
  const areaSet = new Set<string>()
  let totalFiles = 0
  let totalAdded = 0
  let totalDeleted = 0

  const flags: QaHandoffFlags = {
    hasMigrations: false,
    hasConfigOrEnv: false,
    hasPermissionsOrAuth: false,
    hasUncommittedChanges: false,
  }

  const allSubjects: string[] = []
  const repoSummaries: QaHandoffReport['repos'] = []

  for (const repo of input.repos) {
    const scope = detectRepoScope(repo.repoId, repo.repoName, repo.files)
    const dirtyCount = repo.dirtyFiles?.length ?? 0
    if (dirtyCount > 0) flags.hasUncommittedChanges = true

    const added = repo.files.reduce((sum, file) => sum + file.added, 0)
    const deleted = repo.files.reduce((sum, file) => sum + file.deleted, 0)
    totalFiles += repo.files.length
    totalAdded += added
    totalDeleted += deleted

    if (repo.files.length > 0 || repo.commits.length > 0) {
      scopesSet.add(scope)
    }

    for (const file of repo.files) {
      if (hasMigrationFile(file.path)) flags.hasMigrations = true
      if (hasConfigFile(file.path)) flags.hasConfigOrEnv = true
      if (hasPermissionOrAuthFile(file.path)) flags.hasPermissionsOrAuth = true
      const label = extractAreaLabel(file.path, scope)
      if (label && areaSet.size < 10) areaSet.add(label)
    }

    for (const commit of repo.commits) {
      allSubjects.push(commit.subject)
    }

    repoSummaries.push({
      repoId: repo.repoId,
      repoName: repo.repoName,
      scope,
      branch: repo.branch,
      via: repo.via,
      fileCount: repo.files.length,
      added,
      deleted,
      commitCount: repo.commits.length,
      dirtyCount,
      error: repo.error ?? null,
    })
  }

  const scopes = [...scopesSet]
  const impactedAreas = [...areaSet]
  const rawComment = buildSuggestedComment(allSubjects, input.taskKey)
  const commitBullets = rawComment
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  const suggestedChecklist: string[] = []
  if (flags.hasMigrations) {
    suggestedChecklist.push('Kiểm tra chạy DB Migration trước khi test trên môi trường staging/UAT.')
  }
  if (flags.hasConfigOrEnv) {
    suggestedChecklist.push('Kiểm tra biến môi trường / appsettings / cấu hình mới sau khi deploy.')
  }
  if (flags.hasPermissionsOrAuth) {
    suggestedChecklist.push('Kiểm tra phân quyền theo từng vai trò (được phép / bị chặn truy cập).')
  }
  if (scopes.includes('BE') && scopes.includes('FE')) {
    suggestedChecklist.push('Kiểm tra luồng end-to-end từ giao diện Admin FE xuống API BE và dữ liệu lưu DB.')
  } else if (scopes.includes('BE')) {
    suggestedChecklist.push('Kiểm tra API response, validation đầu vào và dữ liệu cập nhật trong DB.')
  } else if (scopes.includes('FE')) {
    suggestedChecklist.push('Kiểm tra hiển thị UI, validation form, trạng thái loading và thông báo lỗi.')
  }
  for (const bullet of commitBullets.slice(0, 4)) {
    suggestedChecklist.push(`Verify case: ${bullet}`)
  }
  if (suggestedChecklist.length === 0) {
    suggestedChecklist.push('Kiểm tra lại luồng chính của issue và các case biên liên quan.')
  }

  const renderedComment = formatQaHandoffComment({
    taskKey: input.taskKey,
    summary: input.summary?.trim() || '',
    scopes,
    totalFiles,
    totalAdded,
    totalDeleted,
    flags,
    impactedAreas,
    commitBullets,
    suggestedChecklist,
    repos: repoSummaries,
    apiEvidence: input.apiEvidence ?? null,
  })

  return {
    taskKey: input.taskKey,
    summary: input.summary?.trim() || '',
    scopes,
    totalFiles,
    totalAdded,
    totalDeleted,
    flags,
    impactedAreas,
    commitBullets,
    suggestedChecklist,
    repos: repoSummaries,
    apiEvidence: input.apiEvidence ?? null,
    renderedComment,
  }
}

export function formatQaHandoffComment(data: Omit<QaHandoffReport, 'renderedComment'>): string {
  const lines: string[] = []
  const header = data.summary ? `[QA Handoff] ${data.taskKey} - ${data.summary}` : `[QA Handoff] ${data.taskKey}`
  lines.push(header)
  lines.push('')

  const activeRepos = data.repos.filter((repo) => repo.fileCount > 0 || repo.commitCount > 0)
  const scopeText = data.scopes.length > 0 ? data.scopes.join(' + ') : 'Chưa xác định'
  lines.push(`1. Phạm vi thay đổi: ${scopeText} (${data.totalFiles} file, +${data.totalAdded} / -${data.totalDeleted} dòng)`)
  for (const repo of activeRepos) {
    const branchPart = repo.branch ? ` [${repo.branch}]` : ''
    lines.push(`   - ${repo.repoName}${branchPart}: ${repo.commitCount} commit, ${repo.fileCount} file (+${repo.added}/-${repo.deleted})`)
  }

  if (data.impactedAreas.length > 0) {
    lines.push('')
    lines.push('2. Thành phần / API / Màn hình ảnh hưởng:')
    for (const area of data.impactedAreas) {
      lines.push(`   - ${area}`)
    }
  }

  const notes: string[] = []
  if (data.flags.hasMigrations) notes.push('Có thay đổi DB Migration / SQL')
  if (data.flags.hasConfigOrEnv) notes.push('Có thay đổi Config / Environment / Package')
  if (data.flags.hasPermissionsOrAuth) notes.push('Có thay đổi Phân quyền / Auth')
  lines.push('')
  lines.push(`3. Lưu ý triển khai (Migration / Config): ${notes.length > 0 ? notes.join('; ') : 'Không có'}`)

  if (data.commitBullets.length > 0) {
    lines.push('')
    lines.push('4. Nội dung đã xử lý:')
    for (const bullet of data.commitBullets) {
      lines.push(`   - ${bullet}`)
    }
  }

  lines.push('')
  lines.push('5. Checklist đề xuất QA kiểm thử:')
  for (const check of data.suggestedChecklist) {
    lines.push(`   - [ ] ${check}`)
  }

  const apiLines = formatApiTestQaSection(data.apiEvidence)
  if (apiLines.length > 0) {
    lines.push('')
    lines.push(...apiLines)
  }

  return lines.join('\n')
}

export type EnterpriseQcManifestService = {
  repoId: string
  repoName?: string
  branch?: string
  baseBranch?: string
  headCommitSha?: string
}

export type EnterpriseQcHandoffInput = {
  issueKey: string
  parentKey?: string | null
  summary?: string
  manifest?: {
    services?: EnterpriseQcManifestService[]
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
    qcTag?: string | null
  } | null
  mrUrls?: readonly string[]
  extraBranches?: ReadonlyArray<{ repoName: string; branch: string; commitSha?: string }>
  summaryPoints?: readonly string[]
  verification?: {
    exists: boolean
    status?: string | null
    checkedCount?: number
    totalChecks?: number
    previewMarkdown?: string | null
  } | null
  impactedModulesNote?: string
  runtimeSecrets?: readonly string[]
}

export type EnterpriseQcHandoffResult = {
  comment: string
  redactedCount: number
  missingSections: string[]
}

function extractVerificationHighlights(previewMarkdown: string | null | undefined): string[] {
  if (!previewMarkdown) return []
  const highlights: string[] = []
  for (const rawLine of previewMarkdown.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line === '---') continue
    if (/^-\s*\[[xX]\]\s+/.test(line)) {
      highlights.push(line.replace(/^-\s*\[[xX]\]\s+/, '').trim())
    } else if (/^\|[^|]+\|\s*PASS\b/i.test(line)) {
      const cells = line
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean)
      if (cells.length >= 2) highlights.push(`${cells[0]}: ${cells.slice(1).join(' / ')}`)
    }
    if (highlights.length >= 6) break
  }
  return highlights
}

/**
 * Mở rộng qa-handoff.ts (DO-071): sinh Comment QC chuẩn Mục 6.4 từ Release Manifest + Git + Verification Report
 * và bắt buộc lọc qua secret-guard trước khi preview/post lên Jira.
 */
export function buildEnterpriseQcHandoffComment(
  input: EnterpriseQcHandoffInput,
): EnterpriseQcHandoffResult {
  const missingSections: string[] = []
  const lines: string[] = []
  const issueKey = input.issueKey.trim().toUpperCase()
  const parentKey = input.parentKey?.trim().toUpperCase() || null
  const summary = input.summary?.trim() || ''

  const headerParts = [`[QC Handoff 6.4] ${issueKey}`]
  if (parentKey && parentKey !== issueKey) headerParts.push(`(US: ${parentKey})`)
  if (summary) headerParts.push(`— ${summary}`)
  lines.push(headerParts.join(' '))
  lines.push('')

  // 1. Nhánh / MR tham chiếu
  const services = input.manifest?.services ?? []
  const branchEntries = new Map<string, { label: string; branch: string; commitSha?: string }>()
  for (const svc of services) {
    if (!svc.branch) continue
    const label = svc.repoName || svc.repoId
    branchEntries.set(`${label}:${svc.branch}`, {
      label,
      branch: svc.branch,
      commitSha: svc.headCommitSha,
    })
  }
  for (const extra of input.extraBranches ?? []) {
    if (!extra.branch) continue
    const key = `${extra.repoName}:${extra.branch}`
    if (!branchEntries.has(key)) {
      branchEntries.set(key, {
        label: extra.repoName,
        branch: extra.branch,
        commitSha: extra.commitSha,
      })
    }
  }
  const cleanMrUrls = (input.mrUrls ?? []).map((u) => u.trim()).filter(Boolean)

  lines.push('1. Nhánh / MR tham chiếu:')
  if (branchEntries.size === 0 && cleanMrUrls.length === 0) {
    missingSections.push('branches')
    lines.push('   - (Chưa ghi nhận nhánh Git hoặc MR)')
  } else {
    for (const item of branchEntries.values()) {
      lines.push(`   - ${item.label}: \`${item.branch}\``)
    }
    for (const mr of cleanMrUrls) {
      lines.push(`   - MR: ${mr}`)
    }
  }

  // 2. Commit Hash
  const commits = [...branchEntries.values()].filter((b) => Boolean(b.commitSha))
  lines.push('')
  lines.push('2. Commit Hash:')
  if (commits.length === 0) {
    missingSections.push('commits')
    lines.push('   - (Chưa có Commit SHA trong Manifest)')
  } else {
    for (const c of commits) {
      const sha = c.commitSha!.trim()
      lines.push(`   - ${c.label}: \`${sha.slice(0, 10)}\``)
    }
  }

  // 3. Tóm tắt thay đổi (1–3 dòng)
  const explicitSummaryPoints = (input.summaryPoints ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 3)
  const manifestSummaryText = input.manifest?.releaseNotesInternal?.trim() || ''
  const derivedPoints =
    explicitSummaryPoints.length > 0
      ? explicitSummaryPoints
      : manifestSummaryText
        ? manifestSummaryText
            .split(/\r?\n|(?<=\.)\s+/)
            .map((s) => s.replace(/^[-*]\s*/, '').trim())
            .filter(Boolean)
            .slice(0, 3)
        : summary
          ? [summary]
          : []

  lines.push('')
  lines.push('3. Tóm tắt thay đổi:')
  if (derivedPoints.length === 0) {
    missingSections.push('summary')
    lines.push('   - (Chưa có mô tả tóm tắt)')
  } else {
    for (const pt of derivedPoints) {
      lines.push(`   - ${pt}`)
    }
  }

  // 4. Cách test & Bằng chứng tự kiểm
  lines.push('')
  lines.push('4. Cách test & Bằng chứng tự kiểm:')
  const ver = input.verification
  if (!ver || !ver.exists) {
    missingSections.push('verification')
    lines.push('   - Chưa có file verification-report.md (Dev tự kiểm thử thủ công trước bàn giao).')
  } else {
    const verdict = ver.status || 'UNKNOWN'
    const counts =
      typeof ver.checkedCount === 'number' && typeof ver.totalChecks === 'number' && ver.totalChecks > 0
        ? ` (${ver.checkedCount}/${ver.totalChecks} mục đạt)`
        : ''
    lines.push(`   - Verification Report: **${verdict}**${counts}`)
    const highlights = extractVerificationHighlights(ver.previewMarkdown)
    for (const h of highlights) {
      lines.push(`   - ${h}`)
    }
  }

  // 5. DB Migration & Env/Config
  lines.push('')
  lines.push('5. DB Migration & Env/Config:')
  const mig = input.manifest?.migration
  const cfg = input.manifest?.configChange
  if (mig?.hasMigration) {
    lines.push(`   - DB Migration: ${mig.scripts.length > 0 ? mig.scripts.join(', ') : 'Có thay đổi migration'}`)
    if (mig.rollbackSteps.trim()) lines.push(`   - Rollback DB: ${mig.rollbackSteps.trim()}`)
  } else {
    lines.push('   - DB Migration: Không có')
  }
  if (cfg?.hasConfigChange) {
    const keyList = cfg.keys.length > 0 ? cfg.keys.join(', ') : 'Có thay đổi biến cấu hình'
    const notePart = cfg.note.trim() ? ` (${cfg.note.trim()})` : ''
    lines.push(`   - Env / Config: ${keyList}${notePart}`)
  } else {
    lines.push('   - Env / Config: Không có')
  }
  if (input.manifest?.rollbackPlan?.trim()) {
    lines.push(`   - Rollback Plan: ${input.manifest.rollbackPlan.trim()}`)
  }

  // 6. Ảnh hưởng module khác
  lines.push('')
  lines.push('6. Ảnh hưởng module khác:')
  const depOrder = input.manifest?.dependencyOrder ?? []
  const moduleNote = input.impactedModulesNote?.trim() || ''
  if (moduleNote) {
    lines.push(`   - ${moduleNote}`)
  } else if (depOrder.length > 1) {
    lines.push(`   - Thứ tự triển khai liên service: ${depOrder.join(' -> ')}`)
  } else {
    lines.push('   - Không ghi nhận ảnh hưởng ngoài phạm vi các service đã liệt kê.')
  }

  const rawComment = lines.join('\n')
  const findings = detectSecrets(rawComment, { runtimeSecrets: input.runtimeSecrets })
  const safeComment = redactText(rawComment, {
    runtimeSecrets: input.runtimeSecrets,
    includeEmailsAndPaths: false,
  }).trim()

  return {
    comment: safeComment,
    redactedCount: findings.length,
    missingSections,
  }
}
