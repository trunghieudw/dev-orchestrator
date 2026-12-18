import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getConfig, normalizeIssueKey } from '../config'
import { getBuildInfo } from '../utils/build-info'
import { collectRuntimeSecretsList } from '../utils/diagnostics'
import { isValidBaseRef, resolveRepoBaseBranch } from '../utils/git-ref'
import { ApiError } from '../utils/http'
import { writeTextAtomic } from '../utils/json-file'
import { redactText } from '../utils/secret-guard'
import { fetchJiraAttachmentBinary } from './jira.service'

export type PackIssue = {
  key: string
  summary: string
  url?: string
  issueType?: string
  status?: string
  estimate?: string | null
  descriptionMarkdown?: string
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

export type TaskPackInput = {
  issue: PackIssue
  parent?: PackIssue | null
  folderKey: string
  confluenceDocs: Array<{ url: string; title?: string; markdown?: string; selected?: boolean }>
  figmaUrls: string[]
  selectedRepos: PackRepo[]
  extraNotes?: string
  pastedImages?: PastedPackImage[]
  jiraAttachments?: SelectedJiraAttachment[]
  specMarkdown?: string
  dryRun?: boolean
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
}

export type TaskPackIo = {
  tasksRootOverride?: string
  fetchJiraAttachmentBinary?: typeof fetchJiraAttachmentBinary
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

export function renderKickoff(input: TaskPackInput, folderKey: string, defaultBaseBranch: string): string {
  const config = getConfig()
  const repos = input.selectedRepos.map((item) => {
    const repo = config.repos.find((entry) => entry.id === item.repoId)
    const chosen = item.baseBranch?.trim()
    const repoBase = repo ? resolveRepoBaseBranch(repo, defaultBaseBranch) : defaultBaseBranch
    return {
      repoId: item.repoId,
      repoName: repo?.name ?? item.repoId,
      path: repo?.path ?? '',
      branchName: item.branchName.trim(),
      commitPrefix: item.commitPrefix.trim(),
      baseBranch: chosen && isValidBaseRef(chosen) ? chosen : repoBase,
    }
  })
  const distinctBases = [...new Set(repos.map((repo) => repo.baseBranch))]
  const baseBranch = distinctBases.length === 1 ? distinctBases[0]! : defaultBaseBranch
  const bothEnds = repos.some((repo) => repo.repoId === 'be') && repos.some((repo) => repo.repoId === 'admin' || repo.repoId === 'fe')

  const lines: string[] = []
  lines.push(`# Kickoff — ${folderKey}`)
  lines.push('')
  lines.push('Đọc SSOT và chỉ lập kế hoạch. **STOP trước khi viết code.**')
  lines.push('')
  lines.push('## SSOT')
  lines.push('')
  lines.push(`@.ai/tasks/${folderKey}/spec.md`)
  lines.push('')
  lines.push('Đường dẫn máy: `' + path.join(getConfig().aiTasksRoot, folderKey, 'spec.md') + '`')
  const { jiraAssets, pastedAssets } = buildAssetPlan(input)
  const totalImages = jiraAssets.length + pastedAssets.length
  if (totalImages > 0) {
    lines.push(`Hình ảnh tham chiếu (${totalImages} ảnh): \`.ai/tasks/${folderKey}/assets/\``)
  }
  lines.push('')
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
  lines.push('')
  lines.push('## Quy trình 4 phase')
  lines.push('')
  lines.push('### Phase 1 — Quét domain')
  lines.push('')
  lines.push('Đọc spec. Scan đúng repo đã chọn. Lập bảng cross-check spec và code (gap).')
  lines.push('')
  lines.push('### Phase 2 — Quyết định')
  lines.push('')
  lines.push('Chốt quyết định kỹ thuật (D1, D2, …) trong `plan.md`. Ghi rõ giả định.')
  lines.push('')
  lines.push('### Phase 3 — Kế hoạch triển khai')
  lines.push('')
  lines.push('Chia việc theo repo. Mỗi mốc commit đúng cú pháp `[<KEY>] - <mô tả ngắn>` với KEY của repo đó.')
  if (bothEnds) {
    lines.push('BE và FE tách nhánh và prefix commit. BE trước, FE sau.')
  }
  if (repos.some((repo) => repo.repoId === 'be' || /-be\b|\bbackend\b/i.test(repo.repoName))) {
    lines.push(
      `Khi hoàn tất API BE, có thể xuất thêm file Postman Collection v2.1 tại \`.ai/tasks/${folderKey}/api-tests/${input.issue.key}.postman_collection.json\` (dùng \`{{baseUrl}}\` và \`{{accessToken}}\`, không hardcode token) để nạp thẳng vào tab **API Test & Postman**.`,
    )
  }
  lines.push('')
  lines.push('### Phase 4 — Dừng để duyệt')
  lines.push('')
  lines.push(`Viết \`plan.md\` tại \`.ai/tasks/${folderKey}/plan.md\`.`)
  lines.push('')
  lines.push('**STOP. Không viết code sản phẩm, không commit, không push** cho đến khi plan được duyệt.')
  lines.push('')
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
  lines.push(`- Summary: ${input.issue.summary}`)
  if (input.parent?.key) lines.push(`- Parent / Epic: ${input.parent.key} — ${input.parent.summary || ''}`)
  lines.push('')
  lines.push(formatTaskPackStamp())
  lines.push('')
  return lines.join('\n')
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
  const specMarkdown =
    typeof input.specMarkdown === 'string'
      ? appendTaskPackStamp(input.specMarkdown)
      : renderSpec(input, folderKey)
  const kickoffMarkdown = renderKickoff(input, folderKey, baseBranch)
  const { dir } = packDir(folderKey, io.tasksRootOverride)
  const specPath = path.join(dir, 'spec.md')
  const kickoffPath = path.join(dir, 'kickoff-prompt.md')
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
