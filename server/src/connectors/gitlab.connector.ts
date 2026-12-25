import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AxiosInstance } from 'axios'
import { getConfig } from '../config'
import { readWorkflowPolicy } from '../services/workflow-policy.service'
import { ApiError, axiosFailure, createGitLabPatClient } from '../utils/http'

const execFileAsync = promisify(execFile)

export type ParsedGitRemote = {
  host: string
  port?: string
  projectPath: string
  encodedPath: string
}

export type GitLabUserInfo = {
  id: number
  username: string
  name: string
  webUrl?: string
  host: string
}

export type GitLabResolvedProject = {
  projectId: string
  pathWithNamespace: string
  webUrl: string
  defaultBranch?: string
  host: string
}

export type GitLabMergeRequestSummary = {
  iid: number
  id: number
  title: string
  description: string
  state: 'opened' | 'merged' | 'closed' | string
  sourceBranch: string
  targetBranch: string
  webUrl: string
  mergeStatus?: string
  detailedMergeStatus?: string
  hasConflicts: boolean
  draft?: boolean
  mergeCommitSha: string | null
  createdAt?: string
  updatedAt?: string
}

export type GitLabMergeRequestInspection = GitLabMergeRequestSummary & {
  approvalsCount: number
  approvalsRequired: number
  approved: boolean
  unresolvedDiscussionsCount: number
  pipeline: {
    id: number
    status: string
    webUrl: string
  } | null
}

export type GitLabTagResult = {
  name: string
  targetCommitSha: string | null
  message: string
  alreadyExisted: boolean
}

export type GitLabRevertResult = {
  mrIid: number
  webUrl: string
  branchName: string
  revertedCommitSha: string
}

type CachedProjectEntry = {
  value: GitLabResolvedProject
  expiresAt: number
}

const PROJECT_CACHE_TTL_MS = 10 * 60 * 1000
const projectCache = new Map<string, CachedProjectEntry>()

export function clearGitLabConnectorCache(): void {
  projectCache.clear()
}

function cleanProjectPath(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^\/+/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\\') || /\s/.test(cleaned) || !cleaned.includes('/')) {
    throw new ApiError(400, `Đường dẫn GitLab project từ remote không hợp lệ: "${raw}"`)
  }
  return cleaned
}

/**
 * Pure helper parse cả SSH (`git@host:group/sub/repo.git`, `ssh://git@host:port/group/repo.git`)
 * lẫn HTTPS/HTTP (`https://host/group/repo.git` hoặc không `.git`).
 */
export function parseGitRemoteUrl(remoteUrl: string): ParsedGitRemote {
  const raw = remoteUrl.trim()
  if (!raw) {
    throw new ApiError(400, 'Remote URL trống')
  }

  // 1. SCP-style SSH: git@gitlab.example.com:group/sub/repo.git
  const scpMatch = /^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+):([^/\s][^\s]*)$/.exec(raw)
  if (scpMatch && !/^[a-z]+:\/\//i.test(raw)) {
    const host = scpMatch[1]!.toLowerCase()
    const projectPath = cleanProjectPath(scpMatch[2]!)
    return {
      host,
      projectPath,
      encodedPath: encodeURIComponent(projectPath),
    }
  }

  // Reject literal path traversal before WHATWG URL normalizes dot segments
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)|%2e%2e/i.test(raw)) {
    throw new ApiError(400, `Đường dẫn GitLab project từ remote không hợp lệ: "${remoteUrl}"`)
  }

  // 2. Standard URL: ssh://git@host:2222/group/repo.git | https://host/group/repo.git
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new ApiError(400, `Không phân tích được Git remote URL: "${remoteUrl}"`)
  }

  const protocol = parsed.protocol.toLowerCase()
  if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'ssh:') {
    throw new ApiError(400, `Giao thức remote không hỗ trợ: ${parsed.protocol}`)
  }

  const host = parsed.hostname.toLowerCase()
  if (!host) {
    throw new ApiError(400, `Thiếu hostname trong Git remote URL: "${remoteUrl}"`)
  }

  const projectPath = cleanProjectPath(parsed.pathname)
  return {
    host,
    port: parsed.port || undefined,
    projectPath,
    encodedPath: encodeURIComponent(projectPath),
  }
}

export type GitLabClientFactory = (baseUrl: string, pat: string, allowSelfSignedSsl: boolean) => AxiosInstance

export type GitLabRuntimeConfig = {
  configured: boolean
  baseUrl: string
  pat: string
  allowSelfSignedSsl: boolean
  host: string | null
}

export function resolveGitLabRuntimeConfig(): GitLabRuntimeConfig {
  const cfg = getConfig()
  const policyBaseUrl = (() => {
    try {
      return readWorkflowPolicy().gitlab.baseUrl
    } catch {
      return ''
    }
  })()
  const baseUrl = (cfg.gitlabBaseUrl || policyBaseUrl || '').trim().replace(/\/+$/, '')
  const pat = (cfg.gitlabPat || '').trim()
  let host: string | null = null
  if (baseUrl) {
    try {
      host = new URL(baseUrl).hostname.toLowerCase()
    } catch {
      host = null
    }
  }
  return {
    configured: Boolean(baseUrl && pat && host),
    baseUrl,
    pat,
    allowSelfSignedSsl: cfg.allowSelfSignedSsl,
    host,
  }
}

function getClientOrThrow(
  override?: { baseUrl?: string; pat?: string; allowSelfSignedSsl?: boolean; clientFactory?: GitLabClientFactory },
): { client: AxiosInstance; runtime: GitLabRuntimeConfig } {
  const runtime = resolveGitLabRuntimeConfig()
  const baseUrl = (override?.baseUrl ?? runtime.baseUrl).trim().replace(/\/+$/, '')
  const pat = (override?.pat ?? runtime.pat).trim()
  const allowSsl = override?.allowSelfSignedSsl ?? runtime.allowSelfSignedSsl
  if (!baseUrl || !pat) {
    throw new ApiError(400, 'Chưa cấu hình GITLAB_BASE_URL hoặc GITLAB_PAT.')
  }
  const factory = override?.clientFactory ?? createGitLabPatClient
  return {
    client: factory(baseUrl, pat, allowSsl),
    runtime: {
      ...runtime,
      configured: true,
      baseUrl,
      pat,
      allowSelfSignedSsl: allowSsl,
      host: new URL(baseUrl).hostname.toLowerCase(),
    },
  }
}

export async function probeGitLabPat(
  input: {
    baseUrl: string
    pat: string
    allowSelfSignedSsl: boolean
    clientFactory?: GitLabClientFactory
  },
): Promise<GitLabUserInfo> {
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
  let host = ''
  try {
    const parsed = new URL(baseUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('bad protocol')
    }
    host = parsed.hostname.toLowerCase()
  } catch {
    throw new ApiError(400, 'GitLab Base URL không hợp lệ (chỉ nhận http:// hoặc https://)')
  }

  const client = (input.clientFactory ?? createGitLabPatClient)(baseUrl, input.pat, input.allowSelfSignedSsl)
  let res
  try {
    res = await client.get<{ id?: number; username?: string; name?: string; web_url?: string }>('/api/v4/user')
  } catch (error) {
    const err = error as { code?: string; message?: string }
    throw axiosFailure(0, err.message, err.code, [input.pat])
  }
  if (res.status >= 400) {
    throw axiosFailure(res.status, res.data, undefined, [input.pat])
  }
  if (!res.data?.username) {
    throw new ApiError(502, 'Phản hồi GitLab /api/v4/user không hợp lệ.')
  }
  return {
    id: res.data.id ?? 0,
    username: res.data.username,
    name: res.data.name || res.data.username,
    webUrl: res.data.web_url,
    host,
  }
}

export async function readGitOriginRemoteUrl(repoPath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoPath,
      windowsHide: true,
      timeout: 15_000,
      shell: false,
    })
    return (stdout ?? '').trim()
  } catch (error) {
    const err = error as { stderr?: string; message?: string }
    throw new ApiError(
      400,
      `Không đọc được remote origin của repo "${repoPath}": ${(err.stderr || err.message || 'git remote lỗi').trim()}`,
    )
  }
}

export async function resolveGitLabProjectId(
  repoPath: string,
  options?: {
    repoId?: string
    remoteUrlOverride?: string
    baseUrl?: string
    pat?: string
    allowSelfSignedSsl?: boolean
    clientFactory?: GitLabClientFactory
  },
): Promise<GitLabResolvedProject> {
  const { client, runtime } = getClientOrThrow(options)
  const remoteUrl = options?.remoteUrlOverride ?? (await readGitOriginRemoteUrl(repoPath))
  const parsed = parseGitRemoteUrl(remoteUrl)

  if (runtime.host && parsed.host !== runtime.host) {
    throw new ApiError(
      400,
      `Remote origin (${parsed.host}) không khớp GitLab URL đã cấu hình (${runtime.host}).`,
    )
  }

  // Check manual mapping in workflow-policy.json first if repoId provided
  let mappedId = ''
  if (options?.repoId) {
    try {
      mappedId = readWorkflowPolicy().gitlab.projectMappings[options.repoId]?.trim() || ''
    } catch {
      mappedId = ''
    }
  }

  const cacheKey = `${runtime.baseUrl}|${parsed.projectPath}|${mappedId}`
  const now = Date.now()
  const hit = projectCache.get(cacheKey)
  if (hit && hit.expiresAt > now) {
    return hit.value
  }

  const lookupTarget = mappedId ? encodeURIComponent(mappedId) : parsed.encodedPath
  const res = await client.get<{
    id?: number | string
    path_with_namespace?: string
    web_url?: string
    default_branch?: string
  }>(`/api/v4/projects/${lookupTarget}`)

  if (res.status >= 400 || !res.data?.id) {
    throw axiosFailure(res.status, res.data, undefined, [runtime.pat])
  }

  const resolved: GitLabResolvedProject = {
    projectId: String(res.data.id),
    pathWithNamespace: res.data.path_with_namespace || parsed.projectPath,
    webUrl: res.data.web_url || `${runtime.baseUrl}/${parsed.projectPath}`,
    defaultBranch: res.data.default_branch,
    host: parsed.host,
  }
  projectCache.set(cacheKey, { value: resolved, expiresAt: now + PROJECT_CACHE_TTL_MS })
  return resolved
}

type RawMr = {
  iid?: number
  id?: number
  title?: string
  description?: string
  state?: string
  source_branch?: string
  target_branch?: string
  web_url?: string
  merge_status?: string
  detailed_merge_status?: string
  has_conflicts?: boolean
  merge_commit_sha?: string | null
  created_at?: string
  updated_at?: string
}

function mapRawMr(raw: RawMr): GitLabMergeRequestSummary {
  return {
    iid: raw.iid ?? 0,
    id: raw.id ?? 0,
    title: raw.title ?? '',
    description: raw.description ?? '',
    state: raw.state ?? 'opened',
    sourceBranch: raw.source_branch ?? '',
    targetBranch: raw.target_branch ?? '',
    webUrl: raw.web_url ?? '',
    mergeStatus: raw.merge_status,
    detailedMergeStatus: raw.detailed_merge_status,
    hasConflicts: Boolean(raw.has_conflicts) || raw.detailed_merge_status === 'conflict',
    draft: Boolean((raw as { draft?: boolean; work_in_progress?: boolean }).draft ?? (raw as { work_in_progress?: boolean }).work_in_progress ?? /^Draft:/i.test(raw.title ?? '')),
    mergeCommitSha: raw.merge_commit_sha ?? null,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  }
}

export async function findOpenMergeRequest(
  projectId: string,
  sourceBranch: string,
  targetBranch: string,
  clientOpts?: { baseUrl?: string; pat?: string; allowSelfSignedSsl?: boolean; clientFactory?: GitLabClientFactory },
): Promise<GitLabMergeRequestSummary | null> {
  const { client, runtime } = getClientOrThrow(clientOpts)
  const sp = new URLSearchParams({
    state: 'opened',
    source_branch: sourceBranch,
    target_branch: targetBranch,
  })
  const res = await client.get<RawMr[]>(`/api/v4/projects/${encodeURIComponent(projectId)}/merge_requests?${sp.toString()}`)
  if (res.status >= 400) throw axiosFailure(res.status, res.data, undefined, [runtime.pat])
  const list = Array.isArray(res.data) ? res.data : []
  return list.length > 0 ? mapRawMr(list[0]!) : null
}

export async function findLatestMergeRequest(
  projectId: string,
  sourceBranch: string,
  targetBranch: string,
  clientOpts?: { baseUrl?: string; pat?: string; allowSelfSignedSsl?: boolean; clientFactory?: GitLabClientFactory },
): Promise<GitLabMergeRequestSummary | null> {
  const { client, runtime } = getClientOrThrow(clientOpts)
  const sp = new URLSearchParams({
    source_branch: sourceBranch,
    target_branch: targetBranch,
    order_by: 'updated_at',
    sort: 'desc',
    per_page: '5',
  })
  const res = await client.get<RawMr[]>(`/api/v4/projects/${encodeURIComponent(projectId)}/merge_requests?${sp.toString()}`)
  if (res.status >= 400) throw axiosFailure(res.status, res.data, undefined, [runtime.pat])
  const list = Array.isArray(res.data) ? res.data : []
  const opened = list.find((m) => m.state === 'opened')
  if (opened) return mapRawMr(opened)
  const merged = list.find((m) => m.state === 'merged')
  if (merged) return mapRawMr(merged)
  return list[0] ? mapRawMr(list[0]) : null
}

export async function createMergeRequest(
  projectId: string,
  payload: {
    sourceBranch: string
    targetBranch: string
    title: string
    description: string
    isDraft?: boolean
    removeSourceBranch?: boolean
    squash?: boolean
  },
  clientOpts?: { baseUrl?: string; pat?: string; allowSelfSignedSsl?: boolean; clientFactory?: GitLabClientFactory },
): Promise<{ created: boolean; mr: GitLabMergeRequestSummary }> {
  const existing = await findOpenMergeRequest(projectId, payload.sourceBranch, payload.targetBranch, clientOpts)
  if (existing) {
    return { created: false, mr: existing }
  }

  const effectiveTitle =
    payload.isDraft && !/^Draft:/i.test(payload.title.trim())
      ? `Draft: ${payload.title.trim()}`
      : payload.title.trim()

  const { client, runtime } = getClientOrThrow(clientOpts)
  const res = await client.post<RawMr>(`/api/v4/projects/${encodeURIComponent(projectId)}/merge_requests`, {
    source_branch: payload.sourceBranch,
    target_branch: payload.targetBranch,
    title: effectiveTitle,
    description: payload.description,
    remove_source_branch: payload.removeSourceBranch ?? false,
    squash: payload.squash ?? false,
  })
  if (res.status >= 400 || !res.data?.iid) {
    throw axiosFailure(res.status, res.data, undefined, [runtime.pat])
  }
  return { created: true, mr: mapRawMr(res.data) }
}

/**
 * Bỏ trạng thái Draft của MR trên GitLab (`PUT /merge_requests/:iid` gỡ tiền tố `Draft: ` / `WIP: `).
 */
export async function undraftMergeRequest(
  projectId: string,
  mrIid: number,
  currentTitle?: string,
  clientOpts?: { baseUrl?: string; pat?: string; allowSelfSignedSsl?: boolean; clientFactory?: GitLabClientFactory },
): Promise<GitLabMergeRequestSummary> {
  const { client, runtime } = getClientOrThrow(clientOpts)
  const pid = encodeURIComponent(projectId)
  let rawTitle = (currentTitle ?? '').trim()
  if (!rawTitle) {
    const getRes = await client.get<RawMr>(`/api/v4/projects/${pid}/merge_requests/${mrIid}`)
    if (getRes.status >= 400 || !getRes.data?.iid) {
      throw axiosFailure(getRes.status, getRes.data, undefined, [runtime.pat])
    }
    rawTitle = getRes.data.title ?? ''
  }
  const cleanTitle = rawTitle.replace(/^(?:Draft|WIP)\s*:\s*/i, '').trim() || rawTitle
  const res = await client.put<RawMr>(`/api/v4/projects/${pid}/merge_requests/${mrIid}`, {
    title: cleanTitle,
  })
  if (res.status >= 400 || !res.data?.iid) {
    throw axiosFailure(res.status, res.data, undefined, [runtime.pat])
  }
  return mapRawMr(res.data)
}

/**
 * Đóng MR cũ trên GitLab (`state_event: 'close'`), dùng khi thay thế bằng nhánh `-staging`.
 */
export async function closeMergeRequest(
  projectId: string,
  mrIid: number,
  clientOpts?: { baseUrl?: string; pat?: string; allowSelfSignedSsl?: boolean; clientFactory?: GitLabClientFactory },
): Promise<GitLabMergeRequestSummary> {
  const { client, runtime } = getClientOrThrow(clientOpts)
  const pid = encodeURIComponent(projectId)
  const res = await client.put<RawMr>(`/api/v4/projects/${pid}/merge_requests/${mrIid}`, {
    state_event: 'close',
  })
  if (res.status >= 400 || !res.data?.iid) {
    throw axiosFailure(res.status, res.data, undefined, [runtime.pat])
  }
  return mapRawMr(res.data)
}

export async function getMergeRequestInspection(
  projectId: string,
  mrIid: number,
  clientOpts?: { baseUrl?: string; pat?: string; allowSelfSignedSsl?: boolean; clientFactory?: GitLabClientFactory },
): Promise<GitLabMergeRequestInspection> {
  const { client, runtime } = getClientOrThrow(clientOpts)
  const pid = encodeURIComponent(projectId)

  const [mrRes, approvalsRes, discussionsRes, pipelinesRes] = await Promise.all([
    client.get<RawMr & { head_pipeline?: { id?: number; status?: string; web_url?: string } }>(`/api/v4/projects/${pid}/merge_requests/${mrIid}`),
    client.get<{ approvals_required?: number; approved?: boolean; approved_by?: unknown[] }>(`/api/v4/projects/${pid}/merge_requests/${mrIid}/approvals`).catch(() => null),
    client.get<Array<{ notes?: Array<{ resolvable?: boolean; resolved?: boolean }> }>>(`/api/v4/projects/${pid}/merge_requests/${mrIid}/discussions?per_page=100`).catch(() => null),
    client.get<Array<{ id?: number; status?: string; web_url?: string }>>(`/api/v4/projects/${pid}/merge_requests/${mrIid}/pipelines`).catch(() => null),
  ])

  if (mrRes.status >= 400 || !mrRes.data?.iid) {
    throw axiosFailure(mrRes.status, mrRes.data, undefined, [runtime.pat])
  }

  const base = mapRawMr(mrRes.data)
  const approvalsData = approvalsRes && approvalsRes.status < 400 ? approvalsRes.data : null
  const approvalsCount = Array.isArray(approvalsData?.approved_by) ? approvalsData.approved_by.length : 0
  const approvalsRequired = typeof approvalsData?.approvals_required === 'number' ? approvalsData.approvals_required : 1
  const approved =
    typeof approvalsData?.approved === 'boolean'
      ? approvalsData.approved
      : approvalsCount >= approvalsRequired

  let unresolvedDiscussionsCount = 0
  if (discussionsRes && discussionsRes.status < 400 && Array.isArray(discussionsRes.data)) {
    for (const disc of discussionsRes.data) {
      const notes = Array.isArray(disc.notes) ? disc.notes : []
      if (notes.some((n) => n.resolvable && !n.resolved)) {
        unresolvedDiscussionsCount += 1
      }
    }
  }

  const headPipeline = mrRes.data.head_pipeline
  const pipelineList = pipelinesRes && pipelinesRes.status < 400 && Array.isArray(pipelinesRes.data) ? pipelinesRes.data : []
  const topPipeline = headPipeline?.id ? headPipeline : pipelineList[0]
  const pipeline = topPipeline?.id
    ? {
        id: topPipeline.id,
        status: topPipeline.status || 'unknown',
        webUrl: topPipeline.web_url || base.webUrl,
      }
    : null

  return {
    ...base,
    approvalsCount,
    approvalsRequired,
    approved,
    unresolvedDiscussionsCount,
    pipeline,
  }
}

export async function createRepositoryTag(
  projectId: string,
  input: { tagName: string; ref: string; message?: string },
  clientOpts?: { baseUrl?: string; pat?: string; allowSelfSignedSsl?: boolean; clientFactory?: GitLabClientFactory },
): Promise<GitLabTagResult> {
  const { client, runtime } = getClientOrThrow(clientOpts)
  const pid = encodeURIComponent(projectId)
  const tagName = input.tagName.trim()
  if (!tagName) throw new ApiError(400, 'Thiếu tagName')

  const existingRes = await client.get<{ name?: string; commit?: { id?: string }; message?: string }>(
    `/api/v4/projects/${pid}/repository/tags/${encodeURIComponent(tagName)}`,
  )
  if (existingRes.status === 200 && existingRes.data?.name) {
    return {
      name: existingRes.data.name,
      targetCommitSha: existingRes.data.commit?.id ?? null,
      message: existingRes.data.message ?? '',
      alreadyExisted: true,
    }
  }

  const createRes = await client.post<{ name?: string; commit?: { id?: string }; message?: string }>(
    `/api/v4/projects/${pid}/repository/tags`,
    {
      tag_name: tagName,
      ref: input.ref.trim(),
      message: input.message?.trim() || `Release tag ${tagName}`,
    },
  )
  if (createRes.status >= 400 || !createRes.data?.name) {
    throw axiosFailure(createRes.status, createRes.data, undefined, [runtime.pat])
  }

  return {
    name: createRes.data.name,
    targetCommitSha: createRes.data.commit?.id ?? null,
    message: createRes.data.message ?? '',
    alreadyExisted: false,
  }
}

export async function revertMergeRequest(
  projectId: string,
  mrIid: number,
  targetBranch: string,
  clientOpts?: { baseUrl?: string; pat?: string; allowSelfSignedSsl?: boolean; clientFactory?: GitLabClientFactory },
): Promise<GitLabRevertResult> {
  const { client, runtime } = getClientOrThrow(clientOpts)
  const pid = encodeURIComponent(projectId)

  const mrRes = await client.get<RawMr>(`/api/v4/projects/${pid}/merge_requests/${mrIid}`)
  if (mrRes.status >= 400 || !mrRes.data?.iid) {
    throw axiosFailure(mrRes.status, mrRes.data, undefined, [runtime.pat])
  }
  const mergeCommitSha = mrRes.data.merge_commit_sha
  if (!mergeCommitSha) {
    throw new ApiError(400, `MR !${mrIid} chưa được merge hoặc không có merge_commit_sha để revert.`)
  }

  const revertBranch = `revert-mr-${mrIid}-${Date.now().toString(36)}`
  const branchRes = await client.post<{ name?: string }>(`/api/v4/projects/${pid}/repository/branches`, {
    branch: revertBranch,
    ref: targetBranch.trim(),
  })
  if (branchRes.status >= 400) {
    throw axiosFailure(branchRes.status, branchRes.data, undefined, [runtime.pat])
  }

  const revertRes = await client.post<{ id?: string }>(
    `/api/v4/projects/${pid}/repository/commits/${encodeURIComponent(mergeCommitSha)}/revert`,
    { branch: revertBranch },
  )
  if (revertRes.status >= 400) {
    throw axiosFailure(revertRes.status, revertRes.data, undefined, [runtime.pat])
  }

  const mrCreated = await createMergeRequest(
    projectId,
    {
      sourceBranch: revertBranch,
      targetBranch: targetBranch.trim(),
      title: `Revert "${mrRes.data.title || `MR !${mrIid}`}"`,
      description: `Revert merge commit \`${mergeCommitSha.slice(0, 10)}\` from !${mrIid}.`,
      removeSourceBranch: true,
    },
    clientOpts,
  )

  return {
    mrIid: mrCreated.mr.iid,
    webUrl: mrCreated.mr.webUrl,
    branchName: revertBranch,
    revertedCommitSha: mergeCommitSha,
  }
}
