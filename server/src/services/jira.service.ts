import { getConfig, ISSUE_KEY_RE, normalizeIssueKey, type RepoRuntimeConfig } from '../config'
import { getRepoRuntime } from './repo-runtime-store'
import { mapPool } from '../utils/async-pool'
import { ApiError, axiosFailure, createPatClient } from '../utils/http'
import { collectRuntimeSecretsList } from '../utils/diagnostics'
import { redactText } from '../utils/secret-guard'
import { withActiveSubmission } from '../utils/active-submissions'
import { buildMyTasksJql } from '../utils/jql'
import { htmlToMarkdown } from '../utils/markdown'
import { buildBranchSlug } from '../utils/slugify'
import { jiraStartedLocalDate, localDateString } from '../utils/jira-time'
import {
  countRemainingWorkDays,
  groupWorklogsByLocalDate,
  isIsoDate,
  parseSprintValue,
  pickActiveSprint,
  sprintCalendarDate,
  type ParsedSprint,
  type WorklogDayGroup,
  type WorklogGroupInput,
} from '../utils/jira-sprint'
import { readDailyConfig } from './daily-config.service'
import { extractConfluencePageId, fetchPageAsMarkdown, type ConfluencePage } from './confluence.service'
import { inspectRepos, listRemoteBranches } from './git.service'
import { resolveRepoBaseBranch } from '../utils/git-ref'
import {
  formatMinutesForJira,
  isAlreadyAtHandoffStatus,
  resolvePostWorklogRule,
  shouldAutoSetEstimate,
  type PostWorklogRule,
} from '../utils/handoff-rules'
import { isDoneOrQaStatus, type AuditRange, type QaCommentInput } from '../utils/task-audit'
import {
  buildSubtaskCreateFields,
  extractSubtaskIssueTypes,
  formatJiraCreateError,
  inspectSubtaskCreateFields,
  isTimetrackingScreenError,
  jiraEstimateToSeconds,
  pickDefaultSubtaskIssueType,
  type BulkCreateSubtasksResult,
  type BulkSubtaskItemInput,
  type BulkSubtaskItemResult,
  type ExistingSubtaskSummary,
  type RawCreateMetaField,
  type RawJiraIssueTypeMeta,
  type SubtaskCreateMeta,
} from '../utils/us-breakdown'
import {
  buildMergedSubtaskDescription,
  buildMergedSubtaskSummary,
  buildSourceMergeComment,
  buildTargetMergeFields,
  pickCloseMergeTransition,
  pickRelateLinkTypeName,
  sumSubtaskOriginalEstimateSeconds,
  sumSubtaskOriginalEstimates,
  type MergeExistingSubtasksPreviewResponse,
  type MergeExistingSubtasksResult,
  type MergeSourceActionResult,
  type MergeSubtaskPreviewSource,
} from '../utils/merge-subtasks'
import { recordLocalMutation } from './jira-sync.service'

const SEARCH_FIELDS = [
  'summary',
  'status',
  'issuetype',
  'priority',
  'parent',
  'issuelinks',
  'components',
  'timetracking',
  'updated',
].join(',')

const ISSUE_FIELDS = `${SEARCH_FIELDS},description,attachment,subtasks,project`

type JiraAttachmentRaw = {
  id?: string | number
  filename?: string
  mimeType?: string
  size?: number
  content?: string
  thumbnail?: string
}

type JiraIssueRef = {
  key?: string
  fields?: {
    summary?: string
    issuetype?: { name?: string }
  }
}

type JiraLink = {
  type?: { name?: string; inward?: string; outward?: string }
  inwardIssue?: JiraIssueRef
  outwardIssue?: JiraIssueRef
}

type JiraSubtaskRaw = {
  key?: string
  fields?: {
    summary?: string
    status?: { name?: string; statusCategory?: { key?: string; name?: string } }
    issuetype?: { name?: string; subtask?: boolean }
  }
}

type JiraIssue = {
  key: string
  fields: {
    summary?: string
    description?: string | null
    updated?: string
    project?: { key?: string; name?: string }
    status?: { name?: string; statusCategory?: { key?: string; name?: string } }
    issuetype?: { name?: string; subtask?: boolean }
    priority?: { name?: string } | null
    parent?: { key?: string; fields?: { summary?: string; issuetype?: { name?: string } } }
    issuelinks?: JiraLink[]
    components?: Array<{ name?: string }>
    labels?: string[]
    timetracking?: {
      originalEstimate?: string
      remainingEstimate?: string
      originalEstimateSeconds?: number
      timeSpentSeconds?: number
    }
    worklog?: { total?: number }
    attachment?: JiraAttachmentRaw[]
    subtasks?: JiraSubtaskRaw[]
  }
  renderedFields?: { description?: string }
}

type RemoteLink = {
  object?: { url?: string; title?: string }
  url?: string
}

export type TaskSummary = {
  key: string
  summary: string
  status: string
  statusCategory: string | null
  issueType: string
  subtask: boolean
  priority: string | null
  parentKey: string | null
  parentSummary: string | null
  estimate: string | null
  updated: string | null
  components: string[]
  url: string
}

export type TaskAttachment = {
  id: string
  filename: string
  mimeType: string
  size: number
  contentUrl: string
  thumbnailUrl: string
}

export type TaskIssueLink = {
  type: string
  key: string
}

export type TaskContext = {
  issue: TaskSummary & {
    descriptionMarkdown: string
    attachments: TaskAttachment[]
    labels?: string[]
    jiraLinks?: TaskIssueLink[]
  }
  parent: (TaskSummary & { descriptionMarkdown: string; attachments: TaskAttachment[] }) | null
  subtasks: ExistingSubtaskSummary[]
  folderKey: string
  branchType: 'feature' | 'bugfix'
  suggestedBranch: string
  suggestedRepos: Array<{
    id: string
    name: string
    path: string
    selected: boolean
    branchName: string
    commitPrefix: string
    dirty: boolean
    dirtyFiles: string[]
    currentBranch: string | null
    exists: boolean
    /** Nhánh gốc mặc định của repo (nhánh riêng hoặc `defaultBaseBranch`). */
    baseBranch: string
    /** Nhánh `origin/*` đã có trên máy, để chọn nhánh gốc khi checkout. */
    remoteBranches: string[]
    /** Cấu hình Build/Test/Start tùy chọn cho AI Prompt. */
    runtime?: RepoRuntimeConfig
  }>
  confluencePages: Array<{
    url: string
    pageId: string | null
    title: string | null
    markdown: string | null
    spaceKey: string | null
    error: string | null
  }>
  figmaUrls: string[]
  warnings: string[]
}

function jiraClient() {
  const config = getConfig()
  if (!config.jiraPat) {
    throw new ApiError(
      503,
      'Thiếu JIRA_PAT',
      'Tạo file .env từ .env.example và dán Personal Access Token của Jira Data Center.',
    )
  }
  return createPatClient(config.jiraBaseUrl, config.jiraPat, config.allowSelfSignedSsl)
}

function issueUrl(key: string): string {
  return `${getConfig().jiraBaseUrl}/browse/${key}`
}

function estimateOf(issue: JiraIssue): string | null {
  return issue.fields.timetracking?.originalEstimate || issue.fields.timetracking?.remainingEstimate || null
}

function extractExistingSubtasks(
  rawList: JiraSubtaskRaw[] | undefined,
  makeUrl: (key: string) => string = issueUrl,
): ExistingSubtaskSummary[] {
  const out: ExistingSubtaskSummary[] = []
  const seen = new Set<string>()
  for (const item of rawList ?? []) {
    const key = (item.key ?? '').trim().toUpperCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({
      key,
      summary: (item.fields?.summary ?? '').trim(),
      status: (item.fields?.status?.name ?? '').trim(),
      statusCategory: item.fields?.status?.statusCategory?.key ?? null,
      issueType: (item.fields?.issuetype?.name ?? 'Sub-task').trim() || 'Sub-task',
      url: makeUrl(key),
    })
  }
  return out
}

function toSummary(issue: JiraIssue): TaskSummary {
  return {
    key: issue.key,
    summary: issue.fields.summary ?? '',
    status: issue.fields.status?.name ?? '',
    statusCategory: issue.fields.status?.statusCategory?.key ?? null,
    issueType: issue.fields.issuetype?.name ?? '',
    subtask: Boolean(issue.fields.issuetype?.subtask),
    priority: issue.fields.priority?.name ?? null,
    parentKey: issue.fields.parent?.key ?? null,
    parentSummary: issue.fields.parent?.fields?.summary ?? null,
    estimate: estimateOf(issue),
    updated: issue.fields.updated ?? null,
    components: (issue.fields.components ?? []).map((item) => item.name ?? '').filter(Boolean),
    url: issueUrl(issue.key),
  }
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i

function isImageAttachment(att: JiraAttachmentRaw): boolean {
  const mime = (att.mimeType ?? '').trim().toLowerCase()
  if (mime.startsWith('image/')) return true
  const name = (att.filename ?? '').trim()
  return IMAGE_EXT_RE.test(name)
}

function extractImageAttachments(rawList: JiraAttachmentRaw[] | undefined): TaskAttachment[] {
  const out: TaskAttachment[] = []
  const seen = new Set<string>()
  for (const item of rawList ?? []) {
    const id = item.id == null ? '' : String(item.id).trim()
    if (!/^\d+$/.test(id) || seen.has(id)) continue
    if (!isImageAttachment(item)) continue
    seen.add(id)
    const filename = (item.filename ?? `attachment-${id}.png`).trim() || `attachment-${id}.png`
    const mimeType = (item.mimeType ?? 'image/png').trim() || 'image/png'
    const size = typeof item.size === 'number' && Number.isFinite(item.size) ? Math.max(0, Math.round(item.size)) : 0
    const contentUrl = `/api/jira/attachments/${id}/content`
    const thumbnailUrl = item.thumbnail ? `/api/jira/attachments/${id}/content?thumb=1` : contentUrl
    out.push({ id, filename, mimeType, size, contentUrl, thumbnailUrl })
  }
  return out
}

function rewriteJiraAttachmentImgHtml(html: string): string {
  return html.replace(
    /(<img\b[^>]*?\bsrc=["'])(?:https?:\/\/[^"'/]+)?\/secure\/(?:attachment|thumbnail)\/(\d+)\/[^"']+(['"][^>]*>)/gi,
    '$1/api/jira/attachments/$2/content$3',
  )
}

function descriptionMarkdown(issue: JiraIssue): string {
  const rendered = issue.renderedFields?.description
  if (rendered && rendered.trim()) {
    const md = htmlToMarkdown(rewriteJiraAttachmentImgHtml(rendered))
    if (md.trim()) return md
  }
  const raw = issue.fields.description
  return raw && raw.trim() ? raw.trim() : ''
}

function collectUrls(blobs: string[]): string[] {
  const found = new Set<string>()
  const re = /https?:\/\/[^\s<>"'|)\]]+/gi
  for (const blob of blobs) {
    for (const match of blob.matchAll(re)) {
      const cleaned = match[0].replace(/[.,;:]+$/g, '')
      found.add(cleaned)
    }
  }
  return [...found]
}

function isConfluenceUrl(url: string): boolean {
  try {
    const host = new URL(url).host.toLowerCase()
    const expected = new URL(getConfig().confluenceBaseUrl).host.toLowerCase()
    return host === expected
  } catch {
    return false
  }
}

function isFigmaUrl(url: string): boolean {
  return /https?:\/\/(?:www\.)?figma\.com\/(?:design|file)\//i.test(url)
}

function epicKeyFromLinks(issueKey: string, links: JiraLink[] | undefined): string | null {
  for (const link of links ?? []) {
    const blob = `${link.type?.name ?? ''} ${link.type?.inward ?? ''} ${link.type?.outward ?? ''}`
    if (!/epic/i.test(blob)) continue
    const others = [link.outwardIssue, link.inwardIssue].filter((item): item is JiraIssueRef => Boolean(item?.key))
    const epic = others.find((item) => item.key !== issueKey && /epic/i.test(item.fields?.issuetype?.name ?? ''))
    const fallback = others.find((item) => item.key && item.key !== issueKey)
    const chosen = epic ?? fallback
    if (chosen?.key) return chosen.key
  }
  return null
}

function dedupeKey(urls: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const url of urls) {
    const pageId = extractConfluencePageId(url)
    const key = pageId ? `id:${pageId}` : url
    if (seen.has(key)) continue
    seen.add(key)
    out.push(url)
  }
  return out
}

async function getIssue(key: string): Promise<JiraIssue> {
  const res = await jiraClient().get<JiraIssue>(`/rest/api/2/issue/${encodeURIComponent(key)}`, {
    params: { fields: ISSUE_FIELDS, expand: 'renderedFields' },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  return res.data
}

async function getRemoteLinks(key: string): Promise<{ links: RemoteLink[]; missing: boolean }> {
  const res = await jiraClient().get<RemoteLink[]>(`/rest/api/2/issue/${encodeURIComponent(key)}/remotelink`)
  if (res.status === 404) return { links: [], missing: true }
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  return { links: Array.isArray(res.data) ? res.data : [], missing: false }
}

function remoteUrls(links: RemoteLink[]): string[] {
  return links.map((link) => link.object?.url || link.url || '').filter(Boolean)
}

export function resolveFolderKey(
  issueKey: string,
  parent: { key: string; issueType: string } | null,
  viaEpicLink = false,
): string {
  if (!parent || parent.key === issueKey) return issueKey
  if (viaEpicLink || /epic/i.test(parent.issueType)) return parent.key
  return issueKey
}

export type JiraSelfInfo = {
  displayName: string
  name: string | null
  emailAddress: string | null
}

export async function probeJiraPat(options: {
  baseUrl: string
  pat: string
  allowSelfSignedSsl: boolean
}): Promise<JiraSelfInfo> {
  const cleanUrl = options.baseUrl.trim().replace(/\/+$/, '')
  const cleanPat = options.pat.trim()
  if (!cleanUrl) throw new ApiError(400, 'Thiếu Jira Base URL')
  if (!cleanPat) throw new ApiError(400, 'Thiếu JIRA_PAT')

  let res
  try {
    res = await createPatClient(cleanUrl, cleanPat, options.allowSelfSignedSsl).get<{
      displayName?: string
      name?: string
      emailAddress?: string
    }>('/rest/api/2/myself')
  } catch (error) {
    const err = error as { code?: string; response?: { status?: number; data?: unknown }; message?: string }
    throw axiosFailure(err.response?.status ?? 502, err.response?.data ?? err.message ?? 'Không kết nối được Jira', err.code, [cleanPat])
  }

  if (res.status >= 400) throw axiosFailure(res.status, res.data, undefined, [cleanPat])
  if (typeof res.data === 'string' && /<html|<!doctype/i.test(res.data)) {
    throw new ApiError(502, 'Jira trả về trang HTML đăng nhập thay vì JSON — kiểm tra lại URL hoặc PAT')
  }
  if (!res.data || typeof res.data !== 'object') {
    throw new ApiError(502, 'Phản hồi từ Jira không hợp lệ')
  }
  if (!res.data.name && !res.data.displayName && !res.data.emailAddress) {
    throw new ApiError(502, 'Jira không trả về thông tin người dùng hợp lệ')
  }
  return {
    displayName: res.data.displayName || res.data.name || 'Jira',
    name: res.data.name ?? null,
    emailAddress: res.data.emailAddress ?? null,
  }
}

export async function testConnection(): Promise<JiraSelfInfo> {
  const config = getConfig()
  if (!config.jiraPat) {
    throw new ApiError(
      503,
      'Thiếu JIRA_PAT',
      'Thiết lập JIRA_PAT trong Cài đặt kết nối hoặc file .env.',
    )
  }
  return probeJiraPat({
    baseUrl: config.jiraBaseUrl,
    pat: config.jiraPat,
    allowSelfSignedSsl: config.allowSelfSignedSsl,
  })
}

export async function getMyTasks(query?: { key?: string; text?: string }): Promise<{ issues: TaskSummary[]; total: number; jql: string }> {
  if (query?.key) {
    const key = normalizeIssueKey(query.key)
    const issue = await getIssue(key)
    return { issues: [toSummary(issue)], total: 1, jql: `key = ${key}` }
  }

  const jql = buildMyTasksJql(query?.text)
  const res = await jiraClient().get<{ issues?: JiraIssue[]; total?: number }>('/rest/api/2/search', {
    params: { jql, fields: SEARCH_FIELDS, maxResults: 50 },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  const issues = (res.data.issues ?? []).map(toSummary)
  return { issues, total: res.data.total ?? issues.length, jql }
}

export async function getTaskContext(rawKey: string): Promise<TaskContext> {
  const key = normalizeIssueKey(rawKey)
  const warnings: string[] = []
  const issue = await getIssue(key)
  const remote = await getRemoteLinks(key)
  if (remote.missing || remote.links.length === 0) {
    warnings.push(`Không có remote link trên ${key}.`)
  }

  const epicFromLinks = epicKeyFromLinks(key, issue.fields.issuelinks)
  const parentKey = issue.fields.parent?.key || epicFromLinks
  let parentIssue: JiraIssue | null = null
  let parentRemote: RemoteLink[] = []

  if (parentKey && parentKey !== key) {
    try {
      parentIssue = await getIssue(parentKey)
      const parentLinks = await getRemoteLinks(parentKey)
      parentRemote = parentLinks.links
      if (parentLinks.missing || parentLinks.links.length === 0) {
        warnings.push(`Không có remote link trên parent ${parentKey}.`)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không tải được issue cha'
      warnings.push(`Không crawl được parent ${parentKey}: ${message}`)
    }
  }

  const blobs = [
    issue.fields.description ?? '',
    issue.renderedFields?.description ?? '',
    ...remoteUrls(remote.links),
    parentIssue?.fields.description ?? '',
    parentIssue?.renderedFields?.description ?? '',
    ...remoteUrls(parentRemote),
  ]
  const urls = collectUrls(blobs)
  const confluenceUrls = dedupeKey(urls.filter(isConfluenceUrl))
  const figmaUrls = [...new Set(urls.filter(isFigmaUrl))]

  if (confluenceUrls.length === 0) {
    warnings.push('Không tìm thấy URL Confluence trong mô tả hoặc remote link.')
  }

  const confluencePages: TaskContext['confluencePages'] = []
  for (const url of confluenceUrls) {
    try {
      const page: ConfluencePage = await fetchPageAsMarkdown(url)
      confluencePages.push({
        url: page.url,
        pageId: page.pageId,
        title: page.title,
        markdown: page.markdown,
        spaceKey: page.spaceKey,
        error: null,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Lỗi không xác định'
      warnings.push(`Không tải được trang Confluence ${url}: ${message}`)
      confluencePages.push({
        url,
        pageId: extractConfluencePageId(url),
        title: null,
        markdown: null,
        spaceKey: null,
        error: message,
      })
    }
  }

  const summary = toSummary(issue)
  const parentSummary = parentIssue ? toSummary(parentIssue) : null
  const branchType: 'feature' | 'bugfix' = /bug/i.test(summary.issueType) ? 'bugfix' : 'feature'
  const slug = buildBranchSlug(summary.summary, { issueKey: summary.key }) || 'task'
  const suggestedBranch = `${branchType}/${summary.key}-${slug}`
  const viaEpicLink = Boolean(epicFromLinks && parentSummary?.key === epicFromLinks)
  const folderKey = resolveFolderKey(
    summary.key,
    parentSummary ? { key: parentSummary.key, issueType: parentSummary.issueType } : null,
    viaEpicLink,
  )

  const inspected = await inspectRepos()
  const config = getConfig()
  const remoteBranchLists = await Promise.all(config.repos.map((repo) => listRemoteBranches(repo.path).catch(() => [])))
  const suggestedRepos = config.repos.map((repo, index) => {
    const selected = repo.matchKeywords.some((keyword) => summary.summary.includes(keyword))
    const git = inspected.find((item) => item.id === repo.id)
    return {
      id: repo.id,
      name: repo.name,
      path: repo.path,
      selected,
      branchName: suggestedBranch,
      commitPrefix: `[${summary.key}]`,
      dirty: Boolean(git?.dirty),
      dirtyFiles: git?.dirtyFiles ?? [],
      currentBranch: git?.branch ?? null,
      exists: Boolean(git?.exists),
      baseBranch: resolveRepoBaseBranch(repo, config.defaultBaseBranch),
      remoteBranches: remoteBranchLists[index] ?? [],
      runtime: getRepoRuntime(repo.id),
    }
  })

  const jiraLinks: TaskIssueLink[] = []
  const seenLinkKey = new Set<string>()
  for (const link of issue.fields.issuelinks ?? []) {
    const targetKey = (link.outwardIssue?.key || link.inwardIssue?.key || '').trim().toUpperCase()
    if (!targetKey || targetKey === key || seenLinkKey.has(targetKey)) continue
    seenLinkKey.add(targetKey)
    const label = link.outwardIssue
      ? (link.type?.outward || link.type?.name || 'relates to')
      : (link.type?.inward || link.type?.name || 'relates to')
    jiraLinks.push({ type: label, key: targetKey })
  }

  return {
    issue: {
      ...summary,
      descriptionMarkdown: descriptionMarkdown(issue),
      attachments: extractImageAttachments(issue.fields.attachment),
      labels: issue.fields.labels ?? [],
      jiraLinks,
    },
    parent: parentSummary
      ? {
          ...parentSummary,
          descriptionMarkdown: parentIssue ? descriptionMarkdown(parentIssue) : '',
          attachments: extractImageAttachments(parentIssue?.fields.attachment),
        }
      : null,
    subtasks: extractExistingSubtasks(issue.fields.subtasks),
    folderKey,
    branchType,
    suggestedBranch,
    suggestedRepos,
    confluencePages,
    figmaUrls,
    warnings,
  }
}

const SAFE_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/svg+xml',
])

function inferMimeFromFilename(filename: string): string {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  return 'image/png'
}

export async function fetchJiraAttachmentBinary(
  rawId: string,
  options?: { thumbnail?: boolean },
): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
  const id = rawId.trim()
  if (!/^\d+$/.test(id)) {
    throw new ApiError(400, 'attachmentId không hợp lệ')
  }
  const config = getConfig()
  const client = jiraClient()
  const metaRes = await client.get<JiraAttachmentRaw>(`/rest/api/2/attachment/${encodeURIComponent(id)}`)
  if (metaRes.status >= 400) throw axiosFailure(metaRes.status, metaRes.data)
  const meta = metaRes.data ?? {}
  if (!isImageAttachment(meta)) {
    throw new ApiError(415, 'Chỉ hỗ trợ tải xem trước file hình ảnh đính kèm trên Jira')
  }

  const targetUrl = (options?.thumbnail && meta.thumbnail ? meta.thumbnail : meta.content ?? '').trim()
  if (!targetUrl) {
    throw new ApiError(404, 'Không tìm thấy URL nội dung của attachment Jira')
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(targetUrl, config.jiraBaseUrl)
  } catch {
    throw new ApiError(400, 'URL attachment Jira không hợp lệ')
  }
  const expectedHost = new URL(config.jiraBaseUrl).host.toLowerCase()
  if (parsedUrl.host.toLowerCase() !== expectedHost) {
    throw new ApiError(403, 'URL attachment không thuộc máy chủ Jira được cấu hình')
  }

  const binRes = await client.get<ArrayBuffer>(parsedUrl.toString(), {
    responseType: 'arraybuffer',
    maxContentLength: 20 * 1024 * 1024,
  })
  if (binRes.status >= 400) throw axiosFailure(binRes.status, binRes.data)

  const filename = (meta.filename ?? `jira-${id}.png`).trim() || `jira-${id}.png`
  const rawMime = (meta.mimeType ?? '').trim().toLowerCase()
  const contentType = SAFE_IMAGE_MIMES.has(rawMime) ? rawMime : inferMimeFromFilename(filename)

  return {
    buffer: Buffer.from(binRes.data),
    contentType,
    filename,
  }
}

export type TimeTracking = {
  originalEstimate: string | null
  remainingEstimate: string | null
  timeSpent: string | null
  originalEstimateSeconds: number | null
  remainingEstimateSeconds: number | null
  timeSpentSeconds: number | null
}

export type WorklogAuthor = {
  name: string | null
  key: string | null
  displayName: string | null
  emailAddress: string | null
  accountId: string | null
}

export type WorklogEntry = {
  id: string
  author: WorklogAuthor
  started: string | null
  created: string | null
  updated: string | null
  timeSpent: string | null
  timeSpentSeconds: number
  comment: string
}

export type JiraTransition = {
  id: string
  name: string
  toName: string | null
  toCategory?: 'todo' | 'inprogress' | 'done' | 'unknown'
}

export type IssueHandoffMeta = {
  issueType: string | null
  subtask: boolean
  statusName: string | null
  statusCategory?: 'todo' | 'inprogress' | 'done' | 'unknown'
  originalEstimateSeconds: number | null
  reporter: WorklogAuthor | null
  assignee?: WorklogAuthor | null
}

export type AssigneeTargetInput = {
  name?: string | null
  accountId?: string | null
  displayName?: string | null
}

export type AddWorklogPayload = {
  timeSpentSeconds: number
  started: string
  comment?: string
  adjustEstimate: 'auto' | 'leave' | 'new'
  newEstimate?: string
}

type JiraUserJson = {
  name?: string
  key?: string
  displayName?: string
  emailAddress?: string
  accountId?: string
}

type JiraWorklogJson = {
  id?: string | number
  author?: JiraUserJson
  started?: string
  created?: string
  updated?: string
  timeSpent?: string
  timeSpentSeconds?: number
  comment?: unknown
}

type JiraWorklogPage = {
  startAt?: number
  maxResults?: number
  total?: number
  worklogs?: JiraWorklogJson[]
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function nullableSeconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function commentText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((item) => commentText(item)).filter(Boolean).join('')
  if (value && typeof value === 'object') {
    const record = value as { text?: unknown; body?: unknown; content?: unknown }
    if (typeof record.text === 'string') return record.text
    if (typeof record.body === 'string') return record.body
    if (record.body != null) return commentText(record.body)
    if (record.content != null) return commentText(record.content)
  }
  return ''
}

function mapAuthor(author: JiraUserJson | undefined): WorklogAuthor {
  return {
    name: author?.name ?? null,
    key: author?.key ?? null,
    displayName: author?.displayName ?? null,
    emailAddress: author?.emailAddress ?? null,
    accountId: author?.accountId ?? null,
  }
}

function mapWorklog(entry: JiraWorklogJson): WorklogEntry {
  return {
    id: entry.id == null ? '' : String(entry.id),
    author: mapAuthor(entry.author),
    started: entry.started ?? null,
    created: entry.created ?? null,
    updated: entry.updated ?? null,
    timeSpent: entry.timeSpent ?? null,
    timeSpentSeconds: typeof entry.timeSpentSeconds === 'number' ? entry.timeSpentSeconds : 0,
    comment: commentText(entry.comment),
  }
}

type IssueHandoffFields = {
  timetracking?: Record<string, unknown>
  issuetype?: { name?: string; subtask?: boolean }
  status?: { name?: string; statusCategory?: { key?: string } }
  reporter?: JiraUserJson | null
  assignee?: JiraUserJson | null
}

function mapHandoffMeta(fields: IssueHandoffFields | undefined): IssueHandoffMeta {
  const tracking = fields?.timetracking ?? {}
  const reporter = fields?.reporter
  const assignee = fields?.assignee
  return {
    issueType: nullableText(fields?.issuetype?.name),
    subtask: Boolean(fields?.issuetype?.subtask),
    statusName: nullableText(fields?.status?.name),
    statusCategory: mapTransitionCategory(fields?.status?.statusCategory?.key),
    originalEstimateSeconds: nullableSeconds(tracking.originalEstimateSeconds),
    reporter: reporter
      ? {
          name: nullableText(reporter.name),
          key: nullableText(reporter.key),
          displayName: nullableText(reporter.displayName),
          emailAddress: nullableText(reporter.emailAddress),
          accountId: nullableText(reporter.accountId),
        }
      : null,
    assignee: assignee
      ? {
          name: nullableText(assignee.name),
          key: nullableText(assignee.key),
          displayName: nullableText(assignee.displayName),
          emailAddress: nullableText(assignee.emailAddress),
          accountId: nullableText(assignee.accountId),
        }
      : null,
  }
}

export async function getWorklogs(
  rawKey: string,
): Promise<{ timetracking: TimeTracking; worklogs: WorklogEntry[]; issueMeta: IssueHandoffMeta }> {
  const key = normalizeIssueKey(rawKey)
  const client = jiraClient()
  const [issueRes, worklogs] = await Promise.all([
    client.get<{ fields?: IssueHandoffFields }>(`/rest/api/2/issue/${encodeURIComponent(key)}`, {
      params: { fields: 'timetracking,issuetype,status,reporter,assignee' },
    }),
    fetchAllWorklogs(key),
  ])
  if (issueRes.status >= 400) throw axiosFailure(issueRes.status, issueRes.data)
  const tracking = issueRes.data.fields?.timetracking ?? {}
  return {
    timetracking: {
      originalEstimate: nullableText(tracking.originalEstimate),
      remainingEstimate: nullableText(tracking.remainingEstimate),
      timeSpent: nullableText(tracking.timeSpent),
      originalEstimateSeconds: nullableSeconds(tracking.originalEstimateSeconds),
      remainingEstimateSeconds: nullableSeconds(tracking.remainingEstimateSeconds),
      timeSpentSeconds: nullableSeconds(tracking.timeSpentSeconds),
    },
    worklogs: worklogs.filter((entry) => entry.id).sort((a, b) => (b.started || '').localeCompare(a.started || '')),
    issueMeta: mapHandoffMeta(issueRes.data.fields),
  }
}

export async function getIssueHandoffMeta(rawKey: string): Promise<IssueHandoffMeta> {
  const key = normalizeIssueKey(rawKey)
  const res = await jiraClient().get<{ fields?: IssueHandoffFields }>(
    `/rest/api/2/issue/${encodeURIComponent(key)}`,
    { params: { fields: 'timetracking,issuetype,status,reporter,assignee' } },
  )
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  return mapHandoffMeta(res.data.fields)
}

async function fetchAllWorklogs(key: string): Promise<WorklogEntry[]> {
  const all: WorklogEntry[] = []
  let startAt = 0
  const maxResults = 100
  for (let page = 0; page < 20; page += 1) {
    const res = await jiraClient().get<JiraWorklogPage>(`/rest/api/2/issue/${encodeURIComponent(key)}/worklog`, {
      params: { startAt, maxResults },
    })
    if (res.status >= 400) throw axiosFailure(res.status, res.data)
    const batch = Array.isArray(res.data.worklogs) ? res.data.worklogs : []
    all.push(...batch.map(mapWorklog))
    const total = typeof res.data.total === 'number' ? res.data.total : startAt + batch.length
    startAt += batch.length
    if (batch.length === 0 || startAt >= total || batch.length < maxResults) break
  }
  return all
}

export async function addWorklog(rawKey: string, payload: AddWorklogPayload): Promise<WorklogEntry> {
  const key = normalizeIssueKey(rawKey)
  if (!Number.isFinite(payload.timeSpentSeconds) || payload.timeSpentSeconds <= 0) {
    throw new ApiError(400, 'Thời gian phải lớn hơn 0')
  }
  const params: Record<string, string> = { adjustEstimate: payload.adjustEstimate }
  if (payload.adjustEstimate === 'new') {
    const estimate = payload.newEstimate?.trim()
    if (!estimate) throw new ApiError(400, 'Cần newEstimate khi adjustEstimate=new')
    params.newEstimate = estimate
  }
  const body: { timeSpentSeconds: number; started: string; comment?: string } = {
    timeSpentSeconds: Math.round(payload.timeSpentSeconds),
    started: payload.started,
  }
  const comment = payload.comment?.trim()
  if (comment) body.comment = comment
  const res = await jiraClient().post<JiraWorklogJson>(`/rest/api/2/issue/${encodeURIComponent(key)}/worklog`, body, { params })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  recordLocalMutation(key, { touched: true })
  return mapWorklog(res.data ?? {})
}

function sameIdentity(left: string | undefined, right: string | undefined): boolean {
  return Boolean(left && right && left.toLowerCase() === right.toLowerCase())
}

function isOwnAuthor(author: JiraUserJson | undefined, me: JiraUserJson): boolean {
  const mine = [me.name, me.key].filter((value): value is string => Boolean(value))
  const theirs = [author?.name, author?.key].filter((value): value is string => Boolean(value))
  if (theirs.some((value) => mine.some((candidate) => sameIdentity(value, candidate)))) return true
  if (sameIdentity(author?.emailAddress, me.emailAddress)) return true
  if (mine.length === 0 && !me.emailAddress) return sameIdentity(author?.displayName, me.displayName)
  return false
}

export async function deleteWorklog(rawKey: string, worklogId: string): Promise<void> {
  const key = normalizeIssueKey(rawKey)
  if (!/^\d+$/.test(worklogId)) throw new ApiError(400, 'worklogId không hợp lệ')
  const client = jiraClient()
  const [mine, existing] = await Promise.all([
    client.get<JiraUserJson>('/rest/api/2/myself'),
    client.get<JiraWorklogJson>(`/rest/api/2/issue/${encodeURIComponent(key)}/worklog/${encodeURIComponent(worklogId)}`),
  ])
  if (mine.status >= 400) throw axiosFailure(mine.status, mine.data)
  if (existing.status >= 400) throw axiosFailure(existing.status, existing.data)
  if (!isOwnAuthor(existing.data?.author, mine.data ?? {})) {
    throw new ApiError(403, 'Chỉ xóa được worklog của bạn')
  }
  const res = await client.delete(`/rest/api/2/issue/${encodeURIComponent(key)}/worklog/${encodeURIComponent(worklogId)}`)
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  recordLocalMutation(key, { touched: true })
}

export async function updateWorklog(
  rawKey: string,
  worklogId: string,
  payload: AddWorklogPayload,
): Promise<WorklogEntry> {
  const key = normalizeIssueKey(rawKey)
  if (!/^\d+$/.test(worklogId)) throw new ApiError(400, 'worklogId không hợp lệ')
  if (!Number.isFinite(payload.timeSpentSeconds) || payload.timeSpentSeconds <= 0) {
    throw new ApiError(400, 'Thời gian phải lớn hơn 0')
  }
  const params: Record<string, string> = { adjustEstimate: payload.adjustEstimate }
  if (payload.adjustEstimate === 'new') {
    const estimate = payload.newEstimate?.trim()
    if (!estimate) throw new ApiError(400, 'Cần newEstimate khi adjustEstimate=new')
    params.newEstimate = estimate
  }
  return withActiveSubmission(async () => {
    const client = jiraClient()
    const [mine, existing] = await Promise.all([
      client.get<JiraUserJson>('/rest/api/2/myself'),
      client.get<JiraWorklogJson>(`/rest/api/2/issue/${encodeURIComponent(key)}/worklog/${encodeURIComponent(worklogId)}`),
    ])
    if (mine.status >= 400) throw axiosFailure(mine.status, mine.data)
    if (existing.status >= 400) throw axiosFailure(existing.status, existing.data)
    if (!isOwnAuthor(existing.data?.author, mine.data ?? {})) {
      throw new ApiError(403, 'Chỉ sửa được worklog của bạn')
    }
    const body: { timeSpentSeconds: number; started: string; comment: string } = {
      timeSpentSeconds: Math.round(payload.timeSpentSeconds),
      started: payload.started,
      comment: (payload.comment ?? '').trim(),
    }
    const res = await client.put<JiraWorklogJson>(
      `/rest/api/2/issue/${encodeURIComponent(key)}/worklog/${encodeURIComponent(worklogId)}`,
      body,
      { params },
    )
    if (res.status >= 400) throw axiosFailure(res.status, res.data)
    recordLocalMutation(key, { touched: true })
    return mapWorklog(res.data ?? {})
  })
}

export async function searchAssignableUsers(rawKey: string, rawQuery: string): Promise<WorklogAuthor[]> {
  const key = normalizeIssueKey(rawKey)
  const query = rawQuery.trim()
  const client = jiraClient()
  let res = await client.get<JiraUserJson[]>('/rest/api/2/user/assignable/search', {
    params: { issueKey: key, username: query, maxResults: 15 },
  })
  if (res.status === 400) {
    res = await client.get<JiraUserJson[]>('/rest/api/2/user/assignable/search', {
      params: { issueKey: key, query, maxResults: 15 },
    })
  }
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  const list = Array.isArray(res.data) ? res.data : []
  const seen = new Set<string>()
  const users: WorklogAuthor[] = []
  for (const raw of list) {
    const mapped = mapAuthor(raw)
    const id = (mapped.name || mapped.accountId || mapped.key || mapped.emailAddress || '').toLowerCase()
    if (!id || seen.has(id)) continue
    seen.add(id)
    users.push(mapped)
  }
  return users
}

function mapTransitionCategory(raw: string | undefined): 'todo' | 'inprogress' | 'done' | 'unknown' {
  const key = (raw ?? '').toLowerCase()
  if (key === 'new' || key === 'todo') return 'todo'
  if (key === 'indeterminate' || key === 'inprogress') return 'inprogress'
  if (key === 'done') return 'done'
  return 'unknown'
}

export async function getTransitions(rawKey: string): Promise<JiraTransition[]> {
  const key = normalizeIssueKey(rawKey)
  const res = await jiraClient().get<{
    transitions?: Array<{ id?: string | number; name?: string; to?: { name?: string; statusCategory?: { key?: string } } }>
  }>(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions`)
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  return (res.data.transitions ?? []).map((item) => ({
    id: item.id == null ? '' : String(item.id),
    name: item.name ?? '',
    toName: item.to?.name ?? null,
    toCategory: mapTransitionCategory(item.to?.statusCategory?.key),
  })).filter((item) => item.id)
}

export async function transitionIssue(rawKey: string, transitionId: string): Promise<void> {
  const key = normalizeIssueKey(rawKey)
  if (!/^\d+$/.test(transitionId)) throw new ApiError(400, 'transitionId không hợp lệ')
  const res = await jiraClient().post(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions`, {
    transition: { id: transitionId },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  // Chỉ biết transitionId, không biết tên trạng thái đích: `null` = bỏ qua mọi đổi trạng thái của issue này ở chu kỳ kế tiếp.
  recordLocalMutation(key, { status: null })
}

export async function setOriginalEstimate(
  rawKey: string,
  timeSpentSeconds: number,
  options?: { preserveRemainingEstimate?: string | null },
): Promise<string> {
  const key = normalizeIssueKey(rawKey)
  const estimate = formatMinutesForJira(timeSpentSeconds)
  const preserveRemaining = options?.preserveRemainingEstimate?.trim() || null
  const res = await jiraClient().put(`/rest/api/2/issue/${encodeURIComponent(key)}`, {
    fields: {
      timetracking: preserveRemaining
        ? { originalEstimate: estimate, remainingEstimate: preserveRemaining }
        : { originalEstimate: estimate },
    },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  recordLocalMutation(key, { touched: true })
  return estimate
}

export async function assignIssueToUser(
  rawKey: string,
  user: Pick<WorklogAuthor, 'name' | 'accountId'>,
): Promise<void> {
  const key = normalizeIssueKey(rawKey)
  const payload = user.name
    ? { name: user.name }
    : user.accountId
      ? { accountId: user.accountId }
      : null
  if (!payload) {
    throw new ApiError(400, 'Không có thông tin tài khoản người tạo để assign trên Jira')
  }
  const res = await jiraClient().put(`/rest/api/2/issue/${encodeURIComponent(key)}/assignee`, payload)
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  recordLocalMutation(key, { assignee: true })
}

export async function prepareAutoEstimate(
  rawKey: string,
  timeSpentSeconds: number,
  knownOriginalEstimateSeconds?: number | null,
): Promise<{ applied: boolean; estimate?: string; warning?: string }> {
  try {
    const existingSeconds =
      knownOriginalEstimateSeconds !== undefined
        ? knownOriginalEstimateSeconds
        : (await getIssueHandoffMeta(rawKey)).originalEstimateSeconds
    if (!shouldAutoSetEstimate(existingSeconds)) {
      return { applied: false }
    }
    const estimate = await setOriginalEstimate(rawKey, timeSpentSeconds)
    return { applied: true, estimate }
  } catch (error) {
    return {
      applied: false,
      warning: `Không thể tự đặt Original Estimate: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

export async function applyPostWorklogHandoff(
  rawKey: string,
  options: {
    transitionId?: string
    autoTransition?: boolean
    assignToReporter?: boolean
    assignee?: AssigneeTargetInput | null
    knownMeta?: IssueHandoffMeta
  },
): Promise<{
  transition: { ok: true; targetName?: string } | { ok: false; error: string } | null
  assigned: { ok: true; assignee: string } | { ok: false; error: string } | null
  rule: PostWorklogRule | null
  warnings: string[]
}> {
  const warnings: string[] = []
  let transition: { ok: true; targetName?: string } | { ok: false; error: string } | null = null
  let assigned: { ok: true; assignee: string } | { ok: false; error: string } | null = null
  let rule: PostWorklogRule | null = null

  const explicitAssignee =
    options.assignee && (options.assignee.name?.trim() || options.assignee.accountId?.trim())
      ? {
          name: options.assignee.name?.trim() || null,
          accountId: options.assignee.accountId?.trim() || null,
          displayName: options.assignee.displayName?.trim() || null,
        }
      : null
  const needsMeta = Boolean(options.autoTransition || (options.assignToReporter && !explicitAssignee))
  let meta: IssueHandoffMeta | null = options.knownMeta ?? null
  if (needsMeta && !meta) {
    try {
      meta = await getIssueHandoffMeta(rawKey)
    } catch (error) {
      warnings.push(`Không đọc được metadata issue để chuyển trạng thái/assign: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  let effectiveTransitionId = options.transitionId?.trim() || ''
  let targetLabel: string | undefined

  if (options.autoTransition && meta) {
    try {
      const transitions = await getTransitions(rawKey)
      rule = resolvePostWorklogRule({
        issueType: meta.issueType,
        subtask: meta.subtask,
        transitions: transitions.map((item) => ({
          id: item.id,
          name: item.name,
          toName: item.toName ?? item.name,
          toCategory: item.toCategory ?? 'unknown',
        })),
      })
      if (!effectiveTransitionId && rule.transitionId) {
        effectiveTransitionId = rule.transitionId
        targetLabel = rule.targetLabel
      } else if (
        !effectiveTransitionId &&
        isAlreadyAtHandoffStatus({
          statusName: meta.statusName,
          statusCategory: meta.statusCategory,
          kind: rule.kind,
        })
      ) {
        transition = { ok: true, targetName: meta.statusName ?? rule.targetLabel }
      } else if (!effectiveTransitionId) {
        const msg = `Không tìm thấy transition "${rule.targetLabel}" khả dụng cho ${rawKey}`
        transition = { ok: false, error: msg }
        warnings.push(msg)
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Lỗi lấy danh sách transition'
      transition = { ok: false, error: msg }
      warnings.push(`Chuyển trạng thái thất bại: ${msg}`)
    }
  }

  if (effectiveTransitionId) {
    try {
      await transitionIssue(rawKey, effectiveTransitionId)
      transition = { ok: true, targetName: targetLabel }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Lỗi chuyển trạng thái'
      transition = { ok: false, error: msg }
      warnings.push(`Chuyển trạng thái thất bại: ${msg}`)
    }
  }

  if (explicitAssignee) {
    try {
      await assignIssueToUser(rawKey, explicitAssignee)
      assigned = {
        ok: true,
        assignee: explicitAssignee.displayName || explicitAssignee.name || explicitAssignee.accountId || 'Assignee',
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Lỗi đổi người xử lý'
      assigned = { ok: false, error: msg }
      warnings.push(`Đổi người xử lý thất bại: ${msg}`)
    }
  } else {
    const shouldAssign =
      Boolean(options.assignToReporter) && (rule ? rule.assignToReporter : meta ? !meta.subtask : false)
    if (shouldAssign) {
      const reporter = meta?.reporter
      if (!reporter || (!reporter.name && !reporter.accountId)) {
        const msg = 'Issue chưa có thông tin người tạo (reporter) để assign lại'
        assigned = { ok: false, error: msg }
        warnings.push(msg)
      } else {
        try {
          await assignIssueToUser(rawKey, reporter)
          assigned = {
            ok: true,
            assignee: reporter.displayName || reporter.name || reporter.accountId || 'Reporter',
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : 'Lỗi assign lại người tạo'
          assigned = { ok: false, error: msg }
          warnings.push(`Assign lại người tạo thất bại: ${msg}`)
        }
      }
    }
  }

  return { transition, assigned, rule, warnings }
}

export type DirectHandoffIo = {
  addComment?: typeof addComment
  getTransitions?: typeof getTransitions
  transitionIssue?: typeof transitionIssue
  getIssueHandoffMeta?: typeof getIssueHandoffMeta
  assignIssueToUser?: typeof assignIssueToUser
}

export type DirectHandoffServiceResult = {
  ok: boolean
  comment: { ok: boolean; error?: string } | null
  transition: { ok: boolean; targetName?: string; error?: string } | null
  assigned: { ok: true; assignee: string } | { ok: false; error: string } | null
  warnings: string[]
}

export async function executeDirectHandoff(
  rawKey: string,
  input: {
    commentBody?: string
    transitionId?: string
    autoTransition?: boolean
    assignToReporter?: boolean
    assignee?: AssigneeTargetInput | null
  },
  io: DirectHandoffIo = {},
): Promise<DirectHandoffServiceResult> {
  const key = normalizeIssueKey(rawKey)
  const commentBody = input.commentBody?.trim() || ''
  let transitionId = input.transitionId?.trim() || ''
  const autoTransition = Boolean(input.autoTransition) && !transitionId
  const explicitAssignee =
    input.assignee && (input.assignee.name?.trim() || input.assignee.accountId?.trim())
      ? {
          name: input.assignee.name?.trim() || null,
          accountId: input.assignee.accountId?.trim() || null,
          displayName: input.assignee.displayName?.trim() || null,
        }
      : null
  const wantAssignReporter = Boolean(input.assignToReporter) && !explicitAssignee

  if (!commentBody && !transitionId && !autoTransition && !wantAssignReporter && !explicitAssignee) {
    throw new ApiError(400, 'Cần nội dung comment QA, transition hoặc tùy chọn giao người xử lý để bàn giao')
  }

  return withActiveSubmission(async () => {
    const runAddComment = io.addComment ?? addComment
    const runGetTransitions = io.getTransitions ?? getTransitions
    const runTransition = io.transitionIssue ?? transitionIssue
    const runGetMeta = io.getIssueHandoffMeta ?? getIssueHandoffMeta
    const runAssign = io.assignIssueToUser ?? assignIssueToUser

    let comment: { ok: boolean; error?: string } | null = null
    let transition: { ok: boolean; targetName?: string; error?: string } | null = null
    let assigned: { ok: true; assignee: string } | { ok: false; error: string } | null = null
    const warnings: string[] = []
    let cachedMeta: IssueHandoffMeta | null = null
    let transitionTargetName: string | undefined

    const loadMeta = async (): Promise<IssueHandoffMeta> => {
      if (!cachedMeta) cachedMeta = await runGetMeta(key)
      return cachedMeta
    }

    if (commentBody) {
      try {
        await runAddComment(key, commentBody)
        comment = { ok: true }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Lỗi gửi comment QA'
        comment = { ok: false, error: message }
        warnings.push(`Không gửi được comment QA: ${message}`)
      }
    }

    if (autoTransition) {
      try {
        const [meta, transitions] = await Promise.all([loadMeta(), runGetTransitions(key)])
        const rule = resolvePostWorklogRule({
          issueType: meta.issueType,
          subtask: meta.subtask,
          transitions: transitions.map((item) => ({
            id: item.id,
            name: item.name,
            toName: item.toName ?? item.name,
            toCategory: item.toCategory ?? 'unknown',
          })),
        })
        if (rule.transitionId) {
          transitionId = rule.transitionId
          transitionTargetName = rule.targetLabel
        } else if (
          isAlreadyAtHandoffStatus({
            statusName: meta.statusName,
            statusCategory: meta.statusCategory,
            kind: rule.kind,
          })
        ) {
          transition = { ok: true, targetName: meta.statusName ?? rule.targetLabel }
        } else {
          const msg = `Không tìm thấy transition "${rule.targetLabel}" khả dụng cho ${key}`
          transition = { ok: false, error: msg }
          warnings.push(msg)
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Lỗi lấy danh sách transition'
        transition = { ok: false, error: message }
        warnings.push(`Không chuyển được trạng thái: ${message}`)
      }
    }

    if (transitionId) {
      try {
        await runTransition(key, transitionId)
        transition = transitionTargetName ? { ok: true, targetName: transitionTargetName } : { ok: true }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Lỗi chuyển trạng thái'
        transition = { ok: false, error: message }
        warnings.push(`Không chuyển được trạng thái: ${message}`)
      }
    }

    if (explicitAssignee) {
      try {
        await runAssign(key, explicitAssignee)
        assigned = {
          ok: true,
          assignee: explicitAssignee.displayName || explicitAssignee.name || explicitAssignee.accountId || 'Assignee',
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Lỗi đổi người xử lý'
        assigned = { ok: false, error: msg }
        warnings.push(`Đổi người xử lý thất bại: ${msg}`)
      }
    } else if (wantAssignReporter) {
      try {
        const meta = await loadMeta()
        if (!meta.subtask) {
          const reporter = meta.reporter
          if (!reporter || (!reporter.name && !reporter.accountId)) {
            const msg = 'Issue chưa có thông tin người tạo (reporter) để assign lại'
            assigned = { ok: false, error: msg }
            warnings.push(msg)
          } else {
            await runAssign(key, reporter)
            assigned = {
              ok: true,
              assignee: reporter.displayName || reporter.name || reporter.accountId || 'Reporter',
            }
          }
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Lỗi assign lại người tạo'
        assigned = { ok: false, error: msg }
        warnings.push(`Assign lại người tạo thất bại: ${msg}`)
      }
    }

    return { ok: warnings.length === 0, comment, transition, assigned, warnings }
  })
}

export async function addComment(rawKey: string, body: string): Promise<void> {
  const key = normalizeIssueKey(rawKey)
  const rawText = body.trim()
  if (!rawText) throw new ApiError(400, 'Nội dung comment trống')
  const text = redactText(rawText, {
    runtimeSecrets: collectRuntimeSecretsList(),
    includeEmailsAndPaths: false,
  }).trim()
  const res = await jiraClient().post(`/rest/api/2/issue/${encodeURIComponent(key)}/comment`, { body: text })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  recordLocalMutation(key, { commentsAdded: 1 })
}

type BriefIssue = {
  key?: string
  fields?: {
    summary?: string
    status?: { name?: string }
    timetracking?: { remainingEstimateSeconds?: number }
  }
}

function remainingSeconds(tracking: { remainingEstimateSeconds?: number } | undefined): number | null {
  const value = tracking?.remainingEstimateSeconds
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function worklogIsMine(entry: WorklogEntry, me: JiraUserJson): boolean {
  return isOwnAuthor(
    {
      name: entry.author.name ?? undefined,
      key: entry.author.key ?? undefined,
      displayName: entry.author.displayName ?? undefined,
      emailAddress: entry.author.emailAddress ?? undefined,
      accountId: entry.author.accountId ?? undefined,
    },
    me,
  )
}

type RawSearchIssue = { key?: string; fields?: Record<string, unknown> }

async function searchRawIssues(jql: string, fields: string): Promise<RawSearchIssue[]> {
  const issues: RawSearchIssue[] = []
  let startAt = 0
  for (let page = 0; page < 10; page += 1) {
    const res = await jiraClient().get<{ issues?: RawSearchIssue[]; total?: number }>('/rest/api/2/search', {
      params: { jql, fields, startAt, maxResults: 50 },
    })
    if (res.status >= 400) throw axiosFailure(res.status, res.data)
    const batch = Array.isArray(res.data.issues) ? res.data.issues : []
    issues.push(...batch)
    startAt += batch.length
    const total = typeof res.data.total === 'number' ? res.data.total : startAt
    if (batch.length === 0 || startAt >= total) break
  }
  return issues
}

async function searchIssuePages(jql: string, fields: string): Promise<BriefIssue[]> {
  return searchRawIssues(jql, fields) as Promise<BriefIssue[]>
}

export type JiraPackIssueDetail = {
  key: string
  summary: string
  url: string
  issueType: string
  status: string
  estimate: string | null
  descriptionMarkdown: string
  components: string[]
  labels: string[]
  jiraLinks: Array<{ type: string; key: string }>
}

export async function getPackIssuesByKeys(rawKeys: readonly string[]): Promise<Map<string, JiraPackIssueDetail>> {
  const keys = [...new Set(rawKeys.map((k) => k.trim().toUpperCase()).filter((k) => ISSUE_KEY_RE.test(k)))]
  const out = new Map<string, JiraPackIssueDetail>()
  if (keys.length === 0) return out
  const res = await jiraClient().get<{
    issues?: Array<{
      key?: string
      fields?: Record<string, unknown>
      renderedFields?: { description?: string }
    }>
  }>('/rest/api/2/search', {
    params: {
      jql: `key in (${keys.join(',')})`,
      fields: 'summary,status,issuetype,timetracking,description,components,labels,issuelinks',
      expand: 'renderedFields',
      startAt: 0,
      maxResults: Math.min(50, keys.length),
    },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  for (const item of res.data.issues ?? []) {
    const key = (item.key ?? '').trim().toUpperCase()
    if (!key) continue
    const f = item.fields ?? {}
    const tracking = asRecord(f.timetracking)
    const estimate = asText(tracking?.originalEstimate).trim() || asText(tracking?.remainingEstimate).trim() || null
    const renderedDesc = typeof item.renderedFields?.description === 'string' ? item.renderedFields.description : ''
    const rawDesc = typeof f.description === 'string' ? f.description : ''
    const descriptionMarkdown = renderedDesc
      ? htmlToMarkdown(rewriteJiraAttachmentImgHtml(renderedDesc))
      : rawDesc.trim()
    const components = Array.isArray(f.components)
      ? f.components
          .map((c) => asText(asRecord(c)?.name).trim())
          .filter(Boolean)
      : []
    const labels = Array.isArray(f.labels)
      ? f.labels.map((l) => asText(l).trim()).filter(Boolean)
      : []
    const jiraLinks: Array<{ type: string; key: string }> = []
    if (Array.isArray(f.issuelinks)) {
      for (const link of f.issuelinks) {
        const rec = asRecord(link)
        const typeRec = asRecord(rec?.type)
        const inward = asRecord(rec?.inwardIssue)
        const outward = asRecord(rec?.outwardIssue)
        if (inward?.key) {
          jiraLinks.push({
            type: asText(typeRec?.inward).trim() || asText(typeRec?.name).trim() || 'relates to',
            key: String(inward.key).trim().toUpperCase(),
          })
        } else if (outward?.key) {
          jiraLinks.push({
            type: asText(typeRec?.outward).trim() || asText(typeRec?.name).trim() || 'relates to',
            key: String(outward.key).trim().toUpperCase(),
          })
        }
      }
    }
    out.set(key, {
      key,
      summary: asText(f.summary).trim(),
      url: issueUrl(key),
      issueType: asText(asRecord(f.issuetype)?.name).trim(),
      status: statusNameOf(f.status),
      estimate,
      descriptionMarkdown,
      components,
      labels,
      jiraLinks,
    })
  }
  return out
}

export type MyDatedWorklog = WorklogEntry & {
  issueKey: string
  summary: string
  remainingEstimateSeconds: number | null
}

export async function getMyWorklogsByDate(dateStr: string): Promise<{
  date: string
  worklogs: MyDatedWorklog[]
  alreadyLoggedSeconds: number
}> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new ApiError(400, 'Ngày không hợp lệ')
  const client = jiraClient()
  const meRes = await client.get<JiraUserJson>('/rest/api/2/myself')
  if (meRes.status >= 400) throw axiosFailure(meRes.status, meRes.data)
  const me = meRes.data ?? {}
  const jql = `worklogAuthor = currentUser() AND worklogDate = "${dateStr}"`
  const issues = await searchIssuePages(jql, 'summary,timetracking')
  const seen = new Set<string>()
  const worklogs: MyDatedWorklog[] = []
  for (const issue of issues) {
    const key = issue.key?.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const summary = issue.fields?.summary ?? ''
    const remaining = remainingSeconds(issue.fields?.timetracking)
    const entries = await fetchAllWorklogs(key)
    for (const entry of entries) {
      if (!worklogIsMine(entry, me)) continue
      if (jiraStartedLocalDate(entry.started) !== dateStr) continue
      worklogs.push({ ...entry, issueKey: key, summary, remainingEstimateSeconds: remaining })
    }
  }
  worklogs.sort((left, right) => (left.started || '').localeCompare(right.started || ''))
  const alreadyLoggedSeconds = worklogs.reduce((total, entry) => total + Math.max(0, entry.timeSpentSeconds), 0)
  return { date: dateStr, worklogs, alreadyLoggedSeconds }
}

export type IssueBrief = {
  issueKey: string
  summary: string
  remainingEstimateSeconds: number | null
  status: string
}

export async function getMyInProgressIssues(): Promise<IssueBrief[]> {
  const issues = await searchIssuePages(
    'assignee = currentUser() AND statusCategory = "In Progress" ORDER BY updated DESC',
    'summary,status,timetracking',
  )
  const seen = new Set<string>()
  const briefs: IssueBrief[] = []
  for (const issue of issues) {
    const key = issue.key?.trim().toUpperCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    briefs.push({
      issueKey: key,
      summary: issue.fields?.summary ?? '',
      remainingEstimateSeconds: remainingSeconds(issue.fields?.timetracking),
      status: issue.fields?.status?.name ?? 'In Progress',
    })
  }
  return briefs
}

export async function getIssueBriefs(keys: string[]): Promise<IssueBrief[]> {
  const unique: string[] = []
  for (const raw of keys) {
    const key = normalizeIssueKey(raw)
    if (!unique.includes(key)) unique.push(key)
  }
  if (unique.length === 0) return []
  const issues = await searchIssuePages(`key in (${unique.join(',')})`, 'summary,status,timetracking')
  return issues
    .filter((issue): issue is BriefIssue & { key: string } => Boolean(issue.key))
    .map((issue) => ({
      issueKey: issue.key.toUpperCase(),
      summary: issue.fields?.summary ?? '',
      remainingEstimateSeconds: remainingSeconds(issue.fields?.timetracking),
      status: issue.fields?.status?.name ?? '',
    }))
}

const SPRINT_FIELD_CUSTOM = 'com.pyxis.greenhopper.jira:gh-sprint'
const EPIC_LINK_CUSTOM = 'com.pyxis.greenhopper.jira:gh-epic-link'

type JiraFieldDef = {
  id?: string
  name?: string
  schema?: { custom?: string }
}

let jiraFieldCache: JiraFieldDef[] | null = null

export function clearJiraFieldCache(): void {
  jiraFieldCache = null
}

async function loadJiraFields(): Promise<JiraFieldDef[]> {
  if (jiraFieldCache) return jiraFieldCache
  const res = await jiraClient().get<JiraFieldDef[]>('/rest/api/2/field')
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  jiraFieldCache = Array.isArray(res.data) ? res.data : []
  return jiraFieldCache
}

function findFieldId(fields: JiraFieldDef[], custom: string, name: string): string | null {
  const byCustom = fields.find((field) => field.schema?.custom === custom && field.id)
  if (byCustom?.id) return byCustom.id
  const byName = fields.find((field) => field.name === name && field.id)
  return byName?.id ?? null
}

export async function getSprintFieldId(): Promise<string | null> {
  const fields = await loadJiraFields()
  return findFieldId(fields, SPRINT_FIELD_CUSTOM, 'Sprint')
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asSeconds(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
}

function statusNameOf(value: unknown): string {
  return asText(asRecord(value)?.name)
}

function statusCategoryOf(value: unknown): string {
  const category = asRecord(asRecord(value)?.statusCategory)
  const key = asText(category?.key)
  if (key === 'new' || key === 'indeterminate' || key === 'done') return key
  return key || 'indeterminate'
}

function collectSprints(raw: unknown): ParsedSprint[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => parseSprintValue(item)).filter((item): item is ParsedSprint => item != null)
  }
  const one = parseSprintValue(raw)
  return one ? [one] : []
}

function readParent(fields: Record<string, unknown> | undefined): { key: string | null; summary: string | null; type: string | null } {
  const parent = asRecord(fields?.parent)
  const key = asText(parent?.key).trim()
  if (!key) return { key: null, summary: null, type: null }
  const nested = asRecord(parent?.fields)
  const summary = asText(nested?.summary).trim()
  const type = asText(asRecord(nested?.issuetype)?.name).trim()
  return { key, summary: summary || null, type: type || null }
}

function readEpicKey(fields: Record<string, unknown> | undefined, epicFieldId: string | null): string | null {
  if (!epicFieldId || !fields) return null
  const raw = fields[epicFieldId]
  if (typeof raw === 'string' && ISSUE_KEY_RE.test(raw.trim().toUpperCase())) return raw.trim().toUpperCase()
  const record = asRecord(raw)
  const key = asText(record?.key).trim().toUpperCase()
  return ISSUE_KEY_RE.test(key) ? key : null
}

async function fetchAgileSprint(id: number): Promise<ParsedSprint | null> {
  try {
    const res = await jiraClient().get<unknown>(`/rest/agile/1.0/sprint/${encodeURIComponent(String(id))}`)
    if (res.status >= 400) return null
    return parseSprintValue(res.data)
  } catch {
    return null
  }
}

export async function getMyWorklogsByRange(fromDate: string, toDate: string): Promise<Record<string, WorklogDayGroup>> {
  if (!isIsoDate(fromDate) || !isIsoDate(toDate) || fromDate > toDate) {
    throw new ApiError(400, 'Khoảng ngày không hợp lệ')
  }
  const client = jiraClient()
  const meRes = await client.get<JiraUserJson>('/rest/api/2/myself')
  if (meRes.status >= 400) throw axiosFailure(meRes.status, meRes.data)
  const me = meRes.data ?? {}
  const jql = `worklogAuthor = currentUser() AND worklogDate >= "${fromDate}" AND worklogDate <= "${toDate}" ORDER BY updated DESC`
  const issues = await searchRawIssues(jql, 'summary,status')
  const seen = new Set<string>()
  const unique = issues.filter((issue) => {
    const key = issue.key?.trim()
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
  const batches = await mapPool(unique, 5, async (issue) => {
    const key = issue.key?.trim()
    if (!key) return []
    const summary = asText(issue.fields?.summary)
    const status = statusNameOf(issue.fields?.status)
    const entries = await fetchAllWorklogs(key)
    const mine: WorklogGroupInput[] = []
    for (const entry of entries) {
      if (!entry.id || !worklogIsMine(entry, me)) continue
      const local = jiraStartedLocalDate(entry.started)
      if (!local || local < fromDate || local > toDate) continue
      mine.push({
        worklogId: entry.id,
        issueKey: key,
        summary,
        status,
        timeSpentSeconds: entry.timeSpentSeconds,
        started: entry.started,
        comment: entry.comment,
        jiraUrl: issueUrl(key),
      })
    }
    return mine
  })
  return groupWorklogsByLocalDate(batches.flat())
}

export type SprintTask = {
  key: string
  summary: string
  statusName: string
  statusCategory: string
  issueType: string
  priority: string | null
  parentKey: string | null
  parentSummary: string | null
  parentType: string | null
  originalEstimateSeconds: number
  timeSpentSeconds: number
  remainingEstimateSeconds: number
  dueDate: string | null
  isOverEstimate: boolean
  jiraUrl: string
}

export type SprintReport = {
  sprint: {
    id: number | null
    name: string
    state: string | null
    startDate: string | null
    endDate: string | null
    goal: string | null
  } | null
  totalTasks: number
  doneTasks: number
  remainingTasks: number
  totalOriginalSeconds: number
  totalLoggedSeconds: number
  totalRemainingSeconds: number
  remainingWorkDays: number
  dailyTargetHours: number
  availableCapacitySeconds: number
  isOverloaded: boolean
  tasks: SprintTask[]
}

async function loadParentDetails(
  wanted: Array<{ key: string; summary: string | null; type: string | null }>,
): Promise<Map<string, { summary: string | null; type: string | null }>> {
  const details = new Map<string, { summary: string | null; type: string | null }>()
  const missing = [...new Set(wanted.filter((item) => item.key && (!item.summary || !item.type)).map((item) => item.key.toUpperCase()))].filter(
    (key) => ISSUE_KEY_RE.test(key),
  )
  for (const key of wanted) {
    if (key.summary || key.type) details.set(key.key.toUpperCase(), { summary: key.summary, type: key.type })
  }
  for (let offset = 0; offset < missing.length; offset += 40) {
    const chunk = missing.slice(offset, offset + 40)
    try {
      const found = await searchRawIssues(`key in (${chunk.join(',')})`, 'summary,issuetype')
      for (const issue of found) {
        const key = issue.key?.trim().toUpperCase()
        if (!key) continue
        const summary = asText(issue.fields?.summary).trim()
        const type = asText(asRecord(issue.fields?.issuetype)?.name).trim()
        const previous = details.get(key)
        details.set(key, {
          summary: previous?.summary || summary || null,
          type: previous?.type || type || null,
        })
      }
    } catch {
      // Parent/Epic labels still show the key when the follow-up search is forbidden.
    }
  }
  return details
}

export async function getMyActiveSprintTasks(): Promise<SprintReport> {
  const fields = await loadJiraFields()
  const sprintFieldId = findFieldId(fields, SPRINT_FIELD_CUSTOM, 'Sprint')
  const epicFieldId = fields.find((field) => field.schema?.custom === EPIC_LINK_CUSTOM && field.id)?.id ?? null
  const requestFields = ['summary', 'status', 'issuetype', 'priority', 'parent', 'components', 'timetracking', 'updated', 'duedate']
  if (sprintFieldId) requestFields.push(sprintFieldId)
  if (epicFieldId && epicFieldId !== sprintFieldId) requestFields.push(epicFieldId)
  const jql = 'assignee = currentUser() AND sprint in openSprints() ORDER BY status ASC, priority DESC, updated DESC'
  const issues = await searchRawIssues(jql, requestFields.join(','))
  const parsedSprints: ParsedSprint[] = []
  const tasks: SprintTask[] = []
  const seen = new Set<string>()
  for (const issue of issues) {
    const key = issue.key?.trim().toUpperCase()
    if (!key || seen.has(key) || !ISSUE_KEY_RE.test(key)) continue
    seen.add(key)
    const issueFields = issue.fields
    if (sprintFieldId) parsedSprints.push(...collectSprints(issueFields?.[sprintFieldId]))
    const tracking = asRecord(issueFields?.timetracking)
    const originalEstimateSeconds = asSeconds(tracking?.originalEstimateSeconds)
    const timeSpentSeconds = asSeconds(tracking?.timeSpentSeconds)
    const remainingEstimateSeconds = asSeconds(tracking?.remainingEstimateSeconds)
    const parent = readParent(issueFields)
    const epicKey = parent.key ? null : readEpicKey(issueFields, epicFieldId)
    const due = asText(issueFields?.duedate).trim()
    tasks.push({
      key,
      summary: asText(issueFields?.summary),
      statusName: statusNameOf(issueFields?.status),
      statusCategory: statusCategoryOf(issueFields?.status),
      issueType: asText(asRecord(issueFields?.issuetype)?.name),
      priority: asText(asRecord(issueFields?.priority)?.name) || null,
      parentKey: parent.key ?? epicKey,
      parentSummary: parent.summary,
      parentType: parent.type ?? (epicKey ? 'Epic' : null),
      originalEstimateSeconds,
      timeSpentSeconds,
      remainingEstimateSeconds,
      dueDate: due || null,
      isOverEstimate: timeSpentSeconds > originalEstimateSeconds && originalEstimateSeconds > 0,
      jiraUrl: issueUrl(key),
    })
  }

  const parents = await loadParentDetails(
    tasks
      .filter((task): task is SprintTask & { parentKey: string } => Boolean(task.parentKey))
      .map((task) => ({ key: task.parentKey, summary: task.parentSummary, type: task.parentType })),
  )
  for (const task of tasks) {
    if (!task.parentKey) continue
    const detail = parents.get(task.parentKey.toUpperCase())
    if (!detail) continue
    task.parentSummary = task.parentSummary || detail.summary
    task.parentType = task.parentType || detail.type
  }

  let sprint = pickActiveSprint(parsedSprints)
  if (sprint?.id != null && (!sprint.startDate || !sprint.endDate)) {
    const agile = await fetchAgileSprint(sprint.id)
    if (agile) {
      sprint = {
        id: sprint.id,
        name: sprint.name || agile.name,
        state: sprint.state || agile.state,
        startDate: sprint.startDate || agile.startDate,
        endDate: sprint.endDate || agile.endDate,
        goal: sprint.goal || agile.goal,
      }
    }
  }

  const config = await readDailyConfig()
  const endDate = sprint?.endDate ? sprintCalendarDate(sprint.endDate) : null
  const remainingWorkDays = endDate
    ? countRemainingWorkDays(localDateString(new Date()), endDate, config.workDays, config.skipDates)
    : 0
  const dailyTargetSeconds = Math.round(config.dailyTargetHours * 3600)
  const availableCapacitySeconds = remainingWorkDays * dailyTargetSeconds
  const totalOriginalSeconds = tasks.reduce((total, task) => total + task.originalEstimateSeconds, 0)
  const totalLoggedSeconds = tasks.reduce((total, task) => total + task.timeSpentSeconds, 0)
  const totalRemainingSeconds = tasks.reduce((total, task) => total + task.remainingEstimateSeconds, 0)
  const doneTasks = tasks.filter((task) => task.statusCategory === 'done').length
  return {
    sprint: sprint
      ? {
          id: sprint.id,
          name: sprint.name,
          state: sprint.state,
          startDate: sprint.startDate,
          endDate: sprint.endDate,
          goal: sprint.goal,
        }
      : null,
    totalTasks: tasks.length,
    doneTasks,
    remainingTasks: tasks.length - doneTasks,
    totalOriginalSeconds,
    totalLoggedSeconds,
    totalRemainingSeconds,
    remainingWorkDays,
    dailyTargetHours: config.dailyTargetHours,
    availableCapacitySeconds,
    isOverloaded: Boolean(endDate) && totalRemainingSeconds > availableCapacitySeconds,
    tasks,
  }
}

export type ReportJiraIssue = {
  key: string
  summary: string
  statusName: string
  statusCategory: string
  issueType: string
  priority: string | null
  parentKey: string | null
  parentSummary: string | null
  originalEstimateSeconds: number
  remainingEstimateSeconds: number
  timeSpentSeconds: number
  updated: string | null
  jiraUrl: string
  inActiveSprint: boolean
}

export function isCompletedOrReviewStatus(statusName: string, statusCategory?: string | null): boolean {
  if ((statusCategory ?? '').trim().toLowerCase() === 'done') return true
  return /\b(done|closed|resolved|complete|completed)\b|chờ\s*kiểm|đang\s*kiểm|kiểm\s*thử|in\s*review|ready\s*for\s*(qa|test)|hoàn\s*thành|đã\s*xong|đã\s*đóng|\buat\b/i.test(
    statusName,
  )
}

async function resolveFieldIds(): Promise<{ sprintFieldId: string | null; epicFieldId: string | null }> {
  const fields = await loadJiraFields()
  const sprintFieldId = findFieldId(fields, SPRINT_FIELD_CUSTOM, 'Sprint')
  const epicFieldId = fields.find((field) => field.schema?.custom === EPIC_LINK_CUSTOM && field.id)?.id ?? null
  return { sprintFieldId, epicFieldId }
}

function buildIssueRequestFields(sprintFieldId: string | null, epicFieldId: string | null): string {
  const requestFields = ['summary', 'status', 'issuetype', 'priority', 'parent', 'timetracking', 'updated']
  if (sprintFieldId) requestFields.push(sprintFieldId)
  if (epicFieldId && epicFieldId !== sprintFieldId) requestFields.push(epicFieldId)
  return requestFields.join(',')
}

async function mapRawIssuesToReportIssues(
  issues: RawSearchIssue[],
  sprintFieldId: string | null,
  epicFieldId: string | null,
  activeSprintKeys?: ReadonlySet<string>,
): Promise<ReportJiraIssue[]> {
  const seen = new Set<string>()
  const mapped: ReportJiraIssue[] = []
  for (const issue of issues) {
    const key = issue.key?.trim().toUpperCase()
    if (!key || seen.has(key) || !ISSUE_KEY_RE.test(key)) continue
    seen.add(key)
    const issueFields = issue.fields
    const tracking = asRecord(issueFields?.timetracking)
    const parent = readParent(issueFields)
    const epicKey = parent.key ? null : readEpicKey(issueFields, epicFieldId)
    const sprints = sprintFieldId ? collectSprints(issueFields?.[sprintFieldId]) : []
    const inActiveByField = sprints.some((sprint) => (sprint.state ?? '').toUpperCase() === 'ACTIVE')
    mapped.push({
      key,
      summary: asText(issueFields?.summary),
      statusName: statusNameOf(issueFields?.status),
      statusCategory: statusCategoryOf(issueFields?.status),
      issueType: asText(asRecord(issueFields?.issuetype)?.name),
      priority: asText(asRecord(issueFields?.priority)?.name) || null,
      parentKey: parent.key ?? epicKey,
      parentSummary: parent.summary,
      originalEstimateSeconds: asSeconds(tracking?.originalEstimateSeconds),
      remainingEstimateSeconds: asSeconds(tracking?.remainingEstimateSeconds),
      timeSpentSeconds: asSeconds(tracking?.timeSpentSeconds),
      updated: asText(issueFields?.updated).trim() || null,
      jiraUrl: issueUrl(key),
      inActiveSprint: inActiveByField || Boolean(activeSprintKeys?.has(key)),
    })
  }

  const parents = await loadParentDetails(
    mapped
      .filter((item): item is ReportJiraIssue & { parentKey: string } => Boolean(item.parentKey))
      .map((item) => ({ key: item.parentKey, summary: item.parentSummary, type: null })),
  )
  for (const item of mapped) {
    if (!item.parentKey) continue
    const detail = parents.get(item.parentKey.toUpperCase())
    if (detail?.summary && !item.parentSummary) {
      item.parentSummary = detail.summary
    }
  }
  return mapped
}

export async function getReportIssuesByKeys(keys: readonly string[]): Promise<ReportJiraIssue[]> {
  const unique: string[] = []
  for (const raw of keys) {
    const clean = raw.trim().toUpperCase()
    if (!ISSUE_KEY_RE.test(clean) || unique.includes(clean)) continue
    unique.push(clean)
  }
  if (unique.length === 0) return []
  const { sprintFieldId, epicFieldId } = await resolveFieldIds()
  const requestFields = buildIssueRequestFields(sprintFieldId, epicFieldId)
  const raw: RawSearchIssue[] = []
  for (let offset = 0; offset < unique.length; offset += 40) {
    const chunk = unique.slice(offset, offset + 40)
    raw.push(...(await searchRawIssues(`key in (${chunk.join(',')})`, requestFields)))
  }
  return mapRawIssuesToReportIssues(raw, sprintFieldId, epicFieldId)
}

export async function getYesterdayJiraIssues(dateStr: string): Promise<ReportJiraIssue[]> {
  if (!isIsoDate(dateStr)) throw new ApiError(400, 'Ngày đối chiếu không hợp lệ')
  const { sprintFieldId, epicFieldId } = await resolveFieldIds()
  const requestFields = buildIssueRequestFields(sprintFieldId, epicFieldId)
  const historyJql =
    `(assignee = currentUser() OR status changed by currentUser() DURING ("${dateStr} 00:00", "${dateStr} 23:59")) ` +
    `AND ((updated >= "${dateStr} 00:00" AND updated <= "${dateStr} 23:59") ` +
    `OR status changed DURING ("${dateStr} 00:00", "${dateStr} 23:59") ` +
    `OR (resolutiondate >= "${dateStr} 00:00" AND resolutiondate <= "${dateStr} 23:59"))`
  const fallbackJql =
    `assignee = currentUser() AND ((updated >= "${dateStr} 00:00" AND updated <= "${dateStr} 23:59") ` +
    `OR (resolutiondate >= "${dateStr} 00:00" AND resolutiondate <= "${dateStr} 23:59"))`

  let raw: RawSearchIssue[]
  try {
    raw = await searchRawIssues(historyJql, requestFields)
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      raw = await searchRawIssues(fallbackJql, requestFields)
    } else {
      throw error
    }
  }

  const mapped = await mapRawIssuesToReportIssues(raw, sprintFieldId, epicFieldId)
  return mapped.filter((issue) => isCompletedOrReviewStatus(issue.statusName, issue.statusCategory))
}

export async function getOpenIssuesForTriage(): Promise<ReportJiraIssue[]> {
  const { sprintFieldId, epicFieldId } = await resolveFieldIds()
  const requestFields = buildIssueRequestFields(sprintFieldId, epicFieldId)
  const jql = 'assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, updated DESC'
  const [raw, sprintRaw] = await Promise.all([
    searchRawIssues(jql, requestFields),
    searchRawIssues('assignee = currentUser() AND sprint in openSprints() AND statusCategory != Done', 'summary').catch(
      () => [] as RawSearchIssue[],
    ),
  ])
  const activeSprintKeys = new Set(
    sprintRaw.map((item) => item.key?.trim().toUpperCase() ?? '').filter((key) => ISSUE_KEY_RE.test(key)),
  )
  return mapRawIssuesToReportIssues(raw, sprintFieldId, epicFieldId, activeSprintKeys)
}

export type DoneAuditJiraIssue = {
  key: string
  summary: string
  statusName: string
  statusCategory: 'todo' | 'inprogress' | 'done' | 'unknown'
  issueType: string
  updated: string | null
  url: string
  parentKey: string | null
  parentSummary: string | null
  assigneeDisplayName: string | null
  timeSpentSeconds: number
  originalEstimateSeconds: number | null
  estimateLabel: string | null
  comments: QaCommentInput[]
}

type AuditSearchIssueJson = {
  key?: string
  fields?: {
    summary?: string
    updated?: string
    issuetype?: { name?: string }
    status?: { name?: string; statusCategory?: { key?: string } }
    parent?: { key?: string; fields?: { summary?: string } }
    assignee?: JiraUserJson | null
    timetracking?: {
      originalEstimate?: string
      originalEstimateSeconds?: number
      timeSpentSeconds?: number
    }
    comment?: {
      comments?: Array<{
        body?: string
        author?: JiraUserJson
      }>
    }
  }
}

function mapAuditStatusCategory(raw: string | undefined): 'todo' | 'inprogress' | 'done' | 'unknown' {
  const key = (raw ?? '').toLowerCase()
  if (key === 'done') return 'done'
  if (key === 'indeterminate') return 'inprogress'
  if (key === 'new') return 'todo'
  return 'unknown'
}

function mapAuditJiraIssue(raw: AuditSearchIssueJson): DoneAuditJiraIssue | null {
  const key = raw.key?.trim().toUpperCase() ?? ''
  if (!ISSUE_KEY_RE.test(key)) return null
  const fields = raw.fields ?? {}
  const comments: QaCommentInput[] = (fields.comment?.comments ?? []).map((item) => ({
    body: typeof item.body === 'string' ? item.body : '',
    authorName: nullableText(item.author?.name),
    authorKey: nullableText(item.author?.key),
    authorEmail: nullableText(item.author?.emailAddress),
    authorDisplayName: nullableText(item.author?.displayName),
  }))

  return {
    key,
    summary: fields.summary ?? '',
    statusName: fields.status?.name ?? '',
    statusCategory: mapAuditStatusCategory(fields.status?.statusCategory?.key),
    issueType: fields.issuetype?.name ?? '',
    updated: fields.updated ?? null,
    url: issueUrl(key),
    parentKey: fields.parent?.key ?? null,
    parentSummary: fields.parent?.fields?.summary ?? null,
    assigneeDisplayName: nullableText(fields.assignee?.displayName) ?? nullableText(fields.assignee?.name),
    timeSpentSeconds: nullableSeconds(fields.timetracking?.timeSpentSeconds) ?? 0,
    originalEstimateSeconds: nullableSeconds(fields.timetracking?.originalEstimateSeconds),
    estimateLabel: nullableText(fields.timetracking?.originalEstimate),
    comments,
  }
}

async function searchAuditJiraIssues(jql: string, maxResults = 60): Promise<AuditSearchIssueJson[]> {
  const res = await jiraClient().get<{ issues?: AuditSearchIssueJson[] }>('/rest/api/2/search', {
    params: {
      jql,
      fields: 'summary,status,issuetype,updated,parent,assignee,timetracking,comment',
      maxResults,
    },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  return res.data.issues ?? []
}

export async function getDoneTasksForAudit(
  range: AuditRange,
  q?: string,
): Promise<{ issues: DoneAuditJiraIssue[]; currentUser: JiraSelfInfo | null; jql: string }> {
  const rangeClause =
    range === 'sprint' ? 'sprint in openSprints()' : range === '30d' ? 'updated >= -30d' : 'updated >= -7d'

  const primaryJql = `(assignee = currentUser() OR assignee WAS currentUser() OR worklogAuthor = currentUser()) AND ${rangeClause} ORDER BY updated DESC`
  const fallbackJql = `(assignee = currentUser() OR worklogAuthor = currentUser()) AND ${rangeClause} ORDER BY updated DESC`
  const safeFallbackJql = `(assignee = currentUser() OR worklogAuthor = currentUser()) AND updated >= -30d ORDER BY updated DESC`

  let currentUser: JiraSelfInfo | null = null
  try {
    currentUser = await testConnection()
  } catch {
    currentUser = null
  }

  let usedJql = primaryJql
  let rawIssues: AuditSearchIssueJson[]
  try {
    rawIssues = await searchAuditJiraIssues(primaryJql, 60)
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      usedJql = fallbackJql
      try {
        rawIssues = await searchAuditJiraIssues(fallbackJql, 60)
      } catch (innerError) {
        if (innerError instanceof ApiError && innerError.status === 400 && range === 'sprint') {
          usedJql = safeFallbackJql
          rawIssues = await searchAuditJiraIssues(safeFallbackJql, 60)
        } else {
          throw innerError
        }
      }
    } else {
      throw error
    }
  }

  const query = (q ?? '').trim().toLowerCase()
  const issues = rawIssues
    .map(mapAuditJiraIssue)
    .filter((item): item is DoneAuditJiraIssue => Boolean(item))
    .filter((item) => isDoneOrQaStatus(item.statusName, item.statusCategory))
    .filter((item) => !query || item.key.toLowerCase().includes(query) || item.summary.toLowerCase().includes(query))

  return { issues, currentUser, jql: usedJql }
}

export async function getIssueAuditMeta(rawKey: string): Promise<{
  issue: DoneAuditJiraIssue
  currentUser: JiraSelfInfo | null
}> {
  const key = normalizeIssueKey(rawKey)
  const [issueRes, currentUser] = await Promise.all([
    jiraClient().get<AuditSearchIssueJson>(`/rest/api/2/issue/${encodeURIComponent(key)}`, {
      params: { fields: 'summary,status,issuetype,updated,parent,assignee,timetracking,comment' },
    }),
    testConnection().catch(() => null),
  ])
  if (issueRes.status >= 400) throw axiosFailure(issueRes.status, issueRes.data)
  const mapped = mapAuditJiraIssue(issueRes.data)
  if (!mapped) throw new ApiError(404, `Không đọc được thông tin issue ${key}`)
  return { issue: mapped, currentUser }
}

export type SubtaskMetaIo = {
  getParentIssue?: (key: string) => Promise<JiraIssue>
  checkCreatePermission?: (projectKey: string) => Promise<boolean | null>
  fetchCreateMetaSplitTypes?: (projectKey: string) => Promise<RawJiraIssueTypeMeta[] | null>
  fetchCreateMetaSplitFields?: (projectKey: string, issueTypeId: string) => Promise<Record<string, RawCreateMetaField> | null>
  fetchCreateMetaLegacy?: (projectKey: string) => Promise<RawJiraIssueTypeMeta[] | null>
  fetchProjectFallback?: (projectKey: string) => Promise<{ issueTypes: RawJiraIssueTypeMeta[]; components: string[] } | null>
  getDailyTargetHours?: () => Promise<number>
  buildIssueUrl?: (key: string) => string
}

export type BulkSubtasksIo = SubtaskMetaIo & {
  createIssue?: (fields: Record<string, unknown>) => Promise<{ status: number; data: unknown }>
  setEstimate?: (
    issueKey: string,
    seconds: number,
    options?: { preserveRemainingEstimate?: string | null },
  ) => Promise<string>
  recordMutation?: typeof recordLocalMutation
  runtimeSecrets?: () => string[]
}

async function defaultGetParentForSubtasks(key: string): Promise<JiraIssue> {
  const res = await jiraClient().get<JiraIssue>(`/rest/api/2/issue/${encodeURIComponent(key)}`, {
    params: { fields: 'summary,issuetype,priority,components,project,subtasks' },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  return res.data
}

async function defaultCheckCreatePermission(projectKey: string): Promise<boolean | null> {
  try {
    const res = await jiraClient().get<{
      permissions?: Record<string, { havePermission?: boolean } | undefined>
    }>('/rest/api/2/mypermissions', {
      params: { projectKey, permissions: 'CREATE_ISSUES' },
    })
    if (res.status >= 400 || !res.data || typeof res.data !== 'object') return null
    const perm = res.data.permissions?.CREATE_ISSUES
    return typeof perm?.havePermission === 'boolean' ? perm.havePermission : null
  } catch {
    return null
  }
}

async function defaultFetchCreateMetaSplitTypes(projectKey: string): Promise<RawJiraIssueTypeMeta[] | null> {
  try {
    const res = await jiraClient().get<{
      values?: RawJiraIssueTypeMeta[]
      issueTypes?: RawJiraIssueTypeMeta[]
    }>(`/rest/api/2/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`, {
      params: { maxResults: 50 },
    })
    if (res.status >= 400 || !res.data || typeof res.data !== 'object') return null
    const list = Array.isArray(res.data.values)
      ? res.data.values
      : Array.isArray(res.data.issueTypes)
        ? res.data.issueTypes
        : null
    return list
  } catch {
    return null
  }
}

async function defaultFetchCreateMetaSplitFields(
  projectKey: string,
  issueTypeId: string,
): Promise<Record<string, RawCreateMetaField> | null> {
  try {
    const res = await jiraClient().get<{
      values?: Array<{ fieldId?: string; key?: string; required?: boolean; name?: string; hasDefaultValue?: boolean; allowedValues?: Array<{ name?: string; value?: string }> }>
      fields?: Array<{ fieldId?: string; key?: string; required?: boolean; name?: string; hasDefaultValue?: boolean; allowedValues?: Array<{ name?: string; value?: string }> }> | Record<string, RawCreateMetaField>
    }>(`/rest/api/2/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes/${encodeURIComponent(issueTypeId)}`, {
      params: { maxResults: 100 },
    })
    if (res.status >= 400 || !res.data || typeof res.data !== 'object') return null
    if (res.data.fields && !Array.isArray(res.data.fields) && typeof res.data.fields === 'object') {
      return res.data.fields
    }
    const list = Array.isArray(res.data.values)
      ? res.data.values
      : Array.isArray(res.data.fields)
        ? res.data.fields
        : null
    if (!list) return null
    const map: Record<string, RawCreateMetaField> = {}
    for (const entry of list) {
      const fid = (entry.fieldId ?? entry.key ?? '').trim()
      if (!fid) continue
      map[fid] = {
        required: entry.required,
        name: entry.name,
        hasDefaultValue: entry.hasDefaultValue,
        allowedValues: entry.allowedValues,
      }
    }
    return map
  } catch {
    return null
  }
}

async function defaultFetchCreateMetaLegacy(projectKey: string): Promise<RawJiraIssueTypeMeta[] | null> {
  try {
    const res = await jiraClient().get<{
      projects?: Array<{ key?: string; issuetypes?: RawJiraIssueTypeMeta[] }>
    }>('/rest/api/2/issue/createmeta', {
      params: { projectKeys: projectKey, expand: 'projects.issuetypes.fields' },
    })
    if (res.status >= 400 || !res.data || typeof res.data !== 'object') return null
    const project = (res.data.projects ?? []).find(
      (p) => (p.key ?? '').toUpperCase() === projectKey.toUpperCase(),
    ) ?? res.data.projects?.[0]
    return Array.isArray(project?.issuetypes) ? project.issuetypes : null
  } catch {
    return null
  }
}

async function defaultFetchProjectFallback(
  projectKey: string,
): Promise<{ issueTypes: RawJiraIssueTypeMeta[]; components: string[] } | null> {
  try {
    const res = await jiraClient().get<{
      issueTypes?: RawJiraIssueTypeMeta[]
      components?: Array<{ name?: string }>
    }>(`/rest/api/2/project/${encodeURIComponent(projectKey)}`)
    if (res.status >= 400 || !res.data || typeof res.data !== 'object') return null
    return {
      issueTypes: Array.isArray(res.data.issueTypes) ? res.data.issueTypes : [],
      components: (res.data.components ?? []).map((c) => (c.name ?? '').trim()).filter(Boolean),
    }
  } catch {
    return null
  }
}

async function defaultGetDailyTargetHours(): Promise<number> {
  try {
    const cfg = await readDailyConfig()
    return Number.isFinite(cfg.dailyTargetHours) && cfg.dailyTargetHours > 0 ? cfg.dailyTargetHours : 9
  } catch {
    return 9
  }
}

export async function getSubtaskCreateMeta(rawParentKey: string, io: SubtaskMetaIo = {}): Promise<SubtaskCreateMeta> {
  const parentKey = normalizeIssueKey(rawParentKey)
  const [parentIssue, dailyTargetHours] = await Promise.all([
    (io.getParentIssue ?? defaultGetParentForSubtasks)(parentKey),
    (io.getDailyTargetHours ?? defaultGetDailyTargetHours)().catch(() => 9),
  ])
  const projectKey = (parentIssue.fields.project?.key ?? parentKey.split('-')[0] ?? '').trim().toUpperCase()
  const parentSummary = (parentIssue.fields.summary ?? '').trim()
  const parentIssueType = (parentIssue.fields.issuetype?.name ?? '').trim()
  const inheritedComponents = (parentIssue.fields.components ?? []).map((c) => (c.name ?? '').trim()).filter(Boolean)
  const inheritedPriority = parentIssue.fields.priority?.name?.trim() || null
  const existingSubtasks = extractExistingSubtasks(parentIssue.fields.subtasks, io.buildIssueUrl ?? issueUrl)

  if (parentIssue.fields.issuetype?.subtask) {
    return {
      projectKey,
      parentKey,
      parentSummary,
      parentIssueType,
      dailyTargetHours,
      subtaskIssueTypes: [],
      defaultIssueTypeId: null,
      inheritedComponents,
      inheritedPriority,
      availableComponents: inheritedComponents,
      availablePriorities: inheritedPriority ? [inheritedPriority] : [],
      supportsTimetracking: false,
      requiredCustomFields: [],
      canCreate: false,
      warning: `${parentKey} vốn đã là Sub-task — Jira không cho phép tạo Sub-task lồng bên trong Sub-task.`,
      existingSubtasks,
    }
  }

  const [permCheck, splitTypes] = await Promise.all([
    (io.checkCreatePermission ?? defaultCheckCreatePermission)(projectKey),
    (io.fetchCreateMetaSplitTypes ?? defaultFetchCreateMetaSplitTypes)(projectKey),
  ])

  let rawTypes: RawJiraIssueTypeMeta[] = []
  let fieldsMap: Record<string, RawCreateMetaField> | undefined
  let projectComponents: string[] = []

  if (splitTypes && splitTypes.length > 0) {
    rawTypes = splitTypes
    const picked = pickDefaultSubtaskIssueType(extractSubtaskIssueTypes(rawTypes))
    if (picked) {
      const splitFields = await (io.fetchCreateMetaSplitFields ?? defaultFetchCreateMetaSplitFields)(projectKey, picked.id)
      if (splitFields) fieldsMap = splitFields
    }
  } else {
    const legacyTypes = await (io.fetchCreateMetaLegacy ?? defaultFetchCreateMetaLegacy)(projectKey)
    if (legacyTypes && legacyTypes.length > 0) {
      rawTypes = legacyTypes
      const picked = pickDefaultSubtaskIssueType(extractSubtaskIssueTypes(rawTypes))
      if (picked) {
        const matched = rawTypes.find((item) => String(item.id ?? '') === picked.id)
        if (matched?.fields) fieldsMap = matched.fields
      }
    } else {
      const fallback = await (io.fetchProjectFallback ?? defaultFetchProjectFallback)(projectKey)
      if (fallback) {
        rawTypes = fallback.issueTypes
        projectComponents = fallback.components
      }
    }
  }

  const subtaskIssueTypes = extractSubtaskIssueTypes(rawTypes)
  const defaultType = pickDefaultSubtaskIssueType(subtaskIssueTypes)
  const fieldMeta = inspectSubtaskCreateFields(fieldsMap)

  const canCreate = permCheck !== false && subtaskIssueTypes.length > 0
  let warning: string | null = null
  if (permCheck === false) {
    warning = `Tài khoản Jira hiện tại chưa có quyền CREATE_ISSUES trong project ${projectKey}.`
  } else if (subtaskIssueTypes.length === 0) {
    warning = `Không tìm thấy loại issue Sub-task nào trong project ${projectKey}. Kiểm tra cấu hình Issue Type Scheme trên Jira.`
  } else if (fieldMeta.requiredCustomFields.length > 0) {
    const names = fieldMeta.requiredCustomFields.map((f) => `${f.name} (${f.key})`).join(', ')
    warning = `Project ${projectKey} có trường bắt buộc bổ sung trên màn hình tạo Sub-task: ${names}.`
  }

  return {
    projectKey,
    parentKey,
    parentSummary,
    parentIssueType,
    dailyTargetHours,
    subtaskIssueTypes,
    defaultIssueTypeId: defaultType?.id ?? null,
    inheritedComponents,
    inheritedPriority,
    availableComponents: [...new Set([...fieldMeta.availableComponents, ...projectComponents, ...inheritedComponents])],
    availablePriorities: [...new Set([...fieldMeta.availablePriorities, ...(inheritedPriority ? [inheritedPriority] : [])])],
    supportsTimetracking: fieldMeta.supportsTimetracking,
    requiredCustomFields: fieldMeta.requiredCustomFields,
    canCreate,
    warning,
    existingSubtasks,
  }
}

export async function createBulkSubtasks(
  rawParentKey: string,
  input: {
    issueTypeId?: string | null
    inheritComponents?: boolean
    inheritPriority?: boolean
    items: BulkSubtaskItemInput[]
  },
  io: BulkSubtasksIo = {},
): Promise<BulkCreateSubtasksResult> {
  const parentKey = normalizeIssueKey(rawParentKey)
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new ApiError(400, 'Cần ít nhất 1 Sub-task để tạo trên Jira')
  }
  if (input.items.length > 30) {
    throw new ApiError(400, 'Tối đa 30 Sub-task mỗi đợt tạo để đảm bảo an toàn với Jira')
  }

  return withActiveSubmission(async () => {
    const meta = await getSubtaskCreateMeta(parentKey, io)
    if (!meta.canCreate && !input.issueTypeId?.trim()) {
      throw new ApiError(400, meta.warning || `Không thể tạo Sub-task cho ${parentKey}`)
    }

    const issueTypeId = input.issueTypeId?.trim() || meta.defaultIssueTypeId || ''
    if (!issueTypeId) {
      throw new ApiError(400, `Không xác định được issuetype Sub-task cho project ${meta.projectKey}`)
    }

    const runCreate =
      io.createIssue ??
      (async (fields: Record<string, unknown>) => {
        const res = await jiraClient().post('/rest/api/2/issue', { fields })
        return { status: res.status, data: res.data }
      })
    const runSetEstimate = io.setEstimate ?? setOriginalEstimate
    const runRecordMutation = io.recordMutation ?? recordLocalMutation
    const runtimeSecrets = (io.runtimeSecrets ?? collectRuntimeSecretsList)()
    const makeUrl = io.buildIssueUrl ?? issueUrl

    const inheritComponents = input.inheritComponents !== false
    const inheritPriority = input.inheritPriority !== false
    let supportsTimetracking = meta.supportsTimetracking

    const results: BulkSubtaskItemResult[] = []
    let createdCount = 0
    let failedCount = 0

    for (let index = 0; index < input.items.length; index += 1) {
      const item = input.items[index]!
      const summaryTrim = item.summary?.trim() ?? ''
      if (!summaryTrim) {
        failedCount += 1
        results.push({
          index,
          ok: false,
          summary: '',
          error: 'Tiêu đề Sub-task không được để trống',
        })
        continue
      }

      const built = buildSubtaskCreateFields({
        projectKey: meta.projectKey,
        parentKey,
        issueTypeId,
        item,
        inheritedComponents: inheritComponents ? meta.inheritedComponents : [],
        inheritedPriority: inheritPriority ? meta.inheritedPriority : null,
        includeTimetracking: supportsTimetracking,
        runtimeSecrets,
      })

      try {
        let res = await runCreate(built.fields)
        let deferredEstimate = Boolean(built.normalizedEstimate && !supportsTimetracking)

        if (
          res.status === 400 &&
          built.normalizedEstimate &&
          built.fields.timetracking &&
          isTimetrackingScreenError(res.data, '')
        ) {
          supportsTimetracking = false
          deferredEstimate = true
          const retryFields = { ...built.fields }
          delete retryFields.timetracking
          res = await runCreate(retryFields)
        }

        if (res.status >= 400) {
          failedCount += 1
          results.push({
            index,
            ok: false,
            summary: built.redactedSummary,
            error: formatJiraCreateError(res.status, res.data, `Jira trả lỗi HTTP ${res.status}`),
          })
          continue
        }

        const createdKey =
          res.data && typeof res.data === 'object' && typeof (res.data as { key?: unknown }).key === 'string'
            ? (res.data as { key: string }).key.trim().toUpperCase()
            : ''
        if (!createdKey) {
          failedCount += 1
          results.push({
            index,
            ok: false,
            summary: built.redactedSummary,
            error: 'Jira không trả về mã issue sau khi tạo Sub-task',
          })
          continue
        }

        runRecordMutation(createdKey, { touched: true })
        let estimateApplied: string | null = built.normalizedEstimate && !deferredEstimate ? built.normalizedEstimate : null
        let estimateWarning: string | null = null

        if (deferredEstimate && built.normalizedEstimate) {
          const secs = jiraEstimateToSeconds(built.normalizedEstimate)
          if (secs) {
            try {
              estimateApplied = await runSetEstimate(createdKey, secs)
            } catch (estErr) {
              estimateWarning = `Đã tạo ${createdKey} nhưng không đặt được Original Estimate (${built.normalizedEstimate}): ${estErr instanceof Error ? estErr.message : String(estErr)}`
            }
          }
        }

        createdCount += 1
        results.push({
          index,
          ok: true,
          key: createdKey,
          url: makeUrl(createdKey),
          summary: built.redactedSummary,
          estimateApplied,
          estimateWarning,
          error: null,
        })
      } catch (error) {
        failedCount += 1
        const errObj = error as { response?: { status?: number; data?: unknown }; message?: string }
        const message = errObj.response
          ? formatJiraCreateError(errObj.response.status ?? 500, errObj.response.data, errObj.message ?? 'Lỗi gọi Jira')
          : error instanceof Error
            ? error.message
            : 'Lỗi không xác định khi tạo Sub-task'
        results.push({
          index,
          ok: false,
          summary: built.redactedSummary,
          error: message,
        })
      }
    }

    if (createdCount > 0) {
      runRecordMutation(parentKey, { touched: true })
    }

    return {
      parentKey,
      projectKey: meta.projectKey,
      issueTypeId,
      total: input.items.length,
      createdCount,
      failedCount,
      results,
    }
  })
}

export type MergeExistingSubtasksIo = BulkSubtasksIo & {
  fetchIssueDetail?: (key: string) => Promise<JiraIssue>
  fetchIssueWorklogs?: (key: string) => Promise<WorklogEntry[]>
  fetchIssuePermissions?: (key: string) => Promise<{ canEdit: boolean; canTransition: boolean }>
  fetchTransitions?: (key: string) => Promise<JiraTransition[]>
  updateIssue?: (key: string, fields: Record<string, unknown>) => Promise<{ status: number; data: unknown }>
  transitionIssue?: (key: string, transitionId: string) => Promise<void>
  addComment?: (key: string, body: string) => Promise<void>
  linkIssues?: (inwardKey: string, outwardKey: string) => Promise<void>
}

async function defaultFetchSubtaskMergeDetail(key: string): Promise<JiraIssue> {
  const res = await jiraClient().get<JiraIssue>(`/rest/api/2/issue/${encodeURIComponent(key)}`, {
    params: {
      fields: 'summary,description,status,issuetype,priority,parent,components,labels,timetracking,attachment,worklog',
      expand: 'renderedFields',
    },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  return res.data
}

async function defaultFetchIssueMergePermissions(key: string): Promise<{ canEdit: boolean; canTransition: boolean }> {
  try {
    const res = await jiraClient().get<{
      permissions?: Record<string, { havePermission?: boolean } | undefined>
    }>('/rest/api/2/mypermissions', {
      params: { issueKey: key, permissions: 'EDIT_ISSUES,TRANSITION_ISSUES' },
    })
    if (res.status >= 400 || !res.data || typeof res.data !== 'object') {
      return { canEdit: true, canTransition: true }
    }
    const perms = res.data.permissions ?? {}
    return {
      canEdit: perms.EDIT_ISSUES !== undefined ? Boolean(perms.EDIT_ISSUES?.havePermission) : true,
      canTransition: perms.TRANSITION_ISSUES !== undefined ? Boolean(perms.TRANSITION_ISSUES?.havePermission) : true,
    }
  } catch {
    return { canEdit: true, canTransition: true }
  }
}

async function defaultLinkMergedIssues(inwardKey: string, outwardKey: string): Promise<void> {
  const client = jiraClient()
  let linkTypeName = 'Relates'
  const typesRes = await client
    .get<{ issueLinkTypes?: Array<{ name?: string; inward?: string; outward?: string }> }>('/rest/api/2/issueLinkType')
    .catch(() => null)
  if (typesRes && typesRes.status < 400 && Array.isArray(typesRes.data?.issueLinkTypes)) {
    const picked = pickRelateLinkTypeName(typesRes.data.issueLinkTypes)
    if (!picked) {
      throw new ApiError(400, 'Jira chưa bật hoặc không có loại Issue Link nào khả dụng')
    }
    linkTypeName = picked
  }
  const res = await client.post('/rest/api/2/issueLink', {
    type: { name: linkTypeName },
    inwardIssue: { key: inwardKey },
    outwardIssue: { key: outwardKey },
  })
  if (res.status >= 400) throw axiosFailure(res.status, res.data)
  recordLocalMutation(inwardKey, { touched: true })
  recordLocalMutation(outwardKey, { touched: true })
}

export async function previewMergeExistingSubtasks(
  rawParentKey: string,
  rawKeys: readonly string[],
  io: MergeExistingSubtasksIo = {},
): Promise<MergeExistingSubtasksPreviewResponse> {
  const parentKey = normalizeIssueKey(rawParentKey)
  const uniqueKeys: string[] = []
  const seen = new Set<string>()
  for (const raw of rawKeys ?? []) {
    const k = normalizeIssueKey(raw)
    if (seen.has(k)) continue
    seen.add(k)
    uniqueKeys.push(k)
  }
  if (uniqueKeys.length < 2) {
    throw new ApiError(400, 'Cần chọn ít nhất 2 Sub-task để gộp')
  }
  if (uniqueKeys.length > 20) {
    throw new ApiError(400, 'Tối đa 20 Sub-task mỗi lượt gộp')
  }

  const runFetchDetail = io.fetchIssueDetail ?? defaultFetchSubtaskMergeDetail
  const runFetchPerms = io.fetchIssuePermissions ?? defaultFetchIssueMergePermissions
  const runFetchTransitions = io.fetchTransitions ?? getTransitions
  const makeUrl = io.buildIssueUrl ?? issueUrl
  const secrets = (io.runtimeSecrets ?? collectRuntimeSecretsList)()
  const dailyTargetHours = await (io.getDailyTargetHours ?? defaultGetDailyTargetHours)().catch(() => 9)

  const warnings: string[] = []
  const sources = await mapPool(uniqueKeys, 4, async (key): Promise<MergeSubtaskPreviewSource> => {
    const [issue, perms, transitions] = await Promise.all([
      runFetchDetail(key),
      runFetchPerms(key).catch(() => ({ canEdit: true, canTransition: true })),
      runFetchTransitions(key).catch(() => [] as JiraTransition[]),
    ])

    const actualParent = issue.fields.parent?.key?.trim().toUpperCase() || null
    if (actualParent && actualParent !== parentKey) {
      throw new ApiError(400, `${key} thuộc parent ${actualParent}, không thuộc ${parentKey}`)
    }

    const worklogs = io.fetchIssueWorklogs
      ? await io.fetchIssueWorklogs(key).catch(() => [])
      : null
    const worklogCount = worklogs !== null ? worklogs.length : typeof issue.fields.worklog?.total === 'number' ? issue.fields.worklog.total : 0
    const timeSpentSeconds =
      typeof issue.fields.timetracking?.timeSpentSeconds === 'number'
        ? issue.fields.timetracking.timeSpentSeconds
        : worklogs
          ? worklogs.reduce((sum, w) => sum + w.timeSpentSeconds, 0)
          : 0

    const suggestedClose = pickCloseMergeTransition(transitions)

    return {
      key,
      summary: (issue.fields.summary ?? '').trim(),
      status: (issue.fields.status?.name ?? '').trim(),
      statusCategory: issue.fields.status?.statusCategory?.key ?? null,
      issueType: (issue.fields.issuetype?.name ?? 'Sub-task').trim() || 'Sub-task',
      url: makeUrl(key),
      descriptionMarkdown: descriptionMarkdown(issue),
      originalEstimate: nullableText(issue.fields.timetracking?.originalEstimate),
      originalEstimateSeconds: nullableSeconds(issue.fields.timetracking?.originalEstimateSeconds),
      timeSpentSeconds,
      worklogCount,
      attachmentCount: Array.isArray(issue.fields.attachment) ? issue.fields.attachment.length : 0,
      components: (issue.fields.components ?? []).map((c) => (c.name ?? '').trim()).filter(Boolean),
      priority: nullableText(issue.fields.priority?.name),
      labels: Array.isArray(issue.fields.labels)
        ? issue.fields.labels.map((l) => String(l).trim()).filter(Boolean)
        : [],
      canEdit: perms.canEdit,
      canTransition: perms.canTransition,
      transitions,
      suggestedCloseTransitionId: suggestedClose?.id ?? null,
    }
  })

  // Prefer keeping the source that already has worklogs/attachments or is actively In Progress
  const rankedTarget = [...sources].sort((a, b) => {
    const score = (s: MergeSubtaskPreviewSource) =>
      (s.timeSpentSeconds > 0 ? 100 : 0) +
      (s.attachmentCount > 0 ? 50 : 0) +
      (s.statusCategory === 'indeterminate' ? 20 : 0) +
      (s.canEdit ? 5 : 0)
    return score(b) - score(a)
  })
  const defaultTargetKey = rankedTarget[0]?.key ?? sources[0]?.key ?? null

  for (const s of sources) {
    if (s.worklogCount > 0 || s.timeSpentSeconds > 0) {
      warnings.push(
        `${s.key} đã có ${s.worklogCount || 1} worklog (${Math.round((s.timeSpentSeconds / 3600) * 10) / 10}h) — nên chọn ${s.key} làm Sub-task Đích (giữ lại) hoặc giữ nguyên trạng thái lịch sử.`,
      )
    }
    if (s.attachmentCount > 0) {
      warnings.push(`${s.key} đang có ${s.attachmentCount} file đính kèm — giữ trạng thái đóng giúp bảo toàn đính kèm trên Jira.`)
    }
    if (!s.canTransition) {
      warnings.push(`Tài khoản hiện tại chưa có quyền chuyển trạng thái (TRANSITION_ISSUES) trên ${s.key}.`)
    }
  }

  const combinedComponents = [...new Set(sources.flatMap((s) => s.components))]
  const combinedLabels = [...new Set(sources.flatMap((s) => s.labels))]
  const suggestedPriority = sources.find((s) => s.key === defaultTargetKey)?.priority ?? sources.find((s) => s.priority)?.priority ?? null
  const totalOriginalEstimate = sumSubtaskOriginalEstimates(sources)
  const totalOriginalEstimateSeconds = sumSubtaskOriginalEstimateSeconds(sources)
  const exceedsOneDayLimit = totalOriginalEstimateSeconds > Math.round(dailyTargetHours * 3600)

  if (exceedsOneDayLimit && totalOriginalEstimate) {
    warnings.push(
      `Tổng estimate sau khi gộp (${totalOriginalEstimate}) vượt quá 1 ngày làm việc được cấu hình (${dailyTargetHours}h) — khuyến nghị giữ lại tối thiểu 2 Sub-task.`,
    )
  }

  return {
    parentKey,
    dailyTargetHours,
    defaultTargetKey,
    sources,
    suggestedSummary: buildMergedSubtaskSummary(sources, defaultTargetKey),
    suggestedDescription: buildMergedSubtaskDescription(sources, defaultTargetKey, secrets),
    totalOriginalEstimate,
    totalOriginalEstimateSeconds,
    exceedsOneDayLimit,
    combinedComponents,
    combinedLabels,
    suggestedPriority,
    warnings: [...new Set(warnings)],
  }
}

export type ExecuteMergeExistingSubtasksInput = {
  targetMode: 'existing' | 'new'
  targetKey?: string | null
  sourceKeys: string[]
  mergedSummary: string
  mergedDescription?: string
  mergedOriginalEstimate?: string | null
  issueTypeId?: string | null
  components?: string[]
  priority?: string | null
  labels?: string[]
  assignee?: AssigneeTargetInput | null
  closeSources?: boolean
  sourceTransitions?: Record<string, string>
  addCommentToSources?: boolean
  linkSources?: boolean
}

export async function executeMergeExistingSubtasks(
  rawParentKey: string,
  input: ExecuteMergeExistingSubtasksInput,
  io: MergeExistingSubtasksIo = {},
): Promise<MergeExistingSubtasksResult> {
  const parentKey = normalizeIssueKey(rawParentKey)
  const sourceKeys = [...new Set((input.sourceKeys ?? []).map((k) => normalizeIssueKey(k)))]
  const mergedSummary = input.mergedSummary?.trim() ?? ''
  if (!mergedSummary) {
    throw new ApiError(400, 'Tiêu đề Sub-task sau khi gộp không được để trống')
  }

  let existingTargetKey: string | null = null
  if (input.targetMode === 'existing') {
    if (!input.targetKey?.trim()) {
      throw new ApiError(400, 'Cần chọn Sub-task Đích để giữ lại khi gộp')
    }
    existingTargetKey = normalizeIssueKey(input.targetKey)
    if (sourceKeys.includes(existingTargetKey)) {
      throw new ApiError(400, `Sub-task Đích ${existingTargetKey} không thể nằm trong danh sách Sub-task nguồn bị đóng`)
    }
    if (sourceKeys.length < 1) {
      throw new ApiError(400, 'Cần ít nhất 1 Sub-task nguồn để gộp vào Sub-task Đích')
    }
  } else if (sourceKeys.length < 2) {
    throw new ApiError(400, 'Khi tạo Sub-task mới để gộp, cần chọn ít nhất 2 Sub-task nguồn')
  }

  return withActiveSubmission(async () => {
    const runUpdateIssue =
      io.updateIssue ??
      (async (key: string, fields: Record<string, unknown>) => {
        const res = await jiraClient().put(`/rest/api/2/issue/${encodeURIComponent(key)}`, { fields })
        return { status: res.status, data: res.data }
      })
    const runSetEstimate = io.setEstimate ?? setOriginalEstimate
    const runGetTransitions = io.fetchTransitions ?? getTransitions
    const runTransition = io.transitionIssue ?? transitionIssue
    const runAddComment = io.addComment ?? addComment
    const runLink = io.linkIssues ?? defaultLinkMergedIssues
    const runRecordMutation = io.recordMutation ?? recordLocalMutation
    const secrets = (io.runtimeSecrets ?? collectRuntimeSecretsList)()
    const makeUrl = io.buildIssueUrl ?? issueUrl

    const warnings: string[] = []
    let targetKey = existingTargetKey
    let targetUrl: string | null = targetKey ? makeUrl(targetKey) : null
    let targetCreated = false
    let updatedTarget = false
    let estimateApplied: string | null = null
    let estimateWarning: string | null = null

    if (input.targetMode === 'new') {
      const bulk = await createBulkSubtasks(
        parentKey,
        {
          issueTypeId: input.issueTypeId,
          inheritComponents: input.components === undefined,
          inheritPriority: input.priority === undefined,
          items: [
            {
              summary: mergedSummary,
              description: input.mergedDescription ?? '',
              originalEstimate: input.mergedOriginalEstimate,
              components: input.components,
              priority: input.priority,
              labels: input.labels,
              assignee: input.assignee,
            },
          ],
        },
        io,
      )
      const created = bulk.results[0]
      if (!created?.ok || !created.key) {
        throw new ApiError(400, created?.error || 'Không tạo được Sub-task mới để gộp')
      }
      targetKey = created.key
      targetUrl = created.url ?? makeUrl(created.key)
      targetCreated = true
      updatedTarget = true
      estimateApplied = created.estimateApplied ?? null
      estimateWarning = created.estimateWarning ?? null
      if (estimateWarning) warnings.push(estimateWarning)
    } else if (targetKey) {
      // Preserve existing remainingEstimate when target already has worklogs on Jira DC
      let preserveRemainingEstimate: string | null = null
      const targetDetail = io.fetchIssueDetail
        ? await io.fetchIssueDetail(targetKey).catch(() => null)
        : !io.updateIssue
          ? await defaultFetchSubtaskMergeDetail(targetKey).catch(() => null)
          : null
      if (targetDetail) {
        const spent = nullableSeconds(targetDetail.fields.timetracking?.timeSpentSeconds) ?? 0
        const worklogCount = typeof targetDetail.fields.worklog?.total === 'number' ? targetDetail.fields.worklog.total : 0
        const existingRemaining = nullableText(targetDetail.fields.timetracking?.remainingEstimate)
        if ((spent > 0 || worklogCount > 0) && existingRemaining) {
          preserveRemainingEstimate = existingRemaining
        }
      }

      const built = buildTargetMergeFields({
        summary: mergedSummary,
        description: input.mergedDescription ?? '',
        originalEstimate: input.mergedOriginalEstimate,
        preserveRemainingEstimate,
        components: input.components,
        priority: input.priority,
        labels: input.labels,
        includeTimetracking: true,
        runtimeSecrets: secrets,
      })

      let updateRes = await runUpdateIssue(targetKey, built.fields)
      let deferredEstimate = false

      if (
        updateRes.status === 400 &&
        built.normalizedEstimate &&
        built.fields.timetracking &&
        isTimetrackingScreenError(updateRes.data, '')
      ) {
        deferredEstimate = true
        const retryFields = { ...built.fields }
        delete retryFields.timetracking
        updateRes = await runUpdateIssue(targetKey, retryFields)
      }

      if (updateRes.status >= 400) {
        throw new ApiError(
          updateRes.status >= 500 ? 502 : 400,
          formatJiraCreateError(updateRes.status, updateRes.data, `Không cập nhật được ${targetKey}`),
        )
      }

      updatedTarget = true
      runRecordMutation(targetKey, { touched: true })

      if (built.normalizedEstimate && !deferredEstimate) {
        estimateApplied = built.normalizedEstimate
      } else if (deferredEstimate && built.normalizedEstimate) {
        const secs = jiraEstimateToSeconds(built.normalizedEstimate)
        if (secs) {
          try {
            estimateApplied = await runSetEstimate(targetKey, secs, { preserveRemainingEstimate })
          } catch (estErr) {
            estimateWarning = `Đã cập nhật ${targetKey} nhưng chưa đặt được Original Estimate (${built.normalizedEstimate}): ${estErr instanceof Error ? estErr.message : String(estErr)}`
            warnings.push(estimateWarning)
          }
        }
      }
    }

    if (!targetKey) {
      throw new ApiError(500, 'Không xác định được mã Sub-task Đích sau khi gộp')
    }

    // Only close / comment / link source Sub-tasks after Target create/update succeeded
    const closeSources = input.closeSources !== false
    const addCommentToSources = input.addCommentToSources !== false
    const linkSources = input.linkSources !== false
    const commentText = buildSourceMergeComment(targetKey, parentKey, secrets)
    const sourceResults: MergeSourceActionResult[] = []

    for (const sourceKey of sourceKeys) {
      let commented = false
      let transitioned = false
      let targetStatusName: string | null = null
      let linked = false
      const itemWarnings: string[] = []
      let itemError: string | null = null

      if (addCommentToSources) {
        try {
          await runAddComment(sourceKey, commentText)
          commented = true
        } catch (err) {
          itemWarnings.push(`Không gửi được comment: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      if (closeSources) {
        try {
          let tid = input.sourceTransitions?.[sourceKey]?.trim() || ''
          if (!tid) {
            const available = await runGetTransitions(sourceKey)
            const picked = pickCloseMergeTransition(available)
            if (picked) {
              tid = picked.id
              targetStatusName = picked.toName ?? picked.name
            } else {
              itemError = `Không tìm thấy transition đóng phù hợp cho ${sourceKey}`
            }
          } else {
            const available = await runGetTransitions(sourceKey).catch(() => [] as JiraTransition[])
            const matched = available.find((t) => t.id === tid)
            targetStatusName = matched?.toName ?? matched?.name ?? null
          }

          if (tid) {
            await runTransition(sourceKey, tid)
            transitioned = true
          }
        } catch (err) {
          itemError = `Không chuyển trạng thái được: ${err instanceof Error ? err.message : String(err)}`
        }
      }

      if (linkSources) {
        try {
          await runLink(sourceKey, targetKey)
          linked = true
        } catch (err) {
          const msg = `Chưa gắn issue link (${sourceKey} → ${targetKey}): ${err instanceof Error ? err.message : String(err)}`
          itemWarnings.push(msg)
          warnings.push(msg)
        }
      }

      if (transitioned) {
        runRecordMutation(sourceKey, { status: null })
      } else if (commented || linked) {
        runRecordMutation(sourceKey, { touched: true })
      }

      sourceResults.push({
        key: sourceKey,
        url: makeUrl(sourceKey),
        transitioned,
        targetStatusName,
        commented,
        linked,
        warning: itemWarnings.length > 0 ? itemWarnings.join(' · ') : null,
        error: itemError,
      })
    }

    runRecordMutation(parentKey, { touched: true })

    return {
      ok: sourceResults.every((r) => !r.error),
      parentKey,
      targetMode: input.targetMode,
      targetKey,
      targetUrl,
      targetCreated,
      updatedTarget,
      estimateApplied,
      estimateWarning,
      sourceResults,
      warnings,
    }
  })
}
