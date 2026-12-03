import https from 'node:https'
import path from 'node:path'
import axios, { type AxiosRequestConfig } from 'axios'
import { CURRENT_SCHEMA_VERSION, getConfig, normalizeIssueKey } from '../config'
import { ApiError } from '../utils/http'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'
import {
  buildEnvVarMap,
  decodeJwtMeta,
  exportPostmanCollectionV21,
  extractByPaths,
  extractJsonPath,
  importPostmanCollectionV21,
  interpolateVariables,
  normalizeEnvVariablesRecord,
  normalizeHttpMethod,
  parseCurlCommand,
  parseSwaggerAndMatchDiff,
  resolveRequestVariables,
  sanitizeHeadersMap,
  sanitizeJsonPayload,
  type ApiEnvironment,
  type ApiTestCase,
  type ApiTestLastRun,
  type AuthMeta,
  type AuthMode,
  type HttpMethod,
  type JwtMeta,
  type KeyValueEntry,
  type PostmanCollectionV21,
  type QaApiTestEvidence,
  type SwaggerDiscoveryResult,
  type TaskApiSuite,
} from '../utils/api-test'
import { redactSensitiveText } from '../utils/diagnostics'
import { getTaskChangedFiles } from './git.service'

export type HttpProxyResponse = {
  status: number
  statusText: string
  headers: Record<string, string>
  bodyText: string
  durationMs: number
}

export type ApiTestIo = {
  dataDirOverride?: string
  tasksRootOverride?: string
  getTaskChangedFiles?: (taskKey: string) => Promise<string[]>
  httpRequest?: (req: {
    method: HttpMethod
    url: string
    headers: Record<string, string>
    data?: string
    timeoutMs?: number
  }) => Promise<HttpProxyResponse>
}

const MAX_BODY_CHARS = 100_000

function dataDir(io?: ApiTestIo): string {
  return io?.dataDirOverride ?? getConfig().dataDir
}

function environmentsFile(io?: ApiTestIo): string {
  return path.join(dataDir(io), 'api-environments.json')
}

function taskSuiteFile(taskKey: string, io?: ApiTestIo): string {
  return path.join(dataDir(io), 'api-tests', `${taskKey}.json`)
}

function safeCollectionPath(folderKey: string, taskKey: string, io?: ApiTestIo): string {
  const root = path.resolve(io?.tasksRootOverride ?? getConfig().aiTasksRoot)
  const dir = path.resolve(root, folderKey, 'api-tests')
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep
  if (!dir.toLowerCase().startsWith(rootPrefix.toLowerCase())) {
    throw new ApiError(400, 'folderKey đi ra ngoài aiTasksRoot')
  }
  return path.join(dir, `${taskKey}.postman_collection.json`)
}

function defaultEnvironments(): ApiEnvironment[] {
  return [
    {
      id: 'local',
      name: 'Local BE',
      kind: 'local',
      baseUrl: 'https://localhost:44300',
      swaggerUrl: 'https://localhost:44300/swagger/v1/swagger.json',
      loginUrl: 'https://localhost:44300/connect/token',
      loginMethod: 'POST',
      loginContentType: 'application/x-www-form-urlencoded',
      loginBodyTemplate: 'grant_type=password&client_id=App_Client&username=admin&password=',
      tokenPath: 'access_token, accessToken, data.accessToken',
      accessToken: '',
      variables: {},
      authMode: 'credentials',
      refreshToken: '',
      refreshBodyTemplate: '{"refreshToken":"{{refreshToken}}"}',
      refreshTokenPath: 'refreshToken, data.refreshToken, refresh_token',
      autoRefresh: false,
      consoleCopySnippet: '',
    },
    {
      id: 'staging',
      name: 'Staging',
      kind: 'staging',
      baseUrl: '',
      swaggerUrl: '',
      loginUrl: '',
      loginMethod: 'POST',
      loginContentType: 'application/x-www-form-urlencoded',
      loginBodyTemplate: 'grant_type=password&client_id=App_Client&username=&password=',
      tokenPath: 'access_token, accessToken, data.accessToken',
      accessToken: '',
      variables: {},
      authMode: 'credentials',
      refreshToken: '',
      refreshBodyTemplate: '{"refreshToken":"{{refreshToken}}"}',
      refreshTokenPath: 'refreshToken, data.refreshToken, refresh_token',
      autoRefresh: false,
      consoleCopySnippet: '',
    },
  ]
}

const DEFAULT_REFRESH_BODY = '{"refreshToken":"{{refreshToken}}"}'
const DEFAULT_TOKEN_PATHS = 'accessToken, data.accessToken, access_token'
const DEFAULT_REFRESH_PATHS = 'refreshToken, data.refreshToken, refresh_token'

function normalizeAuthMode(rawMode: unknown, loginUrl: string): AuthMode {
  if (rawMode === 'refresh_token' || rawMode === 'credentials' || rawMode === 'manual') {
    return rawMode
  }
  return loginUrl.trim() ? 'credentials' : 'manual'
}

export function normalizeApiEnvironment(raw: Partial<ApiEnvironment>): ApiEnvironment {
  const loginUrl = typeof raw.loginUrl === 'string' ? raw.loginUrl : ''
  const authMode = normalizeAuthMode(raw.authMode, loginUrl)
  const loginContentType =
    raw.loginContentType === 'application/x-www-form-urlencoded' || raw.loginContentType === 'application/json'
      ? raw.loginContentType
      : 'application/json'

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : 'custom',
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Custom',
    kind: raw.kind === 'local' || raw.kind === 'staging' || raw.kind === 'custom' ? raw.kind : 'custom',
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
    swaggerUrl: typeof raw.swaggerUrl === 'string' ? raw.swaggerUrl : '',
    loginUrl,
    loginMethod: raw.loginMethod === 'GET' ? 'GET' : 'POST',
    loginContentType,
    loginBodyTemplate: typeof raw.loginBodyTemplate === 'string' ? raw.loginBodyTemplate : '',
    tokenPath: typeof raw.tokenPath === 'string' && raw.tokenPath.trim() ? raw.tokenPath : DEFAULT_TOKEN_PATHS,
    accessToken: typeof raw.accessToken === 'string' ? raw.accessToken : '',
    variables: normalizeEnvVariablesRecord(raw.variables),
    authMode,
    refreshToken: typeof raw.refreshToken === 'string' ? raw.refreshToken : '',
    refreshBodyTemplate:
      typeof raw.refreshBodyTemplate === 'string' && raw.refreshBodyTemplate.trim()
        ? raw.refreshBodyTemplate
        : DEFAULT_REFRESH_BODY,
    refreshTokenPath:
      typeof raw.refreshTokenPath === 'string' && raw.refreshTokenPath.trim()
        ? raw.refreshTokenPath
        : DEFAULT_REFRESH_PATHS,
    autoRefresh: typeof raw.autoRefresh === 'boolean' ? raw.autoRefresh : authMode === 'refresh_token',
    consoleCopySnippet: typeof raw.consoleCopySnippet === 'string' ? raw.consoleCopySnippet : '',
  }
}

export type FetchTokenResult = {
  ok: true
  environment: ApiEnvironment
  tokenPreview: string
  durationMs: number
  rotated: boolean
  jwtMeta: JwtMeta
}

const inFlightRefreshes = new Map<string, Promise<FetchTokenResult>>()

async function defaultHttpRequest(req: {
  method: HttpMethod
  url: string
  headers: Record<string, string>
  data?: string
  timeoutMs?: number
}): Promise<HttpProxyResponse> {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(req.url)
  } catch {
    throw new ApiError(400, `URL không hợp lệ: ${req.url}`)
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new ApiError(400, 'Chỉ hỗ trợ giao thức http:// hoặc https://')
  }

  const config: AxiosRequestConfig = {
    method: req.method,
    url: parsedUrl.toString(),
    headers: req.headers,
    data: req.data !== undefined && req.data !== '' ? req.data : undefined,
    timeout: req.timeoutMs ?? 30000,
    validateStatus: () => true,
    responseType: 'text',
    transformResponse: [(raw: unknown) => (typeof raw === 'string' ? raw : raw == null ? '' : String(raw))],
  }
  if (getConfig().allowSelfSignedSsl) {
    config.httpsAgent = new https.Agent({ rejectUnauthorized: false })
  }

  const startedAt = Date.now()
  const res = await axios.request<string>(config)
  const durationMs = Math.max(1, Date.now() - startedAt)

  const responseHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(res.headers ?? {})) {
    if (Array.isArray(v)) responseHeaders[k] = v.join(', ')
    else if (v != null) responseHeaders[k] = String(v)
  }

  return {
    status: res.status,
    statusText: res.statusText || '',
    headers: responseHeaders,
    bodyText: typeof res.data === 'string' ? res.data : '',
    durationMs,
  }
}

export async function listApiEnvironments(io: ApiTestIo = {}): Promise<{
  environments: ApiEnvironment[]
  postmanSyncConfigured: boolean
}> {
  const file = environmentsFile(io)
  const stored = await readJsonFile(file)
  const rawList = Array.isArray(stored)
    ? stored
    : stored && typeof stored === 'object' && Array.isArray((stored as { environments?: unknown }).environments)
      ? (stored as { environments: unknown[] }).environments
      : null
  const list =
    rawList && rawList.length > 0
      ? (rawList as Array<Partial<ApiEnvironment>>).map((item) => normalizeApiEnvironment(item))
      : defaultEnvironments()
  const cfg = getConfig()
  return {
    environments: list,
    postmanSyncConfigured: Boolean(cfg.postmanApiKey),
  }
}

export async function saveApiEnvironments(
  environments: Array<Partial<ApiEnvironment>>,
  io: ApiTestIo = {},
): Promise<ApiEnvironment[]> {
  if (environments.length === 0) {
    throw new ApiError(400, 'Cần ít nhất một môi trường API')
  }
  const normalized = environments.map((env) => normalizeApiEnvironment(env))
  const file = environmentsFile(io)
  await withFileLock('api-environments', async () => {
    await writeJsonAtomic(file, { schemaVersion: CURRENT_SCHEMA_VERSION, environments: normalized })
  })
  return normalized
}

export async function patchEnvironmentVariables(
  envId: string,
  variables: Record<string, string | null>,
  io: ApiTestIo = {},
): Promise<{ environment: ApiEnvironment; environments: ApiEnvironment[] }> {
  const file = environmentsFile(io)
  let updatedEnv: ApiEnvironment | null = null
  let nextList: ApiEnvironment[] = []

  await withFileLock('api-environments', async () => {
    const { environments } = await listApiEnvironments(io)
    const found = environments.find((env) => env.id === envId)
    if (!found) {
      throw new ApiError(404, `Không tìm thấy môi trường "${envId}"`)
    }
    const mergedVars = { ...normalizeEnvVariablesRecord(found.variables) }
    for (const [rawKey, rawVal] of Object.entries(variables)) {
      const key = rawKey.trim()
      if (!key) continue
      if (rawVal === null) {
        delete mergedVars[key]
      } else {
        mergedVars[key] = rawVal
      }
    }
    nextList = environments.map((env) => (env.id === envId ? { ...env, variables: mergedVars } : env))
    updatedEnv = nextList.find((env) => env.id === envId)!
    await writeJsonAtomic(file, { schemaVersion: CURRENT_SCHEMA_VERSION, environments: nextList })
  })

  return { environment: updatedEnv!, environments: nextList }
}

async function runFetchEnvironmentToken(envId: string, io: ApiTestIo): Promise<FetchTokenResult> {
  const { environments } = await listApiEnvironments(io)
  const target = environments.find((item) => item.id === envId)
  if (!target) throw new ApiError(404, `Không tìm thấy môi trường "${envId}"`)

  if (target.authMode === 'manual') {
    throw new ApiError(
      400,
      'Môi trường đang ở chế độ Thủ công (Manual). Hãy dán Access Token hoặc chuyển sang chế độ Refresh Token / Đăng nhập.',
    )
  }

  if (!target.loginUrl.trim()) {
    throw new ApiError(400, 'Chưa cấu hình Login / Refresh URL cho môi trường này')
  }

  if (target.authMode === 'refresh_token' && !target.refreshToken?.trim()) {
    throw new ApiError(400, 'Chưa có Refresh Token cho môi trường này. Hãy dán JSON hoặc Refresh Token trước.')
  }

  const vars = buildEnvVarMap(target)
  const loginUrl = interpolateVariables(target.loginUrl, vars)
  const bodyTemplate =
    target.authMode === 'refresh_token'
      ? target.refreshBodyTemplate || DEFAULT_REFRESH_BODY
      : target.loginBodyTemplate
  const body = interpolateVariables(bodyTemplate, vars)
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (target.loginMethod === 'POST') {
    headers['Content-Type'] = target.loginContentType || 'application/json'
  }

  const runHttp = io.httpRequest ?? defaultHttpRequest
  const resp = await runHttp({
    method: target.loginMethod,
    url: loginUrl,
    headers,
    data: target.loginMethod === 'POST' ? body : undefined,
    timeoutMs: 20000,
  })

  if (resp.status >= 400) {
    throw new ApiError(
      resp.status,
      `${target.authMode === 'refresh_token' ? 'Gia hạn token' : 'Đăng nhập lấy token'} thất bại (HTTP ${resp.status})`,
      redactSensitiveText(sanitizeJsonPayload(resp.bodyText, 1200)),
    )
  }

  let parsed: unknown = null
  try {
    parsed = JSON.parse(resp.bodyText)
  } catch {
    throw new ApiError(
      502,
      'Endpoint xác thực không trả về JSON hợp lệ',
      redactSensitiveText(resp.bodyText.slice(0, 400)),
    )
  }

  const token =
    extractByPaths(parsed, target.tokenPath || DEFAULT_TOKEN_PATHS) ??
    extractJsonPath(parsed, target.tokenPath || '')
  if (!token) {
    throw new ApiError(
      422,
      `Không tìm thấy token tại đường dẫn "${target.tokenPath || DEFAULT_TOKEN_PATHS}" trong response`,
      redactSensitiveText(sanitizeJsonPayload(resp.bodyText, 800)),
    )
  }

  const newRefreshToken =
    target.authMode === 'refresh_token'
      ? extractByPaths(parsed, target.refreshTokenPath || DEFAULT_REFRESH_PATHS)
      : undefined
  const rotated = Boolean(newRefreshToken && newRefreshToken !== target.refreshToken)

  let nextEnv: ApiEnvironment | null = null
  const file = environmentsFile(io)
  await withFileLock('api-environments', async () => {
    const latest = await listApiEnvironments(io)
    const updated = latest.environments.map((env) => {
      if (env.id !== envId) return env
      return {
        ...env,
        accessToken: token,
        ...(newRefreshToken ? { refreshToken: newRefreshToken } : {}),
      }
    })
    await writeJsonAtomic(file, { schemaVersion: CURRENT_SCHEMA_VERSION, environments: updated })
    nextEnv = updated.find((env) => env.id === envId)!
  })

  const resolvedEnv = nextEnv!
  const preview = token.length > 16 ? `${token.slice(0, 8)}…${token.slice(-4)}` : '••••••'
  return {
    ok: true,
    environment: resolvedEnv,
    tokenPreview: preview,
    durationMs: resp.durationMs,
    rotated,
    jwtMeta: decodeJwtMeta(token),
  }
}

export async function fetchEnvironmentToken(envId: string, io: ApiTestIo = {}): Promise<FetchTokenResult> {
  const lockKey = `${dataDir(io)}::${envId}`
  const existing = inFlightRefreshes.get(lockKey)
  if (existing) {
    return existing
  }
  const promise = runFetchEnvironmentToken(envId, io).finally(() => {
    if (inFlightRefreshes.get(lockKey) === promise) {
      inFlightRefreshes.delete(lockKey)
    }
  })
  inFlightRefreshes.set(lockKey, promise)
  return promise
}

export async function getTaskApiSuite(rawKey: string, io: ApiTestIo = {}): Promise<TaskApiSuite> {
  const taskKey = normalizeIssueKey(rawKey)
  const stored = await readJsonFile(taskSuiteFile(taskKey, io))
  if (stored && typeof stored === 'object') {
    const obj = stored as Partial<TaskApiSuite>
    return {
      taskKey,
      updatedAt: obj.updatedAt ?? new Date().toISOString(),
      postmanUrl: typeof obj.postmanUrl === 'string' ? obj.postmanUrl : '',
      exportedCollectionPath: typeof obj.exportedCollectionPath === 'string' ? obj.exportedCollectionPath : null,
      cases: Array.isArray(obj.cases) ? obj.cases : [],
    }
  }
  return {
    taskKey,
    updatedAt: new Date().toISOString(),
    postmanUrl: '',
    exportedCollectionPath: null,
    cases: [],
  }
}

export async function saveTaskApiSuite(
  rawKey: string,
  patch: { postmanUrl?: string; exportedCollectionPath?: string | null; cases?: ApiTestCase[] },
  io: ApiTestIo = {},
): Promise<TaskApiSuite> {
  const taskKey = normalizeIssueKey(rawKey)
  const file = taskSuiteFile(taskKey, io)
  return withFileLock(`api-suite:${taskKey}`, async () => {
    const current = await getTaskApiSuite(taskKey, io)
    const next: TaskApiSuite = {
      taskKey,
      updatedAt: new Date().toISOString(),
      postmanUrl: patch.postmanUrl !== undefined ? patch.postmanUrl.trim() : current.postmanUrl,
      exportedCollectionPath:
        patch.exportedCollectionPath !== undefined ? patch.exportedCollectionPath : current.exportedCollectionPath,
      cases: patch.cases !== undefined ? patch.cases : current.cases,
    }
    await writeJsonAtomic(file, { schemaVersion: CURRENT_SCHEMA_VERSION, ...next })
    return next
  })
}

export async function discoverTaskSwaggerEndpoints(
  rawKey: string,
  options: { envId?: string; swaggerUrl?: string; includeAll?: boolean; search?: string; mergeIntoSuite?: boolean } = {},
  io: ApiTestIo = {},
): Promise<{ discovery: SwaggerDiscoveryResult; suite: TaskApiSuite; swaggerUrl: string; changedFileCount: number }> {
  const taskKey = normalizeIssueKey(rawKey)
  const { environments } = await listApiEnvironments(io)
  const env = environments.find((item) => item.id === options.envId) ?? environments[0]
  const swaggerUrl = (options.swaggerUrl?.trim() || env?.swaggerUrl?.trim() || '').trim()
  if (!swaggerUrl) {
    throw new ApiError(400, 'Chưa cấu hình Swagger JSON URL (vd: https://localhost:44300/swagger/v1/swagger.json)')
  }

  const runHttp = io.httpRequest ?? defaultHttpRequest
  const loadChangedFiles = io.getTaskChangedFiles ?? getTaskChangedFiles
  const [changedFiles, swaggerRes] = await Promise.all([
    loadChangedFiles(taskKey),
    runHttp({
      method: 'GET',
      url: swaggerUrl,
      headers: { Accept: 'application/json' },
      timeoutMs: 20000,
    }),
  ])

  if (swaggerRes.status >= 400) {
    throw new ApiError(
      swaggerRes.status,
      `Không tải được Swagger JSON (HTTP ${swaggerRes.status})`,
      swaggerRes.bodyText.slice(0, 600),
    )
  }

  let swaggerDoc: unknown
  try {
    swaggerDoc = JSON.parse(swaggerRes.bodyText)
  } catch {
    throw new ApiError(502, 'Swagger URL không trả về JSON hợp lệ')
  }

  const discovery = parseSwaggerAndMatchDiff(swaggerDoc, changedFiles, {
    includeAll: options.includeAll,
    search: options.search,
  })

  let suite = await getTaskApiSuite(taskKey, io)
  if (options.mergeIntoSuite !== false && discovery.cases.length > 0) {
    const existingById = new Map(suite.cases.map((item) => [item.id, item]))
    const merged = [...suite.cases]
    for (const candidate of discovery.cases) {
      if (!existingById.has(candidate.id)) {
        merged.push(candidate)
      }
    }
    suite = await saveTaskApiSuite(taskKey, { cases: merged }, io)
  }

  return {
    discovery,
    suite,
    swaggerUrl,
    changedFileCount: changedFiles.length,
  }
}

export async function importCurlIntoSuite(
  rawKey: string,
  rawCurl: string,
  io: ApiTestIo = {},
): Promise<{ added: ApiTestCase; suite: TaskApiSuite }> {
  const taskKey = normalizeIssueKey(rawKey)
  const { environments } = await listApiEnvironments(io)
  const baseUrls = environments.map((env) => env.baseUrl).filter(Boolean)
  const parsed = parseCurlCommand(rawCurl, baseUrls)
  if (!parsed) {
    throw new ApiError(400, 'Không phân tích được lệnh cURL. Kiểm tra lại cú pháp hoặc URL.')
  }
  const current = await getTaskApiSuite(taskKey, io)
  const suite = await saveTaskApiSuite(taskKey, { cases: [...current.cases, parsed] }, io)
  return { added: parsed, suite }
}

export async function importPostmanIntoSuite(
  rawKey: string,
  collectionJson: unknown,
  io: ApiTestIo = {},
): Promise<{ importedCount: number; suite: TaskApiSuite }> {
  const taskKey = normalizeIssueKey(rawKey)
  const { environments } = await listApiEnvironments(io)
  const baseUrls = environments.map((env) => env.baseUrl).filter(Boolean)
  const imported = importPostmanCollectionV21(collectionJson, baseUrls)
  if (imported.length === 0) {
    throw new ApiError(400, 'File Postman Collection không chứa request hợp lệ nào')
  }
  const current = await getTaskApiSuite(taskKey, io)
  const suite = await saveTaskApiSuite(taskKey, { cases: [...current.cases, ...imported] }, io)
  return { importedCount: imported.length, suite }
}

function canAutoRefreshEnv(env: ApiEnvironment): boolean {
  return (
    env.authMode === 'refresh_token' &&
    env.autoRefresh !== false &&
    Boolean(env.refreshToken?.trim()) &&
    Boolean(env.loginUrl.trim())
  )
}

function buildResolvedPayloadForEnv(
  input: {
    url: string
    headers: KeyValueEntry[]
    queryParams: KeyValueEntry[]
    body: string
    taskVariables?: Record<string, string>
  },
  env: ApiEnvironment,
): {
  resolvedUrl: string
  reqHeaders: Record<string, string>
  resolvedBody: string
  unresolvedVariables: string[]
} {
  const headerMap: Record<string, string> = {}
  for (const h of input.headers) {
    if (!h.enabled || !h.key.trim()) continue
    headerMap[h.key.trim()] = h.value
  }

  // Keep queryParams indexed cleanly so duplicate keys preserve order
  const indexedParamMap: Record<string, string> = {}
  const activeParams = input.queryParams.filter((item) => item.enabled && item.key.trim())
  activeParams.forEach((item, idx) => {
    indexedParamMap[String(idx)] = item.value
  })

  const { resolved, unresolvedVariables } = resolveRequestVariables(
    {
      url: input.url,
      headers: headerMap,
      queryParams: indexedParamMap,
      body: input.body,
    },
    {
      baseUrl: env.baseUrl,
      accessToken: env.accessToken,
      envVariables: env.variables,
      taskVariables: input.taskVariables,
    },
  )

  let resolvedUrl = resolved.url.trim()
  if (!resolvedUrl) throw new ApiError(400, 'URL request đang trống')

  if (activeParams.length > 0) {
    const qs = new URLSearchParams()
    activeParams.forEach((item, idx) => {
      qs.append(item.key.trim(), resolved.queryParams[String(idx)] ?? '')
    })
    resolvedUrl += (resolvedUrl.includes('?') ? '&' : '?') + qs.toString()
  }

  return {
    resolvedUrl,
    reqHeaders: resolved.headers,
    resolvedBody: resolved.body,
    unresolvedVariables,
  }
}

export async function executeApiRequest(
  input: {
    taskKey?: string
    caseId?: string
    environmentId: string
    method: HttpMethod
    url: string
    headers: KeyValueEntry[]
    queryParams: KeyValueEntry[]
    body: string
    taskVariables?: Record<string, string>
  },
  io: ApiTestIo = {},
): Promise<{
  run: ApiTestLastRun
  suite?: TaskApiSuite
  environment: ApiEnvironment
  authMeta: AuthMeta
  unresolvedVariables: string[]
}> {
  const { environments } = await listApiEnvironments(io)
  let currentEnv = environments.find((item) => item.id === input.environmentId)
  if (!currentEnv) throw new ApiError(404, `Không tìm thấy môi trường "${input.environmentId}"`)

  const method = normalizeHttpMethod(input.method)
  const runHttp = io.httpRequest ?? defaultHttpRequest

  let tokenRefreshed = false
  let refreshRotated = false
  let retriedAfter401 = false

  // Proactive Auto-Refresh before hitting the target endpoint
  if (canAutoRefreshEnv(currentEnv)) {
    const meta = decodeJwtMeta(currentEnv.accessToken)
    if (meta.status === 'empty' || meta.status === 'expired' || meta.status === 'expiring_soon') {
      const refreshed = await fetchEnvironmentToken(currentEnv.id, io)
      currentEnv = refreshed.environment
      tokenRefreshed = true
      refreshRotated = refreshed.rotated
    }
  }

  let prepared = buildResolvedPayloadForEnv(input, currentEnv)

  let run: ApiTestLastRun
  try {
    let resp = await runHttp({
      method,
      url: prepared.resolvedUrl,
      headers: prepared.reqHeaders,
      data: method === 'GET' ? undefined : prepared.resolvedBody,
      timeoutMs: 30000,
    })

    // Reactive Auto-Refresh once upon 401 Unauthorized
    if (resp.status === 401 && canAutoRefreshEnv(currentEnv)) {
      const refreshed = await fetchEnvironmentToken(currentEnv.id, io)
      currentEnv = refreshed.environment
      tokenRefreshed = true
      refreshRotated = refreshRotated || refreshed.rotated
      retriedAfter401 = true
      prepared = buildResolvedPayloadForEnv(input, currentEnv)

      resp = await runHttp({
        method,
        url: prepared.resolvedUrl,
        headers: prepared.reqHeaders,
        data: method === 'GET' ? undefined : prepared.resolvedBody,
        timeoutMs: 30000,
      })
    }

    let formattedBody = resp.bodyText
    try {
      if (resp.bodyText.trim()) {
        formattedBody = JSON.stringify(JSON.parse(resp.bodyText), null, 2)
      }
    } catch {
      // Keep non-JSON text as-is
    }

    const truncated = formattedBody.length > MAX_BODY_CHARS
    const safeBody = truncated ? `${formattedBody.slice(0, MAX_BODY_CHARS)}\n... [truncated]` : formattedBody
    const authMeta: AuthMeta = {
      tokenRefreshed,
      refreshRotated,
      retriedAfter401,
      jwtMeta: decodeJwtMeta(currentEnv.accessToken),
    }

    run = {
      executedAt: new Date().toISOString(),
      environmentId: currentEnv.id,
      environmentName: currentEnv.name,
      method,
      resolvedUrl: prepared.resolvedUrl,
      status: resp.status,
      statusText: resp.statusText,
      ok: resp.status >= 200 && resp.status < 300,
      durationMs: resp.durationMs,
      responseHeaders: sanitizeHeadersMap(resp.headers),
      responseBody: safeBody,
      truncated,
      error: null,
      requestBodyPreview: prepared.resolvedBody ? sanitizeJsonPayload(prepared.resolvedBody, 2000) : undefined,
      authMeta,
      unresolvedVariables: prepared.unresolvedVariables,
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    const msg = error instanceof Error ? redactSensitiveText(error.message) : 'Không thể kết nối tới endpoint'
    const authMeta: AuthMeta = {
      tokenRefreshed,
      refreshRotated,
      retriedAfter401,
      jwtMeta: decodeJwtMeta(currentEnv.accessToken),
    }
    run = {
      executedAt: new Date().toISOString(),
      environmentId: currentEnv.id,
      environmentName: currentEnv.name,
      method,
      resolvedUrl: prepared.resolvedUrl,
      status: 0,
      statusText: 'NETWORK_ERROR',
      ok: false,
      durationMs: 0,
      responseHeaders: {},
      responseBody: '',
      error: msg,
      requestBodyPreview: prepared.resolvedBody ? sanitizeJsonPayload(prepared.resolvedBody, 2000) : undefined,
      authMeta,
      unresolvedVariables: prepared.unresolvedVariables,
    }
  }

  let updatedSuite: TaskApiSuite | undefined
  if (input.taskKey && input.caseId) {
    const taskKey = normalizeIssueKey(input.taskKey)
    const current = await getTaskApiSuite(taskKey, io)
    const found = current.cases.some((item) => item.id === input.caseId)
    if (found) {
      const nextCases = current.cases.map((item) =>
        item.id === input.caseId
          ? {
              ...item,
              method,
              url: input.url,
              headers: input.headers,
              queryParams: input.queryParams,
              body: input.body,
              lastRun: run,
            }
          : item,
      )
      updatedSuite = await saveTaskApiSuite(taskKey, { cases: nextCases }, io)
    }
  }

  return {
    run,
    suite: updatedSuite,
    environment: currentEnv,
    authMeta: run.authMeta!,
    unresolvedVariables: prepared.unresolvedVariables,
  }
}

export async function exportTaskPostmanCollection(
  rawKey: string,
  options: { folderKey?: string; summary?: string } = {},
  io: ApiTestIo = {},
): Promise<{ path: string; filename: string; collection: PostmanCollectionV21; suite: TaskApiSuite }> {
  const taskKey = normalizeIssueKey(rawKey)
  const folderKey = options.folderKey ? normalizeIssueKey(options.folderKey) : taskKey
  const [{ environments }, current] = await Promise.all([listApiEnvironments(io), getTaskApiSuite(taskKey, io)])
  const baseUrls = environments.map((env) => env.baseUrl).filter(Boolean)
  const envVariables = Object.assign({}, ...environments.map((env) => normalizeEnvVariablesRecord(env.variables)))

  const collection = exportPostmanCollectionV21({
    taskKey,
    summary: options.summary,
    cases: current.cases,
    baseUrls,
    envVariables,
  })

  const outPath = safeCollectionPath(folderKey, taskKey, io)
  await writeJsonAtomic(outPath, collection)
  const suite = await saveTaskApiSuite(taskKey, { exportedCollectionPath: outPath }, io)
  return {
    path: outPath,
    filename: `${taskKey}.postman_collection.json`,
    collection,
    suite,
  }
}

export async function syncTaskToPostmanCloud(
  rawKey: string,
  options: { summary?: string } = {},
  io: ApiTestIo = {},
): Promise<{ postmanUrl: string; collectionUid: string; suite: TaskApiSuite }> {
  const cfg = getConfig()
  if (!cfg.postmanApiKey) {
    throw new ApiError(400, 'Chưa cấu hình POSTMAN_API_KEY trong .env')
  }
  const taskKey = normalizeIssueKey(rawKey)
  const [{ environments }, current] = await Promise.all([listApiEnvironments(io), getTaskApiSuite(taskKey, io)])
  const baseUrls = environments.map((env) => env.baseUrl).filter(Boolean)
  const envVariables = Object.assign({}, ...environments.map((env) => normalizeEnvVariablesRecord(env.variables)))
  const collection = exportPostmanCollectionV21({
    taskKey,
    summary: options.summary,
    cases: current.cases,
    baseUrls,
    envVariables,
  })

  const workspaceQuery = cfg.postmanWorkspaceId ? `?workspace=${encodeURIComponent(cfg.postmanWorkspaceId)}` : ''
  const runHttp = io.httpRequest ?? defaultHttpRequest
  const resp = await runHttp({
    method: 'POST',
    url: `https://api.getpostman.com/collections${workspaceQuery}`,
    headers: {
      'X-Api-Key': cfg.postmanApiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    data: JSON.stringify({ collection }),
    timeoutMs: 25000,
  })

  if (resp.status >= 400) {
    throw new ApiError(resp.status, `Đồng bộ Postman API thất bại (HTTP ${resp.status})`, resp.bodyText.slice(0, 600))
  }

  let parsed: { collection?: { uid?: string; id?: string } } = {}
  try {
    parsed = JSON.parse(resp.bodyText) as { collection?: { uid?: string; id?: string } }
  } catch {
    throw new ApiError(502, 'Phản hồi từ Postman API không phải JSON hợp lệ')
  }

  const uid = parsed.collection?.uid || parsed.collection?.id || ''
  if (!uid) throw new ApiError(502, 'Postman API không trả về collection UID')

  const postmanUrl = cfg.postmanWorkspaceId
    ? `https://go.postman.co/workspace/${cfg.postmanWorkspaceId}/collection/${uid}`
    : `https://go.postman.co/collection/${uid}`

  const suite = await saveTaskApiSuite(taskKey, { postmanUrl }, io)
  return { postmanUrl, collectionUid: uid, suite }
}

export async function buildTaskApiEvidence(
  rawKey: string,
  includeSnippets = false,
  io: ApiTestIo = {},
): Promise<QaApiTestEvidence | null> {
  const suite = await getTaskApiSuite(rawKey, io)
  const testedCases = suite.cases
    .filter((item): item is ApiTestCase & { lastRun: ApiTestLastRun } => Boolean(item.lastRun))
    .map((item) => ({
      name: item.name,
      method: item.method,
      url: item.url,
      lastRun: item.lastRun,
    }))

  if (testedCases.length === 0 && !suite.postmanUrl && !suite.exportedCollectionPath) {
    return null
  }

  return {
    postmanUrl: suite.postmanUrl || null,
    exportedCollectionPath: suite.exportedCollectionPath || null,
    includeSnippets,
    cases: testedCases,
  }
}
