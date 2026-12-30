import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getConfig, normalizeIssueKey, type RepoConfig, type RepoRuntimeConfig } from '../config'
import { getBuildInfo } from '../utils/build-info'
import { collectRuntimeSecretsList } from '../utils/diagnostics'
import { isValidBaseRef, resolveRepoBaseBranch } from '../utils/git-ref'
import { ApiError } from '../utils/http'
import { writeTextAtomic } from '../utils/json-file'
import { redactText } from '../utils/secret-guard'
import { buildBranchSlug } from '../utils/slugify'
import { SchemaVersionTooNewError } from '../utils/storage-guard'
import {
  buildRelatedContextMarkdown,
  ensureTaskGraphBootstrapped,
  extractTaskKeywords,
  findRelatedAiTasks,
  resolveKnowledgePaths,
  safeDossierPath,
  upsertTaskGraphEntry,
  type RelatedTaskMatch,
  type RelatedTaskNote,
  type TaskGraphLink,
} from '../utils/task-graph'
import { attachRepoRuntimes } from './repo-runtime-store'
import { fetchJiraAttachmentBinary } from './jira.service'
import { readWorkflowPolicy } from './workflow-policy.service'

export type PackIssue = {
  key: string
  summary: string
  url?: string
  issueType?: string
  status?: string
  estimate?: string | null
  descriptionMarkdown?: string
  components?: string[]
  labels?: string[]
  jiraLinks?: TaskGraphLink[]
}

export type PackRepo = {
  repoId: string
  branchName: string
  commitPrefix: string
  /** Nhánh gốc chọn cho task; bỏ trống hoặc không hợp lệ thì dùng nhánh gốc của repo. */
  baseBranch?: string
}

export type PastedPackImage = {
  filename: string
  caption?: string
  dataBase64?: string
}

export type SelectedJiraAttachment = {
  id: string
  filename: string
  selected?: boolean
}

export type PromptProfile = 'light' | 'standard' | 'strict'

export const PROMPT_PROFILE_LABELS: Record<PromptProfile, string> = {
  light: 'Nhanh — Build & Kiểm tra hiển thị',
  standard: 'Chuẩn — Tự Start, Tự Test & Tự Sửa 5 pha',
  strict: 'Nghiêm ngặt — Repro & Edge Cases',
}

export type TaskPackInput = {
  issue: PackIssue
  parent?: PackIssue | null
  includedSubtasks?: PackIssue[]
  folderKey: string
  confluenceDocs: Array<{ url: string; title?: string; markdown?: string; selected?: boolean }>
  figmaUrls: string[]
  selectedRepos: PackRepo[]
  extraNotes?: string
  pastedImages?: PastedPackImage[]
  jiraAttachments?: SelectedJiraAttachment[]
  specMarkdown?: string
  dryRun?: boolean
  promptProfile?: PromptProfile
  acceptanceCriteria?: string[]
  relatedFolderKeys?: string[]
  includeParentDossier?: boolean
}

export type TaskPackResult = {
  folderKey: string
  specPath: string | null
  kickoffPath: string | null
  assetsPath: string | null
  specMarkdown: string
  kickoffMarkdown: string
  wrote: boolean
  savedAssets?: string[]
  warnings?: string[]
  promptProfile?: PromptProfile
  bugReproEnforced?: boolean
  secretsRedacted?: boolean
  relatedContextPath?: string | null
  relatedContextMarkdown?: string | null
  dossierPath?: string | null
}

export type RepoWithRuntime = RepoConfig & {
  runtime?: RepoRuntimeConfig
}

export type RenderKickoffOptions = {
  reposOverride?: RepoWithRuntime[]
  aiTasksRootOverride?: string
  runtimeSecretsOverride?: readonly string[]
  hasRelatedContext?: boolean
  dossierGroupKey?: string | null
  workflowPolicyEnabled?: boolean
}

export type VerificationReportStatus = 'PASS' | 'PARTIAL' | 'BLOCKED' | 'UNKNOWN'

export type VerificationReportSections = {
  build: boolean
  test: boolean
  runtime: boolean
  edgeCases: boolean
  bugsFixed: boolean
}

export type VerificationScreenshotItem = {
  filename: string
  label: string
  url: string
}

export type VerificationReportSummary = {
  folderKey: string
  exists: boolean
  path: string
  status: VerificationReportStatus | null
  updatedAt: string | null
  checkedCount: number
  totalChecks: number
  sections: VerificationReportSections
  screenshots: VerificationScreenshotItem[]
  previewMarkdown: string | null
  error: string | null
}

export type TaskPackIo = {
  tasksRootOverride?: string
  fetchJiraAttachmentBinary?: typeof fetchJiraAttachmentBinary
  relatedNotes?: RelatedTaskNote[]
  devNoteBacklinks?: string[]
  workflowPolicyEnabled?: boolean
}

function safeKey(raw: string, label: string): string {
  try {
    return normalizeIssueKey(raw)
  } catch {
    throw new ApiError(400, `${label} không hợp lệ`, 'Chỉ nhận dạng ACME-1042')
  }
}

function packDir(folderKey: string, rootOverride?: string): { root: string; dir: string } {
  const root = path.resolve(rootOverride ?? getConfig().aiTasksRoot)
  const dir = path.resolve(root, folderKey)
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep
  if (!dir.toLowerCase().startsWith(rootPrefix.toLowerCase())) {
    throw new ApiError(400, 'folderKey đi ra ngoài aiTasksRoot')
  }
  return { root, dir }
}

const VALID_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'])

export function sanitizeAssetFilename(
  rawName: string,
  fallbackPrefix: string,
  index: number,
  usedNames: Set<string>,
): string {
  const baseRaw = path.basename(rawName.trim() || `${fallbackPrefix}-${index + 1}.png`)
  const parsedExt = path.extname(baseRaw).toLowerCase()
  const ext = VALID_IMAGE_EXT.has(parsedExt) ? parsedExt : '.png'
  const stemRaw = parsedExt ? baseRaw.slice(0, -parsedExt.length) : baseRaw
  const cleanStem =
    stemRaw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[đĐ]/g, 'd')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-._]+|[-._]+$/g, '')
      .slice(0, 80) || `${fallbackPrefix}-${String(index + 1).padStart(2, '0')}`

  let candidate = `${cleanStem}${ext}`
  let suffix = 2
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${cleanStem}-${suffix}${ext}`
    suffix += 1
  }
  usedNames.add(candidate.toLowerCase())
  return candidate
}

export function decodeImageDataUrl(raw: string): Buffer {
  const trimmed = raw.trim()
  const stripped = trimmed.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '')
  if (!stripped || /[^A-Za-z0-9+/=\r\n]/.test(stripped)) {
    throw new ApiError(400, 'Dữ liệu ảnh dán (base64) không hợp lệ')
  }
  const buf = Buffer.from(stripped, 'base64')
  if (buf.length === 0) {
    throw new ApiError(400, 'Dữ liệu ảnh trống')
  }
  if (buf.length > 15 * 1024 * 1024) {
    throw new ApiError(400, 'Ảnh dán vượt quá giới hạn 15MB mỗi file')
  }
  return buf
}

type PlannedJiraAsset = {
  id: string
  originalName: string
  safeFilename: string
}

type PlannedPastedAsset = {
  originalName: string
  caption: string
  safeFilename: string
  dataBase64?: string
}

function buildAssetPlan(input: TaskPackInput): {
  jiraAssets: PlannedJiraAsset[]
  pastedAssets: PlannedPastedAsset[]
} {
  const usedNames = new Set<string>()
  const jiraAssets: PlannedJiraAsset[] = []
  for (const [idx, att] of (input.jiraAttachments ?? []).entries()) {
    if (att.selected === false) continue
    const id = att.id.trim()
    if (!/^\d+$/.test(id)) continue
    const safeFilename = sanitizeAssetFilename(`jira-${id}-${att.filename}`, 'jira', idx, usedNames)
    jiraAssets.push({ id, originalName: att.filename || safeFilename, safeFilename })
  }

  const pastedAssets: PlannedPastedAsset[] = []
  for (const [idx, img] of (input.pastedImages ?? []).entries()) {
    const safeFilename = sanitizeAssetFilename(
      img.filename || `paste-${String(idx + 1).padStart(2, '0')}.png`,
      'paste',
      idx,
      usedNames,
    )
    pastedAssets.push({
      originalName: img.filename || safeFilename,
      caption: (img.caption ?? '').trim(),
      safeFilename,
      dataBase64: img.dataBase64,
    })
  }

  return { jiraAssets, pastedAssets }
}

function rewriteProxyLinksToLocalAssets(markdown: string, jiraAssets: readonly PlannedJiraAsset[]): string {
  let out = markdown
  for (const asset of jiraAssets) {
    const pattern = new RegExp(`/api/jira/attachments/${asset.id}/content(?:\\?[^)\\s]*)?`, 'g')
    out = out.replace(pattern, `./assets/${asset.safeFilename}`)
  }
  return out
}

function bullet(url: string): string {
  return `- ${url}`
}

export function formatTaskPackStamp(): string {
  const info = getBuildInfo()
  return `<!-- Generated by ${info.app} v${info.version} (by ${info.author}) -->`
}

function appendTaskPackStamp(markdown: string): string {
  const stamp = formatTaskPackStamp()
  const trimmed = markdown.trimEnd()
  if (/<!--\s*Generated by Dev Orchestrator\b[^>]*-->\s*$/i.test(trimmed)) {
    return `${trimmed}\n`
  }
  return `${trimmed}\n\n${stamp}\n`
}

export function renderSpec(input: TaskPackInput, folderKey: string): string {
  const issue = input.issue
  const { jiraAssets, pastedAssets } = buildAssetPlan(input)
  const lines: string[] = []
  lines.push(`# ${issue.summary || issue.key}`)
  lines.push('')
  lines.push('## Nguồn')
  lines.push(`- **Jira:** [${issue.key}](${issue.url || issue.key})`)
  if (issue.issueType) lines.push(`- **Loại:** ${issue.issueType}`)
  if (issue.status) lines.push(`- **Trạng thái:** ${issue.status}`)
  lines.push(`- **Estimate:** ${issue.estimate || '—'}`)
  if (input.parent?.key) {
    const parentUrl = input.parent.url || input.parent.key
    lines.push(`- **Parent / Epic:** [${input.parent.key}](${parentUrl}) — ${input.parent.summary || ''}`)
  }
  lines.push(`- **Thư mục:** \`.ai/tasks/${folderKey}/\``)
  lines.push('')
  lines.push('## Mô tả Jira')
  lines.push('')
  const issueDesc = rewriteProxyLinksToLocalAssets(issue.descriptionMarkdown?.trim() || '', jiraAssets)
  lines.push(issueDesc || '_(Không có mô tả)_')
  lines.push('')

  if (jiraAssets.length > 0) {
    const unreferencedJiraAssets = jiraAssets.filter((asset) => !issueDesc.includes(`./assets/${asset.safeFilename}`))
    if (unreferencedJiraAssets.length > 0) {
      lines.push('### Hình ảnh đính kèm Jira')
      lines.push('')
      for (const asset of unreferencedJiraAssets) {
        lines.push(`- ![${asset.originalName}](./assets/${asset.safeFilename})`)
      }
      lines.push('')
    }
  }

  if (input.parent?.key) {
    lines.push('## Parent / Epic')
    lines.push('')
    lines.push(`**${input.parent.key}** — ${input.parent.summary || ''}`)
    lines.push('')
    const parentDesc = rewriteProxyLinksToLocalAssets(input.parent.descriptionMarkdown?.trim() || '', jiraAssets)
    lines.push(parentDesc || '_(Parent không có mô tả)_')
    lines.push('')
  }

  const includedSubtasks = input.includedSubtasks ?? []
  if (includedSubtasks.length > 0) {
    lines.push(`## Sub-task đi kèm (${includedSubtasks.length})`)
    lines.push('')
    lines.push('| Key | Loại | Trạng thái | Estimate | Tiêu đề |')
    lines.push('|-----|------|------------|----------|---------|')
    for (const sub of includedSubtasks) {
      const subUrl = sub.url || sub.key
      lines.push(
        `| [${sub.key}](${subUrl}) | ${sub.issueType || 'Sub-task'} | ${sub.status || '—'} | ${sub.estimate || '—'} | ${(sub.summary || '').replace(/\|/g, '\\|')} |`,
      )
    }
    lines.push('')
    for (const sub of includedSubtasks) {
      lines.push(`### ${sub.key} — ${sub.summary || sub.key}`)
      lines.push('')
      lines.push(`- **Trạng thái:** ${sub.status || '—'} · **Estimate:** ${sub.estimate || '—'}`)
      lines.push('')
      lines.push(sub.descriptionMarkdown?.trim() || '_(Không có mô tả chi tiết)_')
      lines.push('')
    }
  }

  const docs = input.confluenceDocs.filter((doc) => doc.selected !== false && (doc.markdown || doc.url))
  lines.push('## Nội dung Confluence')
  lines.push('')
  if (docs.length === 0) {
    lines.push('_(Không có trang Confluence được chọn)_')
    lines.push('')
  } else {
    for (const doc of docs) {
      lines.push(`### ${doc.title || doc.url}`)
      lines.push('')
      lines.push(`Nguồn: ${doc.url}`)
      lines.push('')
      lines.push(doc.markdown?.trim() || '_(Không tải được nội dung)_')
      lines.push('')
    }
  }

  lines.push('## Figma')
  lines.push('')
  if (input.figmaUrls.length === 0) {
    lines.push('Không có link Figma.')
  } else {
    lines.push(...input.figmaUrls.map(bullet))
  }
  lines.push('')
  lines.push('Không tải file Figma ở Chặng 1.')
  lines.push('')
  lines.push('## Ghi chú bổ sung')
  lines.push('')
  const extraText = input.extraNotes?.trim() || ''
  if (!extraText && pastedAssets.length === 0) {
    lines.push('_(Không có)_')
    lines.push('')
  } else {
    if (extraText) {
      lines.push(extraText)
      lines.push('')
    }
    if (pastedAssets.length > 0) {
      lines.push('### Hình ảnh bổ sung (Ctrl+V)')
      lines.push('')
      for (const img of pastedAssets) {
        const label = img.caption || img.originalName
        lines.push(`- **${label}:**`)
        lines.push(`  ![${label}](./assets/${img.safeFilename})`)
      }
      lines.push('')
    }
  }
  lines.push('## Ghi chú chế độ')
  lines.push('')
  lines.push('Mode B: Markdown chuyển từ HTML Confluence (`export_view`) bằng turndown + GFM. Không dùng LLM để chuẩn hóa.')
  lines.push('')
  lines.push(formatTaskPackStamp())
  lines.push('')
  return lines.join('\n')
}

export function isBugLikeIssue(issue: Pick<PackIssue, 'issueType' | 'status' | 'summary'>): boolean {
  const haystack = `${issue.issueType ?? ''} ${issue.status ?? ''} ${issue.summary ?? ''}`
  return /\b(?:bug|defect|hotfix|re-?open(?:ed)?)\b|\[bug\]|\[re-?open\]|lỗi/i.test(haystack)
}

function isMobileStack(stack?: RepoRuntimeConfig['stack']): boolean {
  return (
    stack === 'flutter' ||
    stack === 'react-native' ||
    stack === 'expo' ||
    stack === 'dotnet-maui' ||
    stack === 'android-native'
  )
}

function inferRepoStartupOrder(repo: { repoId: string; repoName: string; runtime?: RepoRuntimeConfig }): number {
  const role = repo.runtime?.role
  if (role === 'backend') return 0
  if (role === 'fullstack') return 1
  if (role === 'frontend') return 2
  if (role === 'mobile' || isMobileStack(repo.runtime?.stack)) return 3
  if (role === 'other') return 4
  const label = `${repo.repoId} ${repo.repoName}`.toLowerCase()
  if (/\b(?:be|api|backend|server|svc|service)\b|-be\b/.test(label)) return 0
  if (/\b(?:fe|web|admin|client|frontend|portal|ui)\b|-fe\b/.test(label)) return 2
  if (/\b(?:mobile|android|flutter|maui|expo)\b|-mobile\b|-app\b/.test(label)) return 3
  return 4
}

export function sortReposForStartup<T extends { repoId: string; repoName: string; runtime?: RepoRuntimeConfig }>(
  repos: readonly T[],
): T[] {
  return repos
    .map((repo, index) => ({ repo, index, weight: inferRepoStartupOrder(repo) }))
    .sort((a, b) => (a.weight !== b.weight ? a.weight - b.weight : a.index - b.index))
    .map((entry) => entry.repo)
}

function roleLabel(
  role?: RepoRuntimeConfig['role'],
  repoId = '',
  repoName = '',
  stack?: RepoRuntimeConfig['stack'],
): string {
  if (role === 'backend') return stack ? `Backend (${stack})` : 'Backend'
  if (role === 'frontend') return stack ? `Frontend (${stack})` : 'Frontend'
  if (role === 'fullstack') return stack ? `Fullstack (${stack})` : 'Fullstack'
  if (role === 'mobile' || isMobileStack(stack)) return stack ? `Mobile (${stack})` : 'Mobile'
  if (role === 'other') return 'Khác'
  const weight = inferRepoStartupOrder({ repoId, repoName })
  if (weight === 0) return 'Backend (gợi ý)'
  if (weight === 2) return 'Frontend (gợi ý)'
  if (weight === 3) return 'Mobile (gợi ý)'
  return 'Chưa gắn vai trò'
}

function extractPortFromUrl(raw?: string): number | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.port) {
      const p = Number(parsed.port)
      return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : null
    }
    if (parsed.protocol === 'http:') return 80
    if (parsed.protocol === 'https:') return 443
    return null
  } catch {
    return null
  }
}

export function sanitizeKickoffSecrets(
  input: string,
  runtimeSecrets: readonly string[] = collectRuntimeSecretsList(),
): { text: string; redacted: boolean } {
  if (!input) return { text: '', redacted: false }
  const text = redactText(input, { runtimeSecrets, includeEmailsAndPaths: false })
  return { text, redacted: text !== input }
}

function normalizeAcceptanceCriteria(criteria?: readonly string[]): string[] {
  if (!Array.isArray(criteria)) return []
  return criteria
    .map((item) => item.replace(/^[-*]\s*(?:\[[ xX]\]\s*)?/, '').trim())
    .filter(Boolean)
    .slice(0, 30)
}

function buildKickoffPayload(
  input: TaskPackInput,
  folderKey: string,
  defaultBaseBranch: string,
  options: RenderKickoffOptions = {},
): { markdown: string; profile: PromptProfile; bugReproEnforced: boolean; secretsRedacted: boolean } {
  const runtimeSecrets = options.runtimeSecretsOverride ?? collectRuntimeSecretsList()
  let secretsRedacted = false
  const safe = (raw: string | undefined): string => {
    const res = sanitizeKickoffSecrets(raw ?? '', runtimeSecrets)
    if (res.redacted) secretsRedacted = true
    return res.text
  }

  const profile: PromptProfile =
    input.promptProfile === 'light' || input.promptProfile === 'strict' ? input.promptProfile : 'standard'
  const isBug = isBugLikeIssue(input.issue)
  const bugReproEnforced = profile === 'strict' && isBug

  const configRepos: RepoWithRuntime[] = options.reposOverride ?? attachRepoRuntimes(getConfig().repos)
  const aiTasksRoot = options.aiTasksRootOverride ?? getConfig().aiTasksRoot

  const repos = input.selectedRepos.map((item) => {
    const repo = configRepos.find((entry) => entry.id === item.repoId)
    const chosen = item.baseBranch?.trim()
    const repoBase = repo ? resolveRepoBaseBranch(repo, defaultBaseBranch) : defaultBaseBranch
    const rt = repo?.runtime
    const safeRuntime: RepoRuntimeConfig | undefined = rt
      ? {
          role: rt.role,
          stack: rt.stack,
          packageManager: rt.packageManager,
          startupProjectPath: rt.startupProjectPath ? safe(rt.startupProjectPath) : undefined,
          launchProfile: rt.launchProfile ? safe(rt.launchProfile) : undefined,
          proxyConfigPath: rt.proxyConfigPath ? safe(rt.proxyConfigPath) : undefined,
          hasUnitTests: rt.hasUnitTests,
          buildCmd: rt.buildCmd ? safe(rt.buildCmd) : undefined,
          testCmd: rt.testCmd ? safe(rt.testCmd) : undefined,
          startCmd: rt.startCmd ? safe(rt.startCmd) : undefined,
          healthUrl: rt.healthUrl ? safe(rt.healthUrl) : undefined,
          readyTimeoutSec: rt.readyTimeoutSec ?? 30,
          notes: rt.notes ? safe(rt.notes) : undefined,
          mobile: rt.mobile
            ? {
                platform: rt.mobile.platform,
                avdName: rt.mobile.avdName ? safe(rt.mobile.avdName) : undefined,
                appId: rt.mobile.appId ? safe(rt.mobile.appId) : undefined,
                uiTestTool: rt.mobile.uiTestTool,
                reversePorts: rt.mobile.reversePorts,
              }
            : undefined,
        }
      : undefined
    return {
      repoId: item.repoId,
      repoName: repo?.name ?? item.repoId,
      path: repo?.path ?? '',
      branchName: item.branchName.trim(),
      commitPrefix: item.commitPrefix.trim(),
      baseBranch: chosen && isValidBaseRef(chosen) ? chosen : repoBase,
      runtime: safeRuntime,
    }
  })

  const startupRepos = sortReposForStartup(repos)
  const mobileRepos = startupRepos.filter(
    (repo) => repo.runtime?.role === 'mobile' || isMobileStack(repo.runtime?.stack),
  )
  const distinctBases = [...new Set(repos.map((repo) => repo.baseBranch))]
  const baseBranch = distinctBases.length === 1 ? distinctBases[0]! : defaultBaseBranch
  const bothEnds =
    repos.some((repo) => inferRepoStartupOrder(repo) === 0 || repo.repoId === 'be') &&
    repos.some((repo) => inferRepoStartupOrder(repo) === 2 || repo.repoId === 'admin' || repo.repoId === 'fe')

  const criteria = normalizeAcceptanceCriteria(input.acceptanceCriteria).map((line) => safe(line))
  const safeExtraNotes = safe(input.extraNotes?.trim())
  const safeSummary = safe(input.issue.summary)
  const safeParentSummary = safe(input.parent?.summary || '')

  const lines: string[] = []
  lines.push(`# Kickoff — ${folderKey}`)
  lines.push('')
  lines.push(`- **Chế độ kiểm chứng:** \`${profile}\` (${PROMPT_PROFILE_LABELS[profile]})`)
  if (isBug) {
    lines.push(
      `- **Loại công việc:** \`Bug / Re-open\`${bugReproEnforced ? ' — **Bắt buộc Reproduce First** trước khi sửa code' : ''}`,
    )
  }
  lines.push('')
  lines.push('Đọc SSOT và chỉ lập kế hoạch. **STOP trước khi viết code.**')
  lines.push('')
  lines.push('## SSOT')
  lines.push('')
  lines.push(`@.ai/tasks/${folderKey}/spec.md`)
  lines.push('')
  lines.push('Đường dẫn máy: `' + path.join(aiTasksRoot, folderKey, 'spec.md') + '`')
  const { jiraAssets, pastedAssets } = buildAssetPlan(input)
  const totalImages = jiraAssets.length + pastedAssets.length
  if (totalImages > 0) {
    lines.push(`Hình ảnh tham chiếu (${totalImages} ảnh): \`.ai/tasks/${folderKey}/assets/\``)
  }
  lines.push('')
  const showRelatedContext =
    Boolean(options.hasRelatedContext) ||
    Boolean(input.relatedFolderKeys && input.relatedFolderKeys.length > 0) ||
    Boolean(options.dossierGroupKey)
  if (showRelatedContext) {
    lines.push('## Ngữ cảnh kế thừa từ các Task liên quan')
    lines.push('')
    if (Boolean(options.hasRelatedContext) || Boolean(input.relatedFolderKeys && input.relatedFolderKeys.length > 0)) {
      lines.push(`- Đọc bối cảnh đã tổng hợp tại: \`./related-context.md\` (@.ai/tasks/${folderKey}/related-context.md)`)
    }
    if (options.dossierGroupKey) {
      lines.push(`- Đọc hồ sơ nhóm US/Epic tại: \`../../dossiers/${options.dossierGroupKey}-dossier.md\``)
    }
    lines.push('')
    lines.push('> *"Tài liệu trong `related-context.md` và `dossier.md` là bối cảnh lịch sử để kế thừa API/DTO/Gotchas. Mã nguồn thực tế trên nhánh Git hiện tại luôn là Source of Truth cao nhất — bắt buộc đối chiếu code thật trước khi sửa."*')
    lines.push('')
  }
  lines.push('## Phạm vi đã khóa')
  lines.push('')
  lines.push('Chỉ scan và (sau khi plan được duyệt) sửa các repo dưới đây. Không đụng repo khác. Không stage và không commit thư mục `.ai/`.')
  lines.push('')
  if (repos.length === 0) {
    lines.push('_(Chưa chọn repo. Không tạo nhánh.)_')
    lines.push('')
  } else {
    lines.push('| Repo | Đường dẫn | Nhánh gốc | Nhánh task | Commit |')
    lines.push('|------|-----------|-----------|------------|--------|')
    for (const repo of repos) {
      lines.push(
        `| ${repo.repoName} | \`${repo.path}\` | \`${repo.baseBranch}\` | \`${repo.branchName}\` | ${repo.commitPrefix} - <mô tả ngắn> |`,
      )
    }
    lines.push('')
  }
  const includedSubtasks = input.includedSubtasks ?? []
  if (includedSubtasks.length > 0) {
    lines.push(`## Sub-task trong gói triển khai (${includedSubtasks.length})`)
    lines.push('')
    for (const sub of includedSubtasks) {
      const est = sub.estimate ? ` · ${sub.estimate}` : ''
      lines.push(`- [ ] **${sub.key}** (${sub.status || 'To Do'}${est}): ${safe(sub.summary || sub.key)}`)
    }
    lines.push('')
    lines.push(
      '**Quy tắc tách Commit & Logwork khi làm gộp:** Dù triển khai chung trong 1 Task Pack, khi hoàn thành phần việc của từng Sub-task hãy tách commit riêng theo đúng mã Sub-task (`[<SUBTASK-KEY>] - <mô tả ngắn>`) để QA Handoff và Daily Report đối soát chuẩn xác.',
    )
    lines.push('')
  }
  if (bothEnds) {
    lines.push('Cả BE và FE được chọn: mỗi repo một nhánh và một prefix commit riêng. Không dùng chung một key cho hai repo.')
    lines.push('')
  }

  lines.push('## Git')
  lines.push('')
  lines.push(`1. \`git fetch origin\``)
  lines.push(
    distinctBases.length > 1
      ? '2. Nhánh `feature|bugfix|hotfix/<KEY>-<slug>` tạo từ **nhánh gốc ghi trong bảng của từng repo** khi working tree sạch.'
      : `2. Nhánh \`feature|bugfix|hotfix/<KEY>-<slug>\` tạo từ \`${baseBranch}\` khi working tree sạch.`,
  )
  lines.push('3. Working tree bẩn thì dừng repo đó. Không stash. Không discard.')
  lines.push('4. Không commit. Không push ở bước kickoff này.')
  lines.push('5. **Chỉ giữ đúng file mình sửa:** tuyệt đối không `git add` file ngoài phạm vi task hoặc thư mục `.ai/`.')
  lines.push('6. **Protected branch & MR (`staging` → `develop`):** luôn push đúng nhánh (`git push -u origin <branchName>`) rồi tạo Merge Request (không push `<branch>:staging` hay `<branch>:develop`). Nếu sau khi code cần đưa vào `origin/develop`, kiểm tra trước `git log --oneline origin/develop..HEAD` và `git diff --name-only origin/develop...HEAD`; nếu thấy kéo theo commit/file thừa từ `staging`, tạo nhánh sạch từ `origin/develop` rồi `git cherry-pick <commit-của-mình>` để chỉ giữ duy nhất các file đã sửa.')
  const workflowPolicy = (() => {
    try {
      return readWorkflowPolicy()
    } catch {
      return null
    }
  })()
  if (workflowPolicy?.enabled && workflowPolicy.workflowMode === 'diverged_dev_draft') {
    lines.push('')
    lines.push('### Quy tắc AI Agent (Diverged Develop + Draft Staging MR)')
    lines.push(`- **Nhánh gốc & nhánh \`${workflowPolicy.branches.devBranchSuffix || '-dev'}\`:** Code và sửa lỗi chỉ thực hiện trên nhánh gốc (tách từ \`origin/${workflowPolicy.branches.staging}\` hoặc nhánh ticket phụ thuộc). Tuyệt đối không merge \`${workflowPolicy.branches.develop}\` vào nhánh gốc; nhánh \`${workflowPolicy.branches.devBranchSuffix || '-dev'}\` tách từ \`origin/${workflowPolicy.branches.develop}\` và chỉ nhận commit qua \`git cherry-pick\`.`)
    lines.push('- **Chỉ commit, push khi người dùng bảo.** Tuyệt đối **không merge, không approve MR**.')
    lines.push(`- **MR song song & Draft Staging:** Khi được yêu cầu mở MR cho task, tạo cả 2 MR (\`${workflowPolicy.branches.devBranchSuffix || '-dev'} → ${workflowPolicy.branches.develop}\` và \`nhánh gốc → ${workflowPolicy.branches.staging}\` ở dạng **Draft**). Chỉ bỏ Draft khi ticket ở trạng thái **${workflowPolicy.jiraStatuses.story.readyForStaging || 'Ready for Staging'}** và Checklist Pre-Undraft (4a/4b/4c) đạt.`)
    lines.push(`- **Bảo vệ nhánh môi trường & DB:** Không push thẳng \`${workflowPolicy.branches.develop}\` / \`${workflowPolicy.branches.staging}\` / \`${workflowPolicy.branches.production}\`, không force push, không chạy migration trên DB dùng chung nếu chưa được yêu cầu.`)
    lines.push('- **Trung thực trạng thái:** Phụ thuộc hoặc yêu cầu chưa rõ thì dừng lại hỏi. Chưa test, chưa thử giao diện thì nói rõ.')
    if (workflowPolicy.mrTitleFormat === 'dash') {
      lines.push(`- **Định dạng Commit / Tiêu đề MR:** \`[${input.issue.key}] - Mô tả ngắn\`.`)
    }
  }
  lines.push('')

  if (repos.length > 0 && profile !== 'light') {
    lines.push(
      mobileRepos.length > 0
        ? '## Hồ sơ Runtime (thứ tự khởi chạy: BE → Fullstack → FE → Mobile)'
        : '## Hồ sơ Runtime (thứ tự khởi chạy: BE → Fullstack → FE)',
    )
    lines.push('')
    lines.push('| # | Repo | Vai trò | Build | Test | Start | Health URL | Timeout |')
    lines.push('|---|------|---------|-------|------|-------|------------|---------|')
    startupRepos.forEach((repo, idx) => {
      const rt = repo.runtime
      const testCell = rt?.testCmd
        ? `\`${rt.testCmd}\``
        : rt?.hasUnitTests === false
          ? '_(chưa có test project)_'
          : '_(tự dò manifest)_'
      lines.push(
        `| ${idx + 1} | ${repo.repoName} | ${roleLabel(rt?.role, repo.repoId, repo.repoName, rt?.stack)} | ${rt?.buildCmd ? `\`${rt.buildCmd}\`` : '_(tự dò manifest)_'} | ${testCell} | ${rt?.startCmd ? `\`${rt.startCmd}\`` : '_(tự dò manifest)_'} | ${rt?.healthUrl ? `\`${rt.healthUrl}\`` : '_(tự dò)_'} | ${rt?.readyTimeoutSec ?? 30}s |`,
      )
    })
    lines.push('')
    const reposWithNotes = startupRepos.filter((repo) => repo.runtime?.notes || repo.runtime?.proxyConfigPath)
    if (reposWithNotes.length > 0) {
      lines.push('**Lưu ý Runtime đã ghi nhận:**')
      for (const repo of reposWithNotes) {
        const parts: string[] = []
        if (repo.runtime?.proxyConfigPath) parts.push(`proxy: \`${repo.runtime.proxyConfigPath}\``)
        if (repo.runtime?.notes) parts.push(repo.runtime.notes)
        lines.push(`- **${repo.repoName}:** ${parts.join(' · ')}`)
      }
      lines.push('')
    }
  }

  if (criteria.length > 0) {
    lines.push('## Tiêu chí test bắt buộc (Acceptance Criteria)')
    lines.push('')
    lines.push('Mọi dòng dưới đây phải được kiểm chứng thật ở Pha 4 và đánh dấu `[x]` kèm bằng chứng trong `verification-report.md`:')
    lines.push('')
    for (const line of criteria) {
      lines.push(`- [ ] ${line}`)
    }
    lines.push('')
  }

  if (safeExtraNotes) {
    lines.push('## Ghi chú kỹ thuật bổ sung (đã qua Secret Guard)')
    lines.push('')
    lines.push(safeExtraNotes)
    lines.push('')
  }

  if (profile === 'light') {
    lines.push('## Quy trình rút gọn (Nhanh — Light)')
    lines.push('')
    lines.push('### Phase 1 — Lập kế hoạch ngắn & Dừng duyệt')
    lines.push('')
    lines.push(`Đọc \`spec.md\`, chốt phạm vi tối thiểu (chỉ sửa đúng yêu cầu text/CSS/config nhỏ) trong \`.ai/tasks/${folderKey}/plan.md\`.`)
    lines.push('**STOP. Không viết code sản phẩm, không commit, không push** cho đến khi plan được duyệt.')
    lines.push('')
    lines.push('### Phase 2 — Triển khai & Kiểm tra nhanh')
    lines.push('')
    if (repos.length === 0) {
      lines.push('- Chạy build của repo liên quan và kiểm tra hiển thị trực quan.')
    } else {
      for (const repo of startupRepos) {
        const buildHint = repo.runtime?.buildCmd ? `\`${repo.runtime.buildCmd}\`` : 'lệnh build trong manifest của repo'
        const testHint = repo.runtime?.testCmd ? ` và \`${repo.runtime.testCmd}\`` : ''
        lines.push(`- **${repo.repoName}:** chạy ${buildHint}${testHint} (exit code \`0\`) và kiểm tra hiển thị.`)
      }
    }
    lines.push('')
    lines.push('### Phase 3 — Ghi báo cáo bằng chứng')
    lines.push('')
    lines.push(`Ghi tóm tắt kết quả Build + kiểm tra hiển thị vào \`.ai/tasks/${folderKey}/verification-report.md\` (frontmatter \`status: PASS | PARTIAL | BLOCKED\`).`)
    lines.push('')
  } else {
    lines.push('## Quy trình 5 pha khép kín (Self-Verifying Execution Protocol)')
    lines.push('')
    lines.push('### Phase 0 — Git Gate & Duplicate-Commit Audit')
    lines.push('')
    lines.push('1. Chạy `git status` trên từng repo đã chọn. Nếu working tree bẩn (kể cả file lock `.gradle` hay file tạm) → **DỪNG và hỏi user ngay**, tuyệt đối không tự `git stash` hay discard.')
    lines.push(`2. Sau \`git fetch origin\`, rà trùng commit bằng \`git log --all --grep="${input.issue.key}" --oneline -n 20\` và kiểm tra nhanh \`origin/staging\` / \`origin/develop\` để chắc chắn không làm lại phần đã vá dở hoặc đã merge.`)
    lines.push('')
    lines.push('### Phase 1 — Rà soát điểm nối (Seams & Failure Modes) & Lập `plan.md`')
    lines.push('')
    lines.push('1. Đọc `spec.md` và scan đúng các repo đã chọn. Lập bảng cross-check spec vs code (gap).')
    lines.push('2. **Liệt kê tối thiểu 4 điểm dễ gãy (Failure Modes)** trước khi viết code: hợp đồng API BE–FE, đồng bộ state/cache, validation dữ liệu đầu vào, và edge cases (dữ liệu rỗng, ký tự đặc biệt, bấm đúp, lỗi mạng/HTTP 4xx–5xx).')
    lines.push('3. Chốt quyết định kỹ thuật (D1, D2, …), giả định và kế hoạch từng repo (đọc `AGENTS.md` nếu có và `git log -n 5 --oneline` để bám đúng commit convention của repo hiện tại; mặc định dùng `[<KEY>] - <mô tả ngắn>` cho repo Jira).')
    if (bothEnds) {
      lines.push('4. BE và FE tách nhánh và prefix commit. BE trước, FE sau.')
    }
    if (repos.some((repo) => inferRepoStartupOrder(repo) === 0 || /-be\b|\bbackend\b/i.test(repo.repoName))) {
      lines.push(
        `- Khi hoàn tất API BE, có thể xuất thêm Postman Collection v2.1 tại \`.ai/tasks/${folderKey}/api-tests/${input.issue.key}.postman_collection.json\` (dùng \`{{baseUrl}}\` và \`{{accessToken}}\`, không hardcode token) để nạp thẳng vào tab **API Test & Postman**.`,
      )
    }
    lines.push('')
    lines.push(`Viết \`.ai/tasks/${folderKey}/plan.md\`.`)
    lines.push('**STOP. Không viết code sản phẩm, không commit, không push** cho đến khi plan được duyệt.')
    lines.push('')

    if (bugReproEnforced) {
      lines.push('### Bước bắt buộc (Strict + Bug/Re-open) — Reproduce First')
      lines.push('')
      lines.push('1. **Trước khi sửa code**, tự khởi chạy ứng dụng theo đúng thứ tự ở Hồ sơ Runtime.')
      lines.push('2. Tái hiện lại đúng lỗi mô tả trong ticket (chụp/ghi lại request, response, log hoặc thông báo lỗi thực tế).')
      lines.push('3. Ghi bằng chứng tái hiện vào mục **Reproduce First** trong `verification-report.md`.')
      lines.push('4. Sau khi sửa xong, bắt buộc chạy lại **đúng kịch bản đó** để xác nhận lỗi đã biến mất hoàn toàn.')
      lines.push('')
    }

    lines.push('### Phase 2 — Triển khai trọn vẹn & Unit Test (sau khi plan được duyệt)')
    lines.push('')
    lines.push('1. Sửa đầy đủ các lớp bị ảnh hưởng theo đúng `plan.md`.')
    lines.push('2. Bổ sung unit test phủ trực tiếp các **Failure Modes** đã liệt kê ở Phase 1.')
    lines.push('3. Không để TODO tạm, code giả, fallback che lỗi hoặc `catch` rỗng nuốt exception.')
    lines.push('')

    lines.push('### Phase 3 — Cổng tĩnh (Static Gate)')
    lines.push('')
    if (startupRepos.length === 0) {
      lines.push('- Đọc manifest của repo liên quan (`package.json`, `*.csproj`, `pom.xml`, `build.gradle`), chạy đủ build & unit test, yêu cầu exit code `0`.')
    } else {
      for (const repo of startupRepos) {
        const b = repo.runtime?.buildCmd ? `\`${repo.runtime.buildCmd}\`` : 'tự đọc manifest để chạy lệnh build'
        const t = repo.runtime?.testCmd
          ? `\`${repo.runtime.testCmd}\``
          : repo.runtime?.hasUnitTests === false
            ? '_(repo chưa có unit test project — KHÔNG bịa lệnh test; dồn kiểm thử sang Phase 4)_'
            : 'tự đọc manifest để chạy unit test'
        lines.push(`- **${repo.repoName}:** Build: ${b} · Test: ${t} (bắt buộc exit code \`0\`).`)
      }
    }
    const hasFlutterRepo = mobileRepos.some((repo) => repo.runtime?.stack === 'flutter')
    if (hasFlutterRepo) {
      lines.push('- **Flutter trên Windows:** Chạy test **tuần tự theo từng file** (`flutter test --no-pub -r compact <file>`) để tránh treo; chạy `flutter analyze <feature_dir>` theo thư mục tính năng nếu analyze toàn repo dính lỗi giả `custom_lint`.')
    }
    lines.push('')

    lines.push('### Phase 4 — Tự Start & Tự kiểm thử Runtime (Self-Start & Self-Fix Loop)')
    lines.push('')
    lines.push('**Thứ tự khởi chạy an toàn (Windows / PowerShell):**')
    startupRepos.forEach((repo, idx) => {
      const rt = repo.runtime
      const timeout = rt?.readyTimeoutSec ?? 30
      const startText = rt?.startCmd ? `\`${rt.startCmd}\`` : 'đọc manifest (`package.json` / `*.csproj` / `pom.xml` / `build.gradle`) để chọn lệnh start local'
      const healthText = rt?.healthUrl ? `\`${rt.healthUrl}\`` : 'endpoint health hoặc URL local của service'
      lines.push(
        `${idx + 1}. **${repo.repoName} (${roleLabel(rt?.role, repo.repoId, repo.repoName, rt?.stack)}):** Kiểm tra ${healthText} trước — nếu đã sống thì xác định xem có cần restart để nạp code mới không; nếu chưa chạy thì bật nền qua \`Start-Process ... -PassThru\` với ${startText}, lưu lại \`PID\`, và poll ${healthText} tối đa **${timeout}s**.`,
      )
    })
    lines.push('')
    const hasDotnetRepo = startupRepos.some(
      (repo) =>
        repo.runtime?.stack === 'dotnet' ||
        /\bdotnet\b|\.csproj\b/i.test(`${repo.runtime?.buildCmd ?? ''} ${repo.runtime?.startCmd ?? ''}`),
    )
    const hasWebFeRepo = startupRepos.some(
      (repo) =>
        repo.runtime?.stack === 'angular' ||
        repo.runtime?.stack === 'react-vite' ||
        repo.runtime?.stack === 'react-cra' ||
        repo.runtime?.stack === 'nextjs' ||
        repo.runtime?.role === 'frontend',
    )
    const hasCraRepo = startupRepos.some((repo) => repo.runtime?.stack === 'react-cra')
    const hasAngularRepo = startupRepos.some((repo) => repo.runtime?.stack === 'angular')
    const hasHttpsLocalhost = startupRepos.some((repo) => /^https:\/\/(?:localhost|127\.0\.0\.1)/i.test(repo.runtime?.healthUrl ?? ''))

    if (hasDotnetRepo || hasWebFeRepo || hasHttpsLocalhost) {
      lines.push('**Luật Windows chống khóa file, watch mode & tự ký SSL:**')
      if (hasDotnetRepo) {
        lines.push('- **`.NET` (chống lỗi `MSB3027` / `CS2012`):** Bắt buộc tắt sạch tiến trình `dotnet` nền (`Stop-Process -Id <pid> -Force`) **TRƯỚC KHI** chạy lại `dotnet build` ở mỗi vòng tự sửa.')
      }
      if (hasDotnetRepo || hasHttpsLocalhost) {
        lines.push('- **Self-signed SSL (`https://localhost`):** Khi poll healthcheck nội bộ có thể bỏ qua lỗi chứng chỉ tự ký (PowerShell `curl.exe -k -sSf <url>` hoặc `Invoke-WebRequest -SkipCertificateCheck`).')
      }
      if (hasWebFeRepo) {
        lines.push(
          `- **${hasAngularRepo ? 'Angular / React' : 'Frontend'}:** Cấm chạy test ở watch mode; kiểm tra proxy config khớp đúng cổng Backend; kiểm duyệt trình duyệt headless yêu cầu **0 \`console.error\`**, **0 uncaught \`pageerror\`**, **0 ${hasAngularRepo ? '`NG0xxx` / ' : ''}React error boundary crash**, **0 HTTP 4xx/5xx** ngoài dự kiến.`,
        )
      }
      if (hasCraRepo) {
        lines.push('- **`React CRA` trên PowerShell:** Đặt `$env:BROWSER="none"` trước khi chạy lệnh start để tránh tự mở tab trình duyệt và treo quy trình.')
      }
      lines.push('')
    }

    if (mobileRepos.length > 0) {
      const reversePortSet = new Set<number>()
      for (const repo of startupRepos) {
        if (inferRepoStartupOrder(repo) <= 1) {
          const port = extractPortFromUrl(repo.runtime?.healthUrl)
          if (port && port !== 80 && port !== 443) reversePortSet.add(port)
        }
        for (const p of repo.runtime?.mobile?.reversePorts ?? []) reversePortSet.add(p)
      }
      const reversePorts = [...reversePortSet].sort((a, b) => a - b)

      lines.push('#### Phase 4 — Nhánh Mobile (Auto-Boot Emulator → UI Driver → Vision Screenshot Audit)')
      lines.push('')
      if (hasFlutterRepo) {
        lines.push('**Phân tách 2 tầng bắt buộc cho Flutter:**')
        lines.push('- **Tầng 4A — Widget PNG Proof (bắt buộc cho mọi chỉnh sửa UI):** Render trực tiếp production widget nạp font thật (`Roboto` + `MaterialIcons`, tránh chữ ô vuông `Ahem`) bằng file test tạm cố định `test/__tmp_ui_proof_delete_me_test.dart` (chạy `flutter test --no-pub -r compact test/__tmp_ui_proof_delete_me_test.dart`), lưu ảnh ASCII vào `.ai/tasks/' + folderKey + '/screenshots/`, mở soi bằng Vision, sau đó **bắt buộc xóa `test/__tmp_ui_proof_delete_me_test.dart`** (kể cả khi fail) và kiểm lại `git status`.')
        lines.push('- **Tầng 4B — Emulator / Runtime Check:** Nếu bug/thay đổi chạm API, DI/Provider, state sync, navigation hoặc bàn phím ảo mà không chạy được trên máy ảo/API thật → **bắt buộc ghi `status: PARTIAL`**, tuyệt đối cấm dùng mỗi ảnh Widget test để kết luận `PASS`.')
        lines.push('')
      }
      lines.push(
        hasFlutterRepo
          ? 'Thực thi Tầng 4B sau khi các repo Backend (nếu có) đã sẵn sàng:'
          : 'Thực thi sau khi các repo Backend (nếu có) đã sẵn sàng:',
      )
      lines.push('')
      lines.push('**Bước 4.1 — Khởi chạy Emulator & Nối mạng Local:**')
      lines.push('- Kiểm tra `adb devices`. Nếu chưa có thiết bị ở trạng thái `device`, tự bật AVD ở chế độ nền và lưu `PID`:')
      for (const mRepo of mobileRepos) {
        const avd = mRepo.runtime?.mobile?.avdName?.trim() || '<AVD_NAME>'
        lines.push(`  - **${mRepo.repoName}:** \`Start-Process emulator -ArgumentList "-avd ${avd} -no-boot-anim" -PassThru\` → chờ \`adb wait-for-device\` và \`adb shell getprop sys.boot_completed\` trả về \`1\` (tối đa **${mRepo.runtime?.readyTimeoutSec ?? 90}s**).`)
      }
      if (reversePorts.length > 0) {
        lines.push(`- Mở cầu nối mạng về API local trên máy dev: ${reversePorts.map((port) => `\`adb reverse tcp:${port} tcp:${port}\``).join(' · ')}.`)
      } else {
        lines.push('- Nếu app gọi Backend chạy local, chạy `adb reverse tcp:<bePort> tcp:<bePort>` trước khi mở app.')
      }
      lines.push('')
      lines.push('**Bước 4.2 — Cài app, chạy luồng UI & bắt lỗi Runtime:**')
      for (const mRepo of mobileRepos) {
        const appId = mRepo.runtime?.mobile?.appId?.trim() || '<appId>'
        const tool = mRepo.runtime?.mobile?.uiTestTool ?? 'maestro'
        const toolHint =
          tool === 'integration_test'
            ? '`flutter test integration_test`'
            : tool === 'uiautomator'
              ? '`adb shell input` + `adb shell uiautomator dump`'
              : tool === 'none'
                ? 'thao tác trực tiếp qua `adb shell input`'
                : 'flow Maestro `.maestro/*.yaml` (nếu có `maestro`, fallback `flutter test integration_test` / `adb shell uiautomator dump`)'
        lines.push(`- **${mRepo.repoName}:** Khởi chạy bằng \`${mRepo.runtime?.startCmd || 'lệnh run android của repo'}\`; lọc \`adb logcat\` theo \`${appId}\` xác nhận **0 Fatal Exception**, **0 \`RenderFlex overflowed\` / \`FlutterError\`**, **0 \`RedBox\` / JS Exception**; chạy luồng UI thật bằng ${toolHint}.`)
      }
      lines.push('- Khi viết component/widget UI mới, bắt buộc gắn định danh kiểm thử ổn định (`Key`/`Semantics` cho Flutter, `testID` cho RN/Expo, `AutomationId` cho .NET MAUI, `contentDescription`/`id` cho Android Native).')
      lines.push('')
      lines.push('**Bước 4.3 — Chụp ảnh màn hình & Tự soi UI bằng Vision (Bắt buộc):**')
      lines.push(`- Chụp từng trạng thái chính (màn đầu, có dữ liệu, trạng thái rỗng/lỗi, khi mở bàn phím nếu có form) vào \`.ai/tasks/${folderKey}/screenshots/<ten-man>.png\`:`)
      lines.push('- **Quy tắc tên ảnh (khớp gallery parser):** chỉ dùng ASCII không dấu, không khoảng trắng, không thư mục con (`^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\\.(png|jpe?g|webp)$`, vd `01-before-error.png`, `02-after-fix.png`).')
      lines.push(`  \`adb exec-out screencap -p > .ai/tasks/${folderKey}/screenshots/01-initial.png\` (kèm \`adb shell uiautomator dump\` nếu nghi ngờ tràn/che khuất).`)
      lines.push(`- **Bắt buộc mở đọc trực tiếp từng file ảnh \`.png\` vừa chụp bằng khả năng Vision**, đối chiếu với ảnh thiết kế/lỗi trong \`.ai/tasks/${folderKey}/assets/\` và \`spec.md\`, kiểm tra: tràn chữ/khung, chồng phần tử, nút bị cắt hoặc bàn phím che, đè status/nav bar, lệch căn lề, sai màu hoặc thiếu trạng thái loading.`)
      lines.push('- Nếu phát hiện bất kỳ lỗi UI nào dù unit/widget test đã PASS → coi là **FAIL** → sửa layout → hot reload / rebuild → chụp ảnh mới & soi lại (tối đa **3 vòng**).')
      lines.push('')
      lines.push('**Bước 4.4 — Đính kèm ảnh vào `verification-report.md` & Dọn dẹp:**')
      lines.push('- Gắn đường dẫn ảnh tương đối (`![Màn hình X](./screenshots/01-man-x.png)`) kèm nhận xét từng màn hình trong `verification-report.md`.')
      lines.push('- Tắt sạch tiến trình Metro / Flutter runner / watcher do phiên này bật. **Giữ nguyên máy ảo nếu đã chạy sẵn từ trước; chỉ tắt emulator nếu chính phiên này tự khởi động lên.**')
      lines.push('')
    }
    lines.push('**Kiểm thử thật (không chỉ dựa vào mock):**')
    lines.push('- Gọi API thật (**1 Happy Path + tối thiểu 2 ca Negative / Edge Cases** như dữ liệu rỗng, sai kiểu, trùng lặp, bấm đúp).')
    lines.push('- Kiểm tra luồng UI thật (nếu có FE): xác nhận **0 `console.error`**, **0 uncaught `pageerror`**, **0 HTTP 4xx/5xx ngoài dự kiến**.')
    if (criteria.length > 0) {
      lines.push('- Xác minh từng dòng trong mục **Tiêu chí test bắt buộc** bên trên và ghi lại bằng chứng kết quả.')
    }
    lines.push('- **Vòng lặp tự sửa (tối đa 3 vòng):** Nếu bất kỳ kiểm tra nào lỗi → xác định nguyên nhân gốc → sửa code tận gốc (**cấm xóa test hoặc hạ điều kiện assert để ép pass**) → build lại → restart → kiểm lại từ **Phase 3**.')
    lines.push('- **Bắt buộc dọn tiến trình:** Trước khi kết thúc, tắt sạch toàn bộ `PID` nền đã khởi tạo trong phiên (`Stop-Process -Id <pid> -Force` / dọn process con).')
    lines.push('')

    if (profile === 'strict') {
      lines.push('### Self-Review Adversarial (Strict — bắt buộc trước Phase 5)')
      lines.push('')
      lines.push('Chạy `git diff` trên từng repo đã sửa và tự rà soát đối kháng:')
      lines.push('- Có làm hỏng luồng cũ (regression) hay đụng file ngoài phạm vi không?')
      lines.push('- Có lỗi timezone (`+0700` vs UTC), encoding tiếng Việt (UTF-8), hay thiếu null/undefined check không?')
      lines.push('- Có gọi trùng API khi re-render, thiếu cleanup event listener/timer/subscription, hay memory leak không?')
      lines.push('- Có lộ secret/token/PAT hoặc nuốt lỗi mà không thông báo rõ cho người dùng không?')
      lines.push('')
    }

    lines.push('### Phase 5 — Ghi Bằng chứng (`verification-report.md`) — No Proof = Not Done')
    lines.push('')
    lines.push(`Ghi kết quả chạy thật vào \`.ai/tasks/${folderKey}/verification-report.md\` theo đúng cấu trúc dưới đây (nếu không thể tự start vì thiếu môi trường/DB/VPN, phải đặt \`status: BLOCKED\` hoặc \`PARTIAL\` và ghi rõ lý do — **cấm báo PASS khống**):`)
    lines.push('')
    lines.push('```markdown')
    lines.push('---')
    lines.push('status: PASS # PASS | PARTIAL | BLOCKED')
    lines.push(`profile: ${profile}`)
    lines.push(`issueKey: ${input.issue.key}`)
    lines.push('updatedAt: <ISO-8601>')
    lines.push('---')
    lines.push('')
    lines.push(`# Verification Report — ${input.issue.key}`)
    lines.push('')
    lines.push('## Build & Unit Test')
    lines.push('| Repo | Build | Unit Test | Ghi chú |')
    lines.push('|------|-------|-----------|---------|')
    lines.push('| <repo> | PASS/FAIL | <pass>/<total> | |')
    lines.push('')
    lines.push('## Runtime Start & Healthcheck')
    lines.push('- `<repo>`: URL `<healthUrl>` · thời gian ready `<s`s · đã tắt PID nền: `[x]`')
    if (mobileRepos.length > 0) {
      lines.push('')
      lines.push('## Bằng chứng ảnh chụp màn hình (Mobile UI)')
      lines.push('- ![Màn hình đầu](./screenshots/01-initial.png) — `<nhận xét Vision: không tràn khung, không che bàn phím>`')
    }
    if (bugReproEnforced) {
      lines.push('')
      lines.push('## Reproduce First (Bug / Re-open)')
      lines.push('- Trước khi sửa: <bằng chứng tái hiện lỗi>')
      lines.push('- Sau khi sửa: <bằng chứng hết lỗi>')
    }
    lines.push('')
    lines.push('## Kịch bản đã test thật (API / UI / Edge Cases)')
    lines.push('- [x] Happy path: <request/flow & kết quả>')
    lines.push('- [x] Negative / Edge case 1: <kịch bản & kết quả>')
    lines.push('- [x] Negative / Edge case 2: <kịch bản & kết quả>')
    for (const line of criteria) {
      lines.push(`- [ ] ${line}`)
    }
    lines.push('')
    lines.push('## Bug đã tự phát hiện & tự sửa trong Phase 4')
    lines.push('- <Không phát hiện / liệt kê lỗi + vòng sửa>')
    lines.push('')
    lines.push('## Cần Dev test tay thêm')
    lines.push('- <Liệt kê nếu còn phần chưa tự verify được>')
    lines.push('```')
    lines.push('')
    lines.push(`**Đồng thời tạo / cập nhật thẻ di sản \`.ai/tasks/${folderKey}/handover.md\` (~60 dòng tối đa, tuyệt đối KHÔNG chứa token/secret):**`)
    lines.push('')
    lines.push('```markdown')
    lines.push('---')
    lines.push(`issueKey: ${input.issue.key}`)
    if (input.parent?.key) lines.push(`parentKey: ${input.parent.key}`)
    lines.push('status: verified # draft | active | verified')
    lines.push('touchedFiles: []')
    lines.push('apiEndpoints: []')
    lines.push('keywords: []')
    lines.push('---')
    lines.push('')
    lines.push(`# Handover — ${input.issue.key}`)
    lines.push('')
    lines.push('## Đã triển khai')
    lines.push('- <Tóm tắt ngắn gọn kết quả>')
    lines.push('')
    lines.push('## Contract đã chốt (API / DTO / Schema / UI Routes)')
    lines.push('- <Method, URL, payload/response chính hoặc route UI>')
    lines.push('')
    lines.push('## File trọng tâm')
    lines.push('- `<path/to/file>` — <vai trò>')
    lines.push('')
    lines.push('## Bẫy kỹ thuật & Quy tắc bất biến (Gotchas)')
    lines.push('- <Điều bắt buộc task sau không được phá>')
    lines.push('')
    lines.push('## Để lại cho task tiếp theo')
    lines.push('- <Việc còn mở / lưu ý kế thừa>')
    lines.push('```')
    lines.push('')

    const workflowEnabled =
      options.workflowPolicyEnabled ??
      (() => {
        try {
          return readWorkflowPolicy().enabled
        } catch {
          return false
        }
      })()

    if (workflowEnabled) {
      lines.push(
        `**Nếu Workspace đang bật Enterprise Workflow Policy, đồng thời sinh nháp \`.ai/tasks/${folderKey}/deployment-manifest.draft.json\` (JSON thuần, KHÔNG bọc markdown fence, tuyệt đối KHÔNG chứa token/secret):**`,
      )
      lines.push('')
      lines.push('```json')
      lines.push('{')
      lines.push('  "checklist": { "localBuildPass": true, "unitTestsPass": true, "selfTestedAc": true },')
      lines.push('  "dependencyOrder": ["<repo-be>", "<repo-fe>"],')
      lines.push('  "migration": { "hasMigration": false, "scripts": [], "rollbackSteps": "" },')
      lines.push('  "configChange": { "hasConfigChange": false, "keys": [], "note": "" },')
      lines.push('  "releaseNotesInternal": "<Tóm tắt kỹ thuật cho nhóm Dev/DevOps>",')
      lines.push('  "releaseNotesUser": "<Mô tả ngắn gọn giá trị nghiệp vụ nếu có>",')
      lines.push('  "rollbackPlan": "<Các bước hoàn tác an toàn nếu deploy lỗi>"')
      lines.push('}')
      lines.push('```')
      lines.push('')
    }

    lines.push('**Chốt vệ sinh Git trước khi commit (không tự `git push`):**')
    lines.push('- Chạy `git status --porcelain` xác nhận đã loại trừ `.ai/`, lockfile ngoài phạm vi và `test/__tmp_ui_proof_delete_me_test.dart`; chỉ stage tường minh các file code/test đã sửa và commit theo convention của repo (`AGENTS.md` / `git log -n 5 --oneline`).')
    lines.push('')
  }

  lines.push('## Figma')
  lines.push('')
  if (input.figmaUrls.length === 0) {
    lines.push('Không có link Figma. Không tải Figma.')
  } else {
    lines.push(...input.figmaUrls.map(bullet))
    lines.push('')
    lines.push('Chỉ tham chiếu URL. Không tải file Figma.')
  }
  lines.push('')
  lines.push('## Issue')
  lines.push('')
  lines.push(`- Key: ${input.issue.key}`)
  lines.push(`- Summary: ${safeSummary}`)
  if (input.parent?.key) lines.push(`- Parent / Epic: ${input.parent.key} — ${safeParentSummary}`)
  lines.push('')
  lines.push(formatTaskPackStamp())
  lines.push('')

  return {
    markdown: lines.join('\n'),
    profile,
    bugReproEnforced,
    secretsRedacted,
  }
}

export function renderKickoff(
  input: TaskPackInput,
  folderKey: string,
  defaultBaseBranch: string,
  options: RenderKickoffOptions = {},
): string {
  return buildKickoffPayload(input, folderKey, defaultBaseBranch, options).markdown
}

export async function generateTaskPack(input: TaskPackInput, io: TaskPackIo = {}): Promise<TaskPackResult> {
  const folderKey = safeKey(input.folderKey, 'folderKey')
  safeKey(input.issue.key, 'issue.key')
  if (input.parent?.key) safeKey(input.parent.key, 'parent.key')

  for (const repo of input.selectedRepos) {
    const known = getConfig().repos.some((entry) => entry.id === repo.repoId)
    if (!known) throw new ApiError(400, `Repo không có trong config: ${repo.repoId}`)
  }

  const baseBranch = getConfig().defaultBaseBranch
  const knowledgePaths = resolveKnowledgePaths(io.tasksRootOverride)
  const parentGroupKey = (input.parent?.key || '').trim().toUpperCase()
  const includeDossier = input.includeParentDossier !== false
  let dossierGroupKey: string | null = null
  let dossierPath: string | null = null
  if (includeDossier && parentGroupKey && /^[A-Z][A-Z0-9]+-\d+$/.test(parentGroupKey)) {
    const candidate = safeDossierPath(knowledgePaths.dossiersDir, parentGroupKey).filePath
    if (fs.existsSync(candidate)) {
      dossierGroupKey = parentGroupKey
      dossierPath = candidate
    }
  }

  const index = await ensureTaskGraphBootstrapped(io.tasksRootOverride).catch((err) => {
    if (err instanceof SchemaVersionTooNewError) throw err
    return {
      schemaVersion: 1 as const,
      workspaceRootHash: knowledgePaths.workspaceRootHash,
      updatedAt: new Date().toISOString(),
      entries: [],
    }
  })
  const allMatches = findRelatedAiTasks(
    {
      folderKey,
      issueKey: input.issue.key,
      parentKey: input.parent?.key ?? null,
      summary: input.issue.summary,
      description: input.issue.descriptionMarkdown,
      jiraLinks: input.issue.jiraLinks,
      components: input.issue.components,
      labels: input.issue.labels,
      devNoteBacklinks: io.devNoteBacklinks,
    },
    index.entries,
  )
  const selectedKeySet = new Set(
    (input.relatedFolderKeys ?? []).map((key) => key.trim().toUpperCase()).filter((key) => key && key !== folderKey),
  )
  const selectedMatches: RelatedTaskMatch[] = []
  for (const rawKey of selectedKeySet) {
    const existingMatch = allMatches.find((m) => m.entry.folderKey.toUpperCase() === rawKey)
    if (existingMatch) {
      selectedMatches.push(existingMatch)
      continue
    }
    const indexEntry = index.entries.find((e) => e.folderKey.toUpperCase() === rawKey)
    if (indexEntry) {
      selectedMatches.push({
        entry: indexEntry,
        score: 0,
        reasons: ['Đã chọn thủ công'],
        handoverPath: indexEntry.hasHandover ? `../${indexEntry.folderKey}/handover.md` : null,
        specPath: `../${indexEntry.folderKey}/spec.md`,
      })
    }
  }
  const otherMatches = allMatches.filter((m) => !selectedKeySet.has(m.entry.folderKey.toUpperCase()))
  const shouldEmitRelatedContext = selectedMatches.length > 0
  const relatedContextMarkdown = shouldEmitRelatedContext
    ? buildRelatedContextMarkdown({
        folderKey,
        selectedMatches,
        otherMatches,
        tasksRootOverride: io.tasksRootOverride,
        relatedNotes: io.relatedNotes,
        dossierGroupKey,
      })
    : null

  const specMarkdown =
    typeof input.specMarkdown === 'string'
      ? appendTaskPackStamp(input.specMarkdown)
      : renderSpec(input, folderKey)
  const kickoffBuild = buildKickoffPayload(input, folderKey, baseBranch, {
    hasRelatedContext: shouldEmitRelatedContext,
    dossierGroupKey,
    workflowPolicyEnabled: io.workflowPolicyEnabled,
  })
  const kickoffMarkdown = kickoffBuild.markdown
  const { dir } = packDir(folderKey, io.tasksRootOverride)
  const specPath = path.join(dir, 'spec.md')
  const kickoffPath = path.join(dir, 'kickoff-prompt.md')
  const relatedContextPath = path.join(dir, 'related-context.md')
  const assetsPath = path.join(dir, 'assets')

  if (input.dryRun) {
    return {
      folderKey,
      specPath: null,
      kickoffPath: null,
      assetsPath: null,
      specMarkdown,
      kickoffMarkdown,
      wrote: false,
      promptProfile: kickoffBuild.profile,
      bugReproEnforced: kickoffBuild.bugReproEnforced,
      secretsRedacted: kickoffBuild.secretsRedacted,
      relatedContextPath: null,
      relatedContextMarkdown,
      dossierPath,
    }
  }

  fs.mkdirSync(assetsPath, { recursive: true })
  const keep = path.join(assetsPath, '.gitkeep')
  if (!fs.existsSync(keep)) fs.writeFileSync(keep, '')

  const { jiraAssets, pastedAssets } = buildAssetPlan(input)
  const savedAssets: string[] = []
  const warnings: string[] = []
  const downloadJira = io.fetchJiraAttachmentBinary ?? fetchJiraAttachmentBinary

  for (const pasted of pastedAssets) {
    if (!pasted.dataBase64) continue
    const buffer = decodeImageDataUrl(pasted.dataBase64)
    const dest = path.join(assetsPath, pasted.safeFilename)
    fs.writeFileSync(dest, buffer)
    savedAssets.push(pasted.safeFilename)
  }

  for (const jiraAtt of jiraAssets) {
    try {
      const downloaded = await downloadJira(jiraAtt.id)
      const dest = path.join(assetsPath, jiraAtt.safeFilename)
      fs.writeFileSync(dest, downloaded.buffer)
      savedAssets.push(jiraAtt.safeFilename)
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Lỗi tải ảnh Jira'
      warnings.push(`Không tải được ảnh Jira #${jiraAtt.id} (${jiraAtt.originalName}): ${msg}`)
    }
  }

  fs.writeFileSync(specPath, specMarkdown, 'utf8')
  fs.writeFileSync(kickoffPath, kickoffMarkdown, 'utf8')
  let writtenRelatedPath: string | null = null
  if (relatedContextMarkdown) {
    await writeTextAtomic(relatedContextPath, relatedContextMarkdown)
    writtenRelatedPath = relatedContextPath
  }

  // Upsert local Task Knowledge Graph index atomically (best-effort)
  try {
    const upsertRes = await upsertTaskGraphEntry(
      {
        folderKey,
        issueKey: input.issue.key.toUpperCase(),
        summary: input.issue.summary || input.issue.key,
        issueType: input.issue.issueType || 'Task',
        parentKey: input.parent?.key?.toUpperCase(),
        jiraLinks: input.issue.jiraLinks,
        components: input.issue.components,
        labels: input.issue.labels,
        repos: input.selectedRepos.map((repo) => repo.repoId),
        keywords: extractTaskKeywords(`${input.issue.summary}\n${input.issue.descriptionMarkdown ?? ''}`),
        status: 'active',
        hasHandover: fs.existsSync(path.join(dir, 'handover.md')),
        hasVerification: fs.existsSync(path.join(dir, 'verification-report.md')),
        updatedAt: new Date().toISOString(),
      },
      io.tasksRootOverride,
    )
    if (!dossierPath && includeDossier && upsertRes.dossiersUpdated.length > 0 && parentGroupKey) {
      dossierPath = upsertRes.dossiersUpdated.find((p) => path.basename(p).toUpperCase().startsWith(parentGroupKey)) ?? null
    }
  } catch (err) {
    if (err instanceof SchemaVersionTooNewError) throw err
    // Không chặn việc xuất Task Pack nếu cập nhật index gặp lỗi I/O tạm
  }

  return {
    folderKey,
    specPath,
    kickoffPath,
    assetsPath,
    specMarkdown,
    kickoffMarkdown,
    wrote: true,
    savedAssets,
    warnings,
    promptProfile: kickoffBuild.profile,
    bugReproEnforced: kickoffBuild.bugReproEnforced,
    secretsRedacted: kickoffBuild.secretsRedacted,
    relatedContextPath: writtenRelatedPath,
    relatedContextMarkdown,
    dossierPath,
  }
}

export type BatchTaskPackRepoTemplate = {
  repoId: string
  baseBranch?: string
  useSharedParentBranch?: boolean
  sharedBranchName?: string
  branchType?: 'feature' | 'bugfix' | 'hotfix'
}

export type BatchTaskPackInput = {
  parentIssue: PackIssue
  subtasks: PackIssue[]
  confluenceDocs: Array<{ url: string; title?: string; markdown?: string; selected?: boolean }>
  figmaUrls: string[]
  selectedRepos: BatchTaskPackRepoTemplate[]
  extraNotes?: string
  promptProfile?: PromptProfile
  acceptanceCriteria?: string[]
  relatedFolderKeys?: string[]
  includeParentDossier?: boolean
}

export type BatchTaskPackItemResult = {
  issueKey: string
  folderKey: string
  ok: boolean
  specPath?: string | null
  kickoffPath?: string | null
  error?: string | null
}

export type BatchTaskPackResult = {
  parentKey: string
  total: number
  succeededCount: number
  failedCount: number
  results: BatchTaskPackItemResult[]
}

export async function generateBatchSubtaskTaskPacks(
  input: BatchTaskPackInput,
  io: TaskPackIo = {},
): Promise<BatchTaskPackResult> {
  const parentKey = safeKey(input.parentIssue.key, 'parentIssue.key')
  const results: BatchTaskPackItemResult[] = []

  for (const sub of input.subtasks) {
    let subKey = (sub.key || '').trim().toUpperCase()
    try {
      subKey = safeKey(sub.key, 'subtask.key')
      const slug = buildBranchSlug(sub.summary || subKey)
      const repos: PackRepo[] = input.selectedRepos.map((tpl) => {
        const prefix = `[${subKey}]`
        const branchType = tpl.branchType || (isBugLikeIssue(sub) ? 'bugfix' : 'feature')
        const branchName =
          tpl.useSharedParentBranch && tpl.sharedBranchName?.trim()
            ? tpl.sharedBranchName.trim()
            : `${branchType}/${subKey}-${slug}`
        return {
          repoId: tpl.repoId,
          branchName,
          commitPrefix: prefix,
          baseBranch: tpl.baseBranch?.trim() || undefined,
        }
      })

      const generated = await generateTaskPack(
        {
          issue: {
            ...sub,
            key: subKey,
          },
          parent: input.parentIssue,
          folderKey: subKey,
          confluenceDocs: input.confluenceDocs,
          figmaUrls: input.figmaUrls,
          selectedRepos: repos,
          extraNotes: input.extraNotes,
          promptProfile: input.promptProfile,
          acceptanceCriteria: input.acceptanceCriteria,
          relatedFolderKeys: input.relatedFolderKeys,
          includeParentDossier: input.includeParentDossier,
        },
        io,
      )
      results.push({
        issueKey: subKey,
        folderKey: generated.folderKey,
        ok: true,
        specPath: generated.specPath,
        kickoffPath: generated.kickoffPath,
      })
    } catch (error) {
      results.push({
        issueKey: subKey || sub.key,
        folderKey: subKey || sub.key,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const succeededCount = results.filter((r) => r.ok).length
  return {
    parentKey,
    total: results.length,
    succeededCount,
    failedCount: results.length - succeededCount,
    results,
  }
}

const MAX_VERIFICATION_REPORT_BYTES = 512 * 1024
const SAFE_SCREENSHOT_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(png|jpe?g|webp)$/i

const SCREENSHOT_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

export function assertSafeScreenshotFilename(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..') || trimmed.includes('\0')) {
    throw new ApiError(400, 'Tên file ảnh screenshot không hợp lệ')
  }
  if (!SAFE_SCREENSHOT_FILENAME_RE.test(trimmed)) {
    throw new ApiError(400, 'Chỉ hỗ trợ ảnh .png, .jpg, .jpeg, .webp trong screenshots/')
  }
  return trimmed
}

export function screenshotMimeForFilename(filename: string): string {
  const ext = path.extname(filename).toLowerCase()
  return SCREENSHOT_MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

export function buildVerificationAssetUrl(folderKey: string, filename: string): string {
  return `/api/task-pack/verification-asset?folderKey=${encodeURIComponent(folderKey)}&file=${encodeURIComponent(filename)}`
}

export function resolveVerificationScreenshotPath(
  folderKeyRaw: string,
  filenameRaw: string,
  rootOverride?: string,
): { folderKey: string; filename: string; filePath: string; mimeType: string } {
  const folderKey = safeKey(folderKeyRaw, 'folderKey')
  const filename = assertSafeScreenshotFilename(filenameRaw)
  const { dir } = packDir(folderKey, rootOverride)
  const screenshotsDir = path.resolve(dir, 'screenshots')
  const filePath = path.resolve(screenshotsDir, filename)
  const prefix = screenshotsDir.endsWith(path.sep) ? screenshotsDir : screenshotsDir + path.sep
  if (!filePath.toLowerCase().startsWith(prefix.toLowerCase())) {
    throw new ApiError(400, 'Đường dẫn ảnh screenshot đi ra ngoài thư mục cho phép')
  }
  return {
    folderKey,
    filename,
    filePath,
    mimeType: screenshotMimeForFilename(filename),
  }
}

export function extractScreenshotLabelsFromMarkdown(markdown: string): Map<string, string> {
  const labels = new Map<string, string>()
  const re = /!\[([^\]]*)\]\(\.\/screenshots\/([A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(?:png|jpe?g|webp))\)/gi
  for (const match of markdown.matchAll(re)) {
    const filename = match[2]
    if (!filename) continue
    const label = (match[1] ?? '').trim() || filename
    if (!labels.has(filename.toLowerCase())) labels.set(filename.toLowerCase(), label)
  }
  return labels
}

export function listVerificationScreenshots(
  folderKey: string,
  screenshotsDir: string,
  reportMarkdown = '',
): VerificationScreenshotItem[] {
  if (!fs.existsSync(screenshotsDir)) return []
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(screenshotsDir, { withFileTypes: true })
  } catch {
    return []
  }
  const labelMap = extractScreenshotLabelsFromMarkdown(reportMarkdown)
  return entries
    .filter((entry) => entry.isFile() && SAFE_SCREENSHOT_FILENAME_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 30)
    .map((filename) => ({
      filename,
      label: labelMap.get(filename.toLowerCase()) ?? filename,
      url: buildVerificationAssetUrl(folderKey, filename),
    }))
}

function emptyVerificationSections(): VerificationReportSections {
  return { build: false, test: false, runtime: false, edgeCases: false, bugsFixed: false }
}

/**
 * Parse nội dung `.ai/tasks/<folderKey>/verification-report.md` (thuần, bỏ qua code fence)
 * để UI hiển thị nhanh badge PASS/PARTIAL/BLOCKED, tiến độ `[x]/[total]` và các mục bằng chứng.
 */
export function parseVerificationReportMarkdown(
  rawMarkdown: string,
  folderKey: string,
  reportPath: string,
  updatedAt: string | null = null,
  runtimeSecrets: readonly string[] = collectRuntimeSecretsList(),
  screenshotsOverride?: VerificationScreenshotItem[],
): VerificationReportSummary {
  const normalized = rawMarkdown.replace(/\r\n/g, '\n')
  const safePreview = redactText(normalized, { runtimeSecrets, includeEmailsAndPaths: false })

  let status: VerificationReportStatus = 'UNKNOWN'
  const fmMatch = /^---\n([\s\S]*?)\n---/.exec(normalized)
  if (fmMatch) {
    const statusLine = /^\s*status\s*:\s*([A-Za-z_]+)/im.exec(fmMatch[1] ?? '')
    const token = (statusLine?.[1] ?? '').toUpperCase()
    if (token === 'PASS' || token === 'PARTIAL' || token === 'BLOCKED') {
      status = token
    }
  }
  if (status === 'UNKNOWN') {
    const bodyWithoutFm = fmMatch ? normalized.slice(fmMatch[0].length) : normalized
    const inlineMatch = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:status|trạng\s*thái)(?:\*\*)?\s*:\s*(?:\*\*|`|\s)*(PASS|PARTIAL|BLOCKED)\b/im.exec(
      bodyWithoutFm,
    )
    const token = (inlineMatch?.[1] ?? '').toUpperCase()
    if (token === 'PASS' || token === 'PARTIAL' || token === 'BLOCKED') {
      status = token
    }
  }

  let checkedCount = 0
  let totalChecks = 0
  let inFence = false
  const headings: string[] = []
  for (const line of normalized.split('\n')) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (/^\s*#{1,4}\s+/.test(line)) {
      headings.push(line.toLowerCase())
    }
    const cb = /^\s*[-*]\s+\[([ xX])\]\s+/.exec(line)
    if (cb) {
      totalChecks += 1
      if (cb[1]?.toLowerCase() === 'x') checkedCount += 1
    }
  }

  const allHeadings = headings.join('\n')
  const sections: VerificationReportSections = {
    build: /\bbuild\b/.test(allHeadings),
    test: /\b(?:unit\s*test|test)\b/.test(allHeadings),
    runtime: /\b(?:runtime|healthcheck|start)\b/.test(allHeadings),
    edgeCases: /\b(?:edge\s*case|kịch\s*bản|negative)\b/.test(allHeadings),
    bugsFixed: /\b(?:bug|tự\s*sửa|tự\s*phát\s*hiện|self-?fix)\b/.test(allHeadings),
  }

  const screenshots: VerificationScreenshotItem[] = screenshotsOverride
    ? screenshotsOverride
    : [...extractScreenshotLabelsFromMarkdown(normalized).entries()].map(([lowerName, label]) => ({
        filename: lowerName,
        label,
        url: buildVerificationAssetUrl(folderKey, lowerName),
      }))

  return {
    folderKey,
    exists: true,
    path: reportPath,
    status,
    updatedAt,
    checkedCount,
    totalChecks,
    sections,
    screenshots,
    previewMarkdown: safePreview,
    error: null,
  }
}

export function readVerificationReport(folderKeyRaw: string, io: TaskPackIo = {}): VerificationReportSummary {
  const folderKey = safeKey(folderKeyRaw, 'folderKey')
  const { dir } = packDir(folderKey, io.tasksRootOverride)
  const reportPath = path.join(dir, 'verification-report.md')
  const screenshotsDir = path.join(dir, 'screenshots')
  if (!fs.existsSync(reportPath)) {
    const screenshots = listVerificationScreenshots(folderKey, screenshotsDir)
    return {
      folderKey,
      exists: false,
      path: reportPath,
      status: null,
      updatedAt: null,
      checkedCount: 0,
      totalChecks: 0,
      sections: emptyVerificationSections(),
      screenshots,
      previewMarkdown: null,
      error: null,
    }
  }

  try {
    const stat = fs.statSync(reportPath)
    if (!stat.isFile()) {
      return {
        folderKey,
        exists: false,
        path: reportPath,
        status: null,
        updatedAt: null,
        checkedCount: 0,
        totalChecks: 0,
        sections: emptyVerificationSections(),
        screenshots: [],
        previewMarkdown: null,
        error: 'Đường dẫn verification-report.md không phải tệp hợp lệ',
      }
    }
    if (stat.size > MAX_VERIFICATION_REPORT_BYTES) {
      return {
        folderKey,
        exists: true,
        path: reportPath,
        status: 'UNKNOWN',
        updatedAt: stat.mtime.toISOString(),
        checkedCount: 0,
        totalChecks: 0,
        sections: emptyVerificationSections(),
        screenshots: listVerificationScreenshots(folderKey, screenshotsDir),
        previewMarkdown: null,
        error: 'File verification-report.md vượt quá giới hạn 512 KB',
      }
    }
    const raw = fs.readFileSync(reportPath, 'utf8')
    const screenshots = listVerificationScreenshots(folderKey, screenshotsDir, raw)
    return parseVerificationReportMarkdown(raw, folderKey, reportPath, stat.mtime.toISOString(), undefined, screenshots)
  } catch (error) {
    return {
      folderKey,
      exists: false,
      path: reportPath,
      status: null,
      updatedAt: null,
      checkedCount: 0,
      totalChecks: 0,
      sections: emptyVerificationSections(),
      screenshots: [],
      previewMarkdown: null,
      error: error instanceof Error ? error.message : 'Không đọc được verification-report.md',
    }
  }
}

export type AppendNoteToTaskPackInput = {
  folderKey: string
  targetFile?: 'spec.md' | 'kickoff-prompt.md'
  title: string
  body?: string
}

export type AppendNoteToTaskPackResult = {
  ok: true
  folderKey: string
  targetFile: 'spec.md' | 'kickoff-prompt.md'
  targetPath: string
  existed: boolean
  appendedMarkdown: string
  secretsRedacted: boolean
}

export async function appendNoteToTaskPack(
  input: AppendNoteToTaskPackInput,
  io: TaskPackIo = {},
): Promise<AppendNoteToTaskPackResult> {
  const folderKey = safeKey(input.folderKey, 'folderKey')
  const targetFile: 'spec.md' | 'kickoff-prompt.md' =
    input.targetFile === 'kickoff-prompt.md' ? 'kickoff-prompt.md' : 'spec.md'
  const rawTitle = input.title.trim()
  if (!rawTitle) throw new ApiError(400, 'Thiếu tiêu đề ghi chú để gắn vào Task Pack')

  const runtimeSecrets = collectRuntimeSecretsList()
  const safeTitle = redactText(rawTitle, { runtimeSecrets, includeEmailsAndPaths: false }).trim()
  const safeBody = redactText((input.body ?? '').trim(), {
    runtimeSecrets,
    includeEmailsAndPaths: false,
  })
  const secretsRedacted =
    safeTitle !== rawTitle || safeBody !== (input.body ?? '').trim()

  const blockLines = [`### ${safeTitle}`]
  if (safeBody) {
    blockLines.push('', safeBody)
  }
  const entryMarkdown = blockLines.join('\n')

  const { dir } = packDir(folderKey, io.tasksRootOverride)
  const targetPath = path.join(dir, targetFile)
  if (!fs.existsSync(targetPath)) {
    throw new ApiError(
      404,
      `Chưa tìm thấy ${targetFile} trong ${folderKey} — hãy xuất Task Pack trước hoặc thêm vào Ghi chú bổ sung.`,
    )
  }

  const existing = fs.readFileSync(targetPath, 'utf8').replace(/\r\n/g, '\n').trimEnd()
  const sectionHeader = '## Execution Notes (Local)'
  const nextContent = existing.includes(sectionHeader)
    ? `${existing}\n\n${entryMarkdown}\n`
    : `${existing}\n\n${sectionHeader}\n\n${entryMarkdown}\n`

  await writeTextAtomic(targetPath, nextContent)
  return {
    ok: true,
    folderKey,
    targetFile,
    targetPath,
    existed: true,
    appendedMarkdown: entryMarkdown,
    secretsRedacted,
  }
}

export type SaveBreakdownPromptResult = {
  ok: true
  folderKey: string
  issueKey: string
  promptPath: string
  resultPath: string
  agentCommand: string
  secretsRedacted: boolean
}

export type BreakdownAppliedRecord = {
  contentHash: string
  appliedAt: string
  createdKeys: string[]
}

export type BreakdownSyncState = {
  folderKey: string
  issueKey: string
  promptPath: string
  resultPath: string
  promptExists: boolean
  exists: boolean
  rawText: string | null
  updatedAt: string | null
  contentHash: string | null
  alreadyApplied: boolean
  appliedAt: string | null
  appliedKeys: string[]
  error: string | null
}

const MAX_BREAKDOWN_RESULT_BYTES = 512 * 1024

function breakdownPaths(folderKey: string, issueKey: string, rootOverride?: string) {
  const { dir } = packDir(folderKey, rootOverride)
  return {
    dir,
    promptPath: path.join(dir, `${issueKey}-breakdown-prompt.md`),
    resultPath: path.join(dir, `${issueKey}-breakdown-subtasks.json`),
    appliedPath: path.join(dir, `${issueKey}-breakdown-applied.json`),
  }
}

function sha256Text(content: string): string {
  return crypto.createHash('sha256').update(content.trim(), 'utf8').digest('hex')
}

function readAppliedRecords(appliedPath: string): BreakdownAppliedRecord[] {
  if (!fs.existsSync(appliedPath)) return []
  try {
    const raw = fs.readFileSync(appliedPath, 'utf8')
    const parsed = JSON.parse(raw) as { appliedHashes?: unknown }
    if (!Array.isArray(parsed?.appliedHashes)) return []
    return parsed.appliedHashes
      .filter((entry): entry is BreakdownAppliedRecord => {
        if (!entry || typeof entry !== 'object') return false
        const rec = entry as Record<string, unknown>
        return typeof rec.contentHash === 'string' && rec.contentHash.length > 0
      })
      .map((entry) => ({
        contentHash: entry.contentHash.toLowerCase(),
        appliedAt: typeof entry.appliedAt === 'string' ? entry.appliedAt : '',
        createdKeys: Array.isArray(entry.createdKeys)
          ? entry.createdKeys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
          : [],
      }))
  } catch {
    return []
  }
}

export function buildBreakdownAgentCommand(promptPath: string, resultPath: string): string {
  const cleanPrompt = promptPath.replace(/\\/g, '/')
  const cleanResult = resultPath.replace(/\\/g, '/')
  return `Đọc yêu cầu phân rã trong "${cleanPrompt}", quét codebase thực tế và ghi kết quả JSON Sub-task hợp lệ vào "${cleanResult}".`
}

export async function saveBreakdownPromptFile(
  input: { folderKey: string; issueKey?: string; promptMarkdown: string },
  io: TaskPackIo = {},
): Promise<SaveBreakdownPromptResult> {
  const folderKey = safeKey(input.folderKey, 'folderKey')
  const issueKey = safeKey(input.issueKey || folderKey, 'issueKey')
  const rawPrompt = input.promptMarkdown.trim()
  if (!rawPrompt) {
    throw new ApiError(400, 'Nội dung prompt phân rã US không được để trống')
  }
  const runtimeSecrets = collectRuntimeSecretsList()
  const safePrompt = redactText(rawPrompt, { runtimeSecrets, includeEmailsAndPaths: false })
  const secretsRedacted = safePrompt !== rawPrompt
  const { promptPath, resultPath } = breakdownPaths(folderKey, issueKey, io.tasksRootOverride)
  await writeTextAtomic(promptPath, `${formatTaskPackStamp()}\n\n${safePrompt}\n`)
  return {
    ok: true,
    folderKey,
    issueKey,
    promptPath,
    resultPath,
    agentCommand: buildBreakdownAgentCommand(promptPath, resultPath),
    secretsRedacted,
  }
}

export function readBreakdownSyncState(
  input: { folderKey: string; issueKey?: string },
  io: TaskPackIo = {},
): BreakdownSyncState {
  const folderKey = safeKey(input.folderKey, 'folderKey')
  const issueKey = safeKey(input.issueKey || folderKey, 'issueKey')
  const { promptPath, resultPath, appliedPath } = breakdownPaths(folderKey, issueKey, io.tasksRootOverride)
  const promptExists = fs.existsSync(promptPath)

  if (!fs.existsSync(resultPath)) {
    return {
      folderKey,
      issueKey,
      promptPath,
      resultPath,
      promptExists,
      exists: false,
      rawText: null,
      updatedAt: null,
      contentHash: null,
      alreadyApplied: false,
      appliedAt: null,
      appliedKeys: [],
      error: null,
    }
  }

  const isTransientFsError = (error: unknown): boolean => {
    const code = (error as { code?: unknown } | null)?.code
    return code === 'ENOENT' || code === 'EBUSY' || code === 'EPERM' || code === 'EACCES' || code === 'EAGAIN'
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(resultPath)
  } catch (error) {
    return {
      folderKey,
      issueKey,
      promptPath,
      resultPath,
      promptExists,
      exists: false,
      rawText: null,
      updatedAt: null,
      contentHash: null,
      alreadyApplied: false,
      appliedAt: null,
      appliedKeys: [],
      error: isTransientFsError(error)
        ? null
        : error instanceof Error
          ? error.message
          : 'Không đọc được thông tin file kết quả phân rã',
    }
  }

  if (!stat.isFile()) {
    return {
      folderKey,
      issueKey,
      promptPath,
      resultPath,
      promptExists,
      exists: false,
      rawText: null,
      updatedAt: null,
      contentHash: null,
      alreadyApplied: false,
      appliedAt: null,
      appliedKeys: [],
      error: 'Đường dẫn file kết quả không phải tệp hợp lệ',
    }
  }

  if (stat.size > MAX_BREAKDOWN_RESULT_BYTES) {
    return {
      folderKey,
      issueKey,
      promptPath,
      resultPath,
      promptExists,
      exists: true,
      rawText: null,
      updatedAt: stat.mtime.toISOString(),
      contentHash: null,
      alreadyApplied: false,
      appliedAt: null,
      appliedKeys: [],
      error: 'File kết quả JSON vượt quá giới hạn 512 KB',
    }
  }

  let rawText: string
  try {
    rawText = fs.readFileSync(resultPath, 'utf8')
  } catch (error) {
    return {
      folderKey,
      issueKey,
      promptPath,
      resultPath,
      promptExists,
      exists: false,
      rawText: null,
      updatedAt: null,
      contentHash: null,
      alreadyApplied: false,
      appliedAt: null,
      appliedKeys: [],
      error: isTransientFsError(error)
        ? null
        : error instanceof Error
          ? error.message
          : 'Không đọc được nội dung file kết quả phân rã',
    }
  }
  const trimmed = rawText.trim()
  const contentHash = trimmed ? sha256Text(trimmed) : null
  const appliedList = readAppliedRecords(appliedPath)
  const matchedApplied = contentHash ? appliedList.find((item) => item.contentHash === contentHash) ?? null : null

  return {
    folderKey,
    issueKey,
    promptPath,
    resultPath,
    promptExists,
    exists: true,
    rawText,
    updatedAt: stat.mtime.toISOString(),
    contentHash,
    alreadyApplied: Boolean(matchedApplied),
    appliedAt: matchedApplied?.appliedAt || null,
    appliedKeys: matchedApplied?.createdKeys ?? [],
    error: null,
  }
}

export async function markBreakdownSyncApplied(
  input: {
    folderKey: string
    issueKey?: string
    contentHash: string
    createdKeys: string[]
  },
  io: TaskPackIo = {},
): Promise<{ ok: true; folderKey: string; issueKey: string; contentHash: string; appliedAt: string; createdKeys: string[] }> {
  const folderKey = safeKey(input.folderKey, 'folderKey')
  const issueKey = safeKey(input.issueKey || folderKey, 'issueKey')
  const contentHash = input.contentHash.trim().toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(contentHash)) {
    throw new ApiError(400, 'contentHash không hợp lệ')
  }
  const createdKeys = [...new Set(input.createdKeys.map((k) => k.trim().toUpperCase()).filter(Boolean))]
  const { appliedPath } = breakdownPaths(folderKey, issueKey, io.tasksRootOverride)
  const appliedAt = new Date().toISOString()

  const existing = readAppliedRecords(appliedPath).filter((item) => item.contentHash !== contentHash)
  const nextList: BreakdownAppliedRecord[] = [
    { contentHash, appliedAt, createdKeys },
    ...existing,
  ].slice(0, 20)

  await writeTextAtomic(
    appliedPath,
    `${JSON.stringify({ issueKey, appliedHashes: nextList }, null, 2)}\n`,
  )

  return {
    ok: true,
    folderKey,
    issueKey,
    contentHash,
    appliedAt,
    createdKeys,
  }
}
