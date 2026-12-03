export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export type KeyValueEntry = {
  key: string
  value: string
  enabled: boolean
}

export type JwtStatus = 'empty' | 'opaque' | 'valid' | 'expiring_soon' | 'expired'

export type JwtMeta = {
  status: JwtStatus
  exp?: number
  iat?: number
  sub?: string
  remainingSeconds?: number
}

export type SmartTokenParseResult = {
  accessToken?: string
  refreshToken?: string
  raw?: string
}

export type AuthMode = 'refresh_token' | 'credentials' | 'manual'

export type AuthMeta = {
  tokenRefreshed: boolean
  refreshRotated: boolean
  retriedAfter401: boolean
  jwtMeta: JwtMeta
}

export type ApiTestLastRun = {
  executedAt: string
  environmentId: string
  environmentName: string
  method: HttpMethod
  resolvedUrl: string
  status: number
  statusText: string
  ok: boolean
  durationMs: number
  responseHeaders: Record<string, string>
  responseBody: string
  truncated?: boolean
  error?: string | null
  requestBodyPreview?: string
  authMeta?: AuthMeta
  unresolvedVariables?: string[]
}

export type ApiTestCase = {
  id: string
  name: string
  method: HttpMethod
  url: string
  headers: KeyValueEntry[]
  queryParams: KeyValueEntry[]
  body: string
  description?: string
  source: 'swagger' | 'curl' | 'postman' | 'manual'
  swaggerOperationId?: string
  matchedFromFile?: string
  lastRun?: ApiTestLastRun | null
}

export type ApiEnvironment = {
  id: string
  name: string
  kind: 'local' | 'staging' | 'custom'
  baseUrl: string
  swaggerUrl: string
  loginUrl: string
  loginMethod: 'POST' | 'GET'
  loginContentType: 'application/json' | 'application/x-www-form-urlencoded'
  loginBodyTemplate: string
  tokenPath: string
  accessToken: string
  variables: Record<string, string> | KeyValueEntry[]
  authMode?: AuthMode
  refreshToken?: string
  refreshBodyTemplate?: string
  refreshTokenPath?: string
  autoRefresh?: boolean
  consoleCopySnippet?: string
}

export type TaskApiSuite = {
  taskKey: string
  updatedAt: string
  postmanUrl: string
  exportedCollectionPath: string | null
  cases: ApiTestCase[]
}

export type SwaggerDiscoveryResult = {
  totalOperations: number
  matchedCount: number
  hints: string[]
  cases: ApiTestCase[]
}

export type QaApiTestEvidence = {
  postmanUrl: string | null
  exportedCollectionPath: string | null
  includeSnippets?: boolean
  cases: Array<{
    name: string
    method: HttpMethod
    url: string
    lastRun: ApiTestLastRun
  }>
}

const HTTP_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const SENSITIVE_HEADER_RE = /^(authorization|cookie|set-cookie|x-api-key|x-auth-token|proxy-authorization)$/i
const SENSITIVE_FIELD_RE = /(?:password|passwd|secret|token|apikey|api[_-]?key|authorization)|^(?:pass|pwd)$/i
const SENSITIVE_VAR_NAME_RE = /(?:token|secret|password|passwd|pwd|apikey|api[_-]?key|cookie|auth)/i
const TEMPLATE_VAR_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g

export function isSensitiveVariableName(name: string): boolean {
  return SENSITIVE_VAR_NAME_RE.test(name.trim())
}

function isTemplatePlaceholder(value: string): boolean {
  return /^\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}$/.test(value.trim())
}

export function sanitizeUrlSensitiveQuery(rawUrl: string): string {
  const qIndex = rawUrl.indexOf('?')
  if (qIndex < 0) return rawUrl
  const hashIndex = rawUrl.indexOf('#', qIndex)
  const base = rawUrl.slice(0, qIndex)
  const queryPart = hashIndex >= 0 ? rawUrl.slice(qIndex + 1, hashIndex) : rawUrl.slice(qIndex + 1)
  const hashPart = hashIndex >= 0 ? rawUrl.slice(hashIndex) : ''
  if (!queryPart) return rawUrl

  const sanitizedPairs = queryPart.split('&').map((segment) => {
    const eqIndex = segment.indexOf('=')
    if (eqIndex < 0) return segment
    const rawKey = segment.slice(0, eqIndex)
    const rawVal = segment.slice(eqIndex + 1)
    let decodedKey = rawKey
    let decodedVal = rawVal
    try {
      decodedKey = decodeURIComponent(rawKey)
      decodedVal = decodeURIComponent(rawVal)
    } catch {
      // keep raw
    }
    if (!isSensitiveVariableName(decodedKey)) return segment
    if (!decodedVal.trim() || isTemplatePlaceholder(decodedVal)) return segment
    return `${rawKey}=[redacted]`
  })
  return `${base}?${sanitizedPairs.join('&')}${hashPart}`
}

export function sanitizeExportQueryParam(entry: KeyValueEntry): KeyValueEntry {
  const key = entry.key.trim()
  if (!key || !isSensitiveVariableName(key)) return entry
  const trimmedVal = entry.value.trim()
  if (!trimmedVal || isTemplatePlaceholder(trimmedVal)) return entry
  const varName = key.replace(/[^a-zA-Z0-9_.-]+/g, '_')
  return { ...entry, value: `{{${varName}}}` }
}

export function normalizeEnvVariablesRecord(
  variables?: Record<string, string> | readonly KeyValueEntry[] | null,
): Record<string, string> {
  const out: Record<string, string> = {}
  if (!variables) return out
  if (Array.isArray(variables)) {
    for (const item of variables) {
      if (!item || typeof item !== 'object') continue
      const key = typeof item.key === 'string' ? item.key.trim() : ''
      if (!key || item.enabled === false) continue
      out[key] = typeof item.value === 'string' ? item.value : String(item.value ?? '')
    }
    return out
  }
  if (typeof variables === 'object') {
    for (const [rawKey, rawVal] of Object.entries(variables)) {
      const key = rawKey.trim()
      if (!key) continue
      out[key] = typeof rawVal === 'string' ? rawVal : String(rawVal ?? '')
    }
  }
  return out
}

export function normalizeHttpMethod(raw: string | undefined): HttpMethod {
  const upper = (raw ?? 'GET').trim().toUpperCase()
  return HTTP_METHODS.has(upper as HttpMethod) ? (upper as HttpMethod) : 'GET'
}

export function isWriteMethod(method: HttpMethod): boolean {
  return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE'
}

export function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

export function interpolateVariables(input: string, vars: Record<string, string>): string {
  if (!input) return ''
  return input.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (match, name: string) => {
    return Object.prototype.hasOwnProperty.call(vars, name) ? (vars[name] ?? '') : match
  })
}

export function buildEnvVarMap(env: ApiEnvironment): Record<string, string> {
  const map: Record<string, string> = {
    baseUrl: stripTrailingSlash(env.baseUrl),
    accessToken: env.accessToken ?? '',
  }
  if (env.refreshToken) {
    map.refreshToken = env.refreshToken
  }
  const custom = normalizeEnvVariablesRecord(env.variables)
  for (const [key, value] of Object.entries(custom)) {
    map[key] = value
  }
  return map
}

function decodeBase64UrlUtf8(segment: string): string {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/')
  const padLen = (4 - (normalized.length % 4)) % 4
  const padded = normalized + '='.repeat(padLen)
  if (typeof atob === 'function') {
    const binary = atob(padded)
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  }
  return Buffer.from(padded, 'base64').toString('utf8')
}

export function decodeJwtMeta(token?: string, nowMs = Date.now()): JwtMeta {
  const cleaned = (token ?? '').trim().replace(/^bearer\s+/i, '').trim()
  if (!cleaned) return { status: 'empty' }

  const parts = cleaned.split('.')
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { status: 'opaque' }
  }

  try {
    const header = JSON.parse(decodeBase64UrlUtf8(parts[0])) as unknown
    const payload = JSON.parse(decodeBase64UrlUtf8(parts[1])) as unknown
    if (!header || typeof header !== 'object' || Array.isArray(header)) {
      return { status: 'opaque' }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { status: 'opaque' }
    }

    const record = payload as Record<string, unknown>
    const exp = typeof record.exp === 'number' && Number.isFinite(record.exp) ? record.exp : undefined
    const iat = typeof record.iat === 'number' && Number.isFinite(record.iat) ? record.iat : undefined
    const sub =
      typeof record.sub === 'string' && record.sub.trim()
        ? record.sub.trim()
        : typeof record.sub === 'number'
          ? String(record.sub)
          : undefined

    if (exp === undefined) {
      return {
        status: 'valid',
        ...(iat !== undefined ? { iat } : {}),
        ...(sub !== undefined ? { sub } : {}),
      }
    }

    const remainingSeconds = Math.floor(exp - nowMs / 1000)
    const status: JwtStatus =
      remainingSeconds <= 0 ? 'expired' : remainingSeconds <= 60 ? 'expiring_soon' : 'valid'

    return {
      status,
      exp,
      ...(iat !== undefined ? { iat } : {}),
      ...(sub !== undefined ? { sub } : {}),
      remainingSeconds,
    }
  } catch {
    return { status: 'opaque' }
  }
}

function readDotPath(data: unknown, dotPath: string): string | undefined {
  const parts = dotPath.split('.').map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0) return undefined
  let cursor: unknown = data
  for (const part of parts) {
    if (cursor && typeof cursor === 'object') {
      if (Array.isArray(cursor) && /^\d+$/.test(part)) {
        cursor = cursor[Number.parseInt(part, 10)]
        continue
      }
      if (part in (cursor as Record<string, unknown>)) {
        cursor = (cursor as Record<string, unknown>)[part]
        continue
      }
    }
    cursor = undefined
    break
  }
  return typeof cursor === 'string' && cursor.trim() ? cursor.trim() : undefined
}

export function extractByPaths(payload: unknown, pathsSpec: string): string | undefined {
  if (!payload || typeof payload !== 'object' || !pathsSpec.trim()) return undefined
  const candidates = pathsSpec
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  for (const candidate of candidates) {
    const value = readDotPath(payload, candidate)
    if (value) return value
  }
  return undefined
}

function unwrapJsonObject(raw: string): Record<string, unknown> | null {
  try {
    let parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'string') {
      parsed = JSON.parse(parsed)
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Not valid JSON
  }
  return null
}

function extractTokensFromObject(obj: Record<string, unknown>): { accessToken?: string; refreshToken?: string } {
  const accessPaths =
    'accessToken, access_token, token, jwt, idToken, id_token, data.accessToken, data.access_token, data.token, result.accessToken, result.token'
  const refreshPaths =
    'refreshToken, refresh_token, data.refreshToken, data.refresh_token, result.refreshToken, result.refresh_token'

  let accessToken = extractByPaths(obj, accessPaths)
  let refreshToken = extractByPaths(obj, refreshPaths)

  if (!accessToken || !refreshToken) {
    // Support Redux Persist / nested JSON string fields
    for (const val of Object.values(obj)) {
      if (typeof val !== 'string') continue
      const trimmed = val.trim()
      if (!trimmed.startsWith('{') && !trimmed.startsWith('"')) continue
      const nested = unwrapJsonObject(trimmed)
      if (!nested) continue
      if (!accessToken) accessToken = extractByPaths(nested, accessPaths)
      if (!refreshToken) refreshToken = extractByPaths(nested, refreshPaths)
      if (accessToken && refreshToken) break
    }
  }

  return {
    ...(accessToken ? { accessToken } : {}),
    ...(refreshToken ? { refreshToken } : {}),
  }
}

export function parseSmartTokenInput(rawInput: string): SmartTokenParseResult {
  const trimmed = rawInput.trim()
  if (!trimmed) return { raw: '' }

  const jsonObj = unwrapJsonObject(trimmed)
  if (jsonObj) {
    const tokens = extractTokensFromObject(jsonObj)
    if (tokens.accessToken || tokens.refreshToken) {
      return tokens
    }
  }

  if (/^bearer\s+/i.test(trimmed)) {
    const stripped = trimmed.replace(/^bearer\s+/i, '').trim()
    return stripped ? { accessToken: stripped } : { raw: '' }
  }

  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmed)) {
    return { accessToken: trimmed }
  }

  return { raw: trimmed }
}

function collectKvEntries(
  input?: Record<string, string> | readonly KeyValueEntry[] | null,
): Array<[string, string]> {
  if (!input) return []
  if (Array.isArray(input)) {
    return input
      .filter((entry) => entry && entry.enabled !== false && entry.key.trim())
      .map((entry) => [entry.key.trim(), entry.value])
  }
  return Object.entries(input).map(([key, value]) => [key, value])
}

export function extractTemplateVariables(input: {
  url: string
  headers?: Record<string, string> | readonly KeyValueEntry[]
  queryParams?: Record<string, string> | readonly KeyValueEntry[]
  body?: string
}): string[] {
  const seen = new Set<string>()
  const scan = (text: string) => {
    if (!text) return
    TEMPLATE_VAR_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = TEMPLATE_VAR_RE.exec(text)) !== null) {
      const name = match[1]?.trim()
      if (name) seen.add(name)
    }
  }

  scan(input.url)
  for (const [, val] of collectKvEntries(input.headers)) scan(val)
  for (const [, val] of collectKvEntries(input.queryParams)) scan(val)
  if (input.body) scan(input.body)

  return [...seen]
}

export type ResolveVariablesInput = {
  url: string
  headers?: Record<string, string>
  queryParams?: Record<string, string>
  body?: string
}

export function resolveRequestVariables(
  input: ResolveVariablesInput,
  context: {
    baseUrl?: string
    accessToken?: string
    envVariables?: Record<string, string> | readonly KeyValueEntry[]
    taskVariables?: Record<string, string>
  },
): {
  resolved: {
    url: string
    headers: Record<string, string>
    queryParams: Record<string, string>
    body: string
  }
  unresolvedVariables: string[]
} {
  const envMap = normalizeEnvVariablesRecord(context.envVariables)
  const taskMap = context.taskVariables ?? {}
  const systemMap: Record<string, string> = {}
  if (context.baseUrl !== undefined) systemMap.baseUrl = stripTrailingSlash(context.baseUrl)
  if (context.accessToken !== undefined) systemMap.accessToken = context.accessToken

  const lookup = (name: string): string | undefined => {
    if (Object.prototype.hasOwnProperty.call(taskMap, name)) {
      const v = taskMap[name]
      if (typeof v === 'string' && v.trim() !== '') return v
    }
    if (Object.prototype.hasOwnProperty.call(envMap, name)) {
      const v = envMap[name]
      if (typeof v === 'string' && v.trim() !== '') return v
    }
    if (Object.prototype.hasOwnProperty.call(systemMap, name)) {
      const v = systemMap[name]
      if (typeof v === 'string' && v.trim() !== '') return v
    }
    return undefined
  }

  const missingSet = new Set<string>()
  const replaceText = (text: string): string => {
    if (!text) return ''
    return text.replace(TEMPLATE_VAR_RE, (fullMatch, rawName: string) => {
      const name = rawName.trim()
      const val = lookup(name)
      if (val === undefined) {
        missingSet.add(name)
        return fullMatch
      }
      return val
    })
  }

  const resolvedUrl = replaceText(input.url)
  const resolvedQueryParams: Record<string, string> = {}
  for (const [k, v] of Object.entries(input.queryParams ?? {})) {
    resolvedQueryParams[k] = replaceText(v)
  }
  const resolvedHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    resolvedHeaders[k] = replaceText(v)
  }
  const resolvedBody = input.body ? replaceText(input.body) : ''

  return {
    resolved: {
      url: resolvedUrl,
      headers: resolvedHeaders,
      queryParams: resolvedQueryParams,
      body: resolvedBody,
    },
    unresolvedVariables: [...missingSet],
  }
}

export function extractJsonPath(data: unknown, rawPath: string): string | null {
  const direct = extractByPaths(data, rawPath)
  if (direct) return direct

  // Fallback probe common JWT token shapes (ABP IdentityServer / standard REST)
  const fallback = extractByPaths(
    data,
    'access_token, accessToken, token, data.accessToken, data.access_token, data.token, result.accessToken, result.token',
  )
  return fallback ?? null
}

function redactJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 8 || value == null) return value
  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_FIELD_RE.test(key)) {
        out[key] = '[redacted]'
      } else {
        out[key] = redactJsonValue(val, depth + 1)
      }
    }
    return out
  }
  return value
}

export function sanitizeJsonPayload(text: string, maxLength = 4000): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  try {
    const parsed = JSON.parse(trimmed) as unknown
    const sanitized = JSON.stringify(redactJsonValue(parsed), null, 2)
    return sanitized.length > maxLength ? `${sanitized.slice(0, maxLength)}\n... [truncated]` : sanitized
  } catch {
    const masked = trimmed
      .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[redacted]')
      .replace(
        /("[^"]*(?:password|passwd|secret|token|apikey|api[_-]?key|authorization)[^"]*"\s*:\s*)"[^"]*"/gi,
        '$1"[redacted]"',
      )
      .replace(
        /(^|[&\r\n])([^=&\s]*(?:password|passwd|secret|token|apikey|api[_-]?key|pwd)[^=&\s]*)=([^&\r\n]*)/gi,
        (match, sep: string, key: string, val: string) => {
          const clean = val.trim()
          if (!clean || isTemplatePlaceholder(clean)) return match
          return `${sep}${key}=[redacted]`
        },
      )
    return masked.length > maxLength ? `${masked.slice(0, maxLength)}... [truncated]` : masked
  }
}

export function sanitizeHeadersMap(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_RE.test(key.trim())) {
      out[key] = key.toLowerCase() === 'authorization' ? 'Bearer [redacted]' : '[redacted]'
    } else {
      out[key] = value
    }
  }
  return out
}

export function sanitizeExportHeader(entry: KeyValueEntry): KeyValueEntry {
  const key = entry.key.trim()
  if (/^authorization$/i.test(key)) {
    const trimmedVal = entry.value.trim()
    if (!trimmedVal || /^bearer\s+/i.test(trimmedVal)) {
      return { ...entry, value: 'Bearer {{accessToken}}' }
    }
    return { ...entry, value: '{{accessToken}}' }
  }
  if (SENSITIVE_HEADER_RE.test(key)) {
    return { ...entry, value: `{{${key.toLowerCase().replace(/[^a-z0-9]+/g, '_')}}}` }
  }
  return entry
}

export function templatizeUrlBase(rawUrl: string, baseUrls: readonly string[] = []): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return '{{baseUrl}}/'
  if (trimmed.startsWith('{{baseUrl}}')) return trimmed
  for (const rawBase of baseUrls) {
    const base = stripTrailingSlash(rawBase)
    if (!base) continue
    if (trimmed.toLowerCase().startsWith(base.toLowerCase())) {
      const rest = trimmed.slice(base.length)
      return `{{baseUrl}}${rest.startsWith('/') || rest === '' ? rest : `/${rest}`}`
    }
  }
  if (trimmed.startsWith('/')) return `{{baseUrl}}${trimmed}`
  return trimmed
}

function camelToKebab(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase()
}

function compactStem(value: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9]/g, '')
  if (cleaned.length > 4 && cleaned.endsWith('ies')) return `${cleaned.slice(0, -3)}y`
  if (cleaned.length > 4 && cleaned.endsWith('es')) return cleaned.slice(0, -2)
  if (cleaned.length > 3 && cleaned.endsWith('s')) return cleaned.slice(0, -1)
  return cleaned
}

const GENERIC_SEGMENTS = new Set([
  'src',
  'domain',
  'application',
  'contracts',
  'httpapi',
  'host',
  'entityframeworkcore',
  'migrations',
  'dtos',
  'dto',
  'entities',
  'controllers',
  'services',
  'shared',
  'common',
  'core',
  'models',
  'interfaces',
  'enums',
  'constants',
  'utils',
  'helpers',
  'api',
  'app',
  'v1',
  'v2',
  'test',
  'tests',
])

export function extractBeRouteHints(filePaths: readonly string[]): Array<{ hint: string; stem: string; file: string }> {
  const seen = new Map<string, { hint: string; stem: string; file: string }>()
  for (const rawPath of filePaths) {
    const normalized = rawPath.replace(/\\/g, '/')
    if (!/\.cs$/i.test(normalized)) continue
    const base = normalized.split('/').pop() ?? ''
    const classMatch = /^I?([A-Za-z0-9]+?)(?:Controller|AppService|DomainService|Service|Manager|Handler|Repository)\.cs$/i.exec(base)
    if (classMatch?.[1]) {
      const hint = camelToKebab(classMatch[1])
      const stem = compactStem(classMatch[1])
      if (stem.length >= 3 && !GENERIC_SEGMENTS.has(stem) && !seen.has(stem)) {
        seen.set(stem, { hint, stem, file: normalized })
      }
    }

    const dtoMatch = /\/(?:Dtos?|Contracts|Application|Controllers)\/([A-Za-z0-9_-]+)\//i.exec(normalized)
    if (dtoMatch?.[1]) {
      const hint = camelToKebab(dtoMatch[1])
      const stem = compactStem(dtoMatch[1])
      if (stem.length >= 3 && !GENERIC_SEGMENTS.has(stem) && !seen.has(stem)) {
        seen.set(stem, { hint, stem, file: normalized })
      }
    }
  }
  return [...seen.values()]
}

type JsonObject = Record<string, unknown>

function resolveSchemaRef(doc: JsonObject, ref: string): JsonObject | null {
  if (!ref.startsWith('#/')) return null
  const parts = ref.slice(2).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
  let cursor: unknown = doc
  for (const part of parts) {
    if (cursor && typeof cursor === 'object' && part in (cursor as JsonObject)) {
      cursor = (cursor as JsonObject)[part]
    } else {
      return null
    }
  }
  return cursor && typeof cursor === 'object' ? (cursor as JsonObject) : null
}

function buildSampleFromSchema(
  doc: JsonObject,
  rawSchema: unknown,
  visited = new Set<string>(),
  depth = 0,
): unknown {
  if (depth > 6 || !rawSchema || typeof rawSchema !== 'object') return null
  const schema = rawSchema as JsonObject

  if (typeof schema.$ref === 'string') {
    if (visited.has(schema.$ref)) return {}
    const resolved = resolveSchemaRef(doc, schema.$ref)
    if (!resolved) return {}
    const nextVisited = new Set(visited)
    nextVisited.add(schema.$ref)
    return buildSampleFromSchema(doc, resolved, nextVisited, depth + 1)
  }

  if (schema.example !== undefined) return schema.example
  if (schema.default !== undefined) return schema.default
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0]

  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    const merged: JsonObject = {}
    for (const part of schema.allOf) {
      const sample = buildSampleFromSchema(doc, part, visited, depth + 1)
      if (sample && typeof sample === 'object' && !Array.isArray(sample)) {
        Object.assign(merged, sample as JsonObject)
      }
    }
    return merged
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return buildSampleFromSchema(doc, schema.oneOf[0], visited, depth + 1)
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return buildSampleFromSchema(doc, schema.anyOf[0], visited, depth + 1)
  }

  const type = typeof schema.type === 'string' ? schema.type : schema.properties ? 'object' : 'string'
  if (type === 'object') {
    const out: JsonObject = {}
    const props = (schema.properties ?? {}) as JsonObject
    for (const [key, propSchema] of Object.entries(props)) {
      out[key] = buildSampleFromSchema(doc, propSchema, visited, depth + 1)
    }
    return out
  }
  if (type === 'array') {
    const itemSample = buildSampleFromSchema(doc, schema.items, visited, depth + 1)
    return itemSample === null ? [] : [itemSample]
  }
  if (type === 'integer' || type === 'number') return 0
  if (type === 'boolean') return false
  if (type === 'string') {
    const format = typeof schema.format === 'string' ? schema.format : ''
    if (format === 'uuid' || format === 'guid') return '00000000-0000-0000-0000-000000000000'
    if (format === 'date-time') return '2026-01-01T00:00:00Z'
    if (format === 'date') return '2026-01-01'
    if (format === 'email') return 'user@example.com'
    return ''
  }
  return null
}

function stableCaseId(method: HttpMethod, pathPattern: string): string {
  const slug = pathPattern
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return `swg-${method.toLowerCase()}-${slug || 'root'}`
}

function operationMatchesHints(
  pathPattern: string,
  operation: JsonObject,
  hints: ReadonlyArray<{ hint: string; stem: string; file: string }>,
): string | null {
  if (hints.length === 0) return null
  const tags = Array.isArray(operation.tags) ? operation.tags.map(String) : []
  const opId = typeof operation.operationId === 'string' ? operation.operationId : ''
  const segments = pathPattern
    .split('/')
    .filter((seg) => seg && !seg.startsWith('{'))
    .map((seg) => compactStem(seg))
    .filter((seg) => seg.length >= 3 && !GENERIC_SEGMENTS.has(seg))
  const tagStems = tags.map((tag) => compactStem(tag)).filter((stem) => stem.length >= 3)
  const opCompact = compactStem(opId)

  for (const hint of hints) {
    if (segments.some((seg) => seg === hint.stem || seg.includes(hint.stem) || hint.stem.includes(seg))) {
      return hint.file
    }
    if (tagStems.some((tag) => tag === hint.stem || tag.includes(hint.stem) || hint.stem.includes(tag))) {
      return hint.file
    }
    if (opCompact && opCompact.includes(hint.stem)) {
      return hint.file
    }
  }
  return null
}

export function parseSwaggerAndMatchDiff(
  doc: unknown,
  changedFiles: readonly string[],
  options: { includeAll?: boolean; search?: string } = {},
): SwaggerDiscoveryResult {
  if (!doc || typeof doc !== 'object') {
    return { totalOperations: 0, matchedCount: 0, hints: [], cases: [] }
  }
  const root = doc as JsonObject
  const paths = (root.paths ?? {}) as JsonObject
  const hints = extractBeRouteHints(changedFiles)
  const search = (options.search ?? '').trim().toLowerCase()

  const allCases: ApiTestCase[] = []
  let matchedCount = 0

  for (const [rawPath, pathItemRaw] of Object.entries(paths)) {
    if (!pathItemRaw || typeof pathItemRaw !== 'object') continue
    const pathItem = pathItemRaw as JsonObject
    const pathLevelParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : []

    for (const methodKey of ['get', 'post', 'put', 'patch', 'delete'] as const) {
      const opRaw = pathItem[methodKey]
      if (!opRaw || typeof opRaw !== 'object') continue
      const operation = opRaw as JsonObject
      const method = methodKey.toUpperCase() as HttpMethod

      const matchedFromFile = operationMatchesHints(rawPath, operation, hints)
      if (matchedFromFile) matchedCount += 1

      const shouldInclude = options.includeAll
        ? !search ||
          rawPath.toLowerCase().includes(search) ||
          String(operation.summary ?? '').toLowerCase().includes(search) ||
          (Array.isArray(operation.tags) && operation.tags.some((tag) => String(tag).toLowerCase().includes(search)))
        : Boolean(matchedFromFile)

      if (!shouldInclude) continue

      const opParams = Array.isArray(operation.parameters) ? operation.parameters : []
      const combinedParams = [...pathLevelParams, ...opParams]
      const queryParams: KeyValueEntry[] = []
      let swagger2BodySchema: unknown = null

      for (const rawParam of combinedParams) {
        if (!rawParam || typeof rawParam !== 'object') continue
        const paramObj =
          typeof (rawParam as JsonObject).$ref === 'string'
            ? resolveSchemaRef(root, String((rawParam as JsonObject).$ref))
            : (rawParam as JsonObject)
        if (!paramObj) continue
        const loc = String(paramObj.in ?? '')
        const name = String(paramObj.name ?? '')
        if (loc === 'query' && name) {
          const sample = buildSampleFromSchema(root, paramObj.schema ?? paramObj)
          queryParams.push({
            key: name,
            value: sample == null ? '' : String(sample),
            enabled: Boolean(paramObj.required),
          })
        } else if (loc === 'body' && paramObj.schema) {
          swagger2BodySchema = paramObj.schema
        }
      }

      // OpenAPI 3 requestBody
      let bodySchema: unknown = swagger2BodySchema
      if (!bodySchema && operation.requestBody && typeof operation.requestBody === 'object') {
        const reqBody =
          typeof (operation.requestBody as JsonObject).$ref === 'string'
            ? resolveSchemaRef(root, String((operation.requestBody as JsonObject).$ref))
            : (operation.requestBody as JsonObject)
        const content = (reqBody?.content ?? {}) as JsonObject
        const jsonMedia =
          (content['application/json'] ??
            content['application/*+json'] ??
            content['text/json'] ??
            Object.values(content)[0]) as JsonObject | undefined
        bodySchema = jsonMedia?.schema ?? null
      }

      let body = ''
      if (bodySchema) {
        const sample = buildSampleFromSchema(root, bodySchema)
        if (sample !== null && sample !== undefined) {
          body = JSON.stringify(sample, null, 2)
        }
      }

      const headers: KeyValueEntry[] = [
        { key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true },
        { key: 'Accept', value: 'application/json', enabled: true },
      ]
      if (isWriteMethod(method) || body) {
        headers.push({ key: 'Content-Type', value: 'application/json', enabled: true })
      }

      const templatizedPath = rawPath.replace(/\{([^}]+)\}/g, '{{$1}}')
      const summary = typeof operation.summary === 'string' && operation.summary.trim() ? operation.summary.trim() : ''
      const name = summary || `${method} ${rawPath}`

      allCases.push({
        id: stableCaseId(method, rawPath),
        name,
        method,
        url: `{{baseUrl}}${templatizedPath.startsWith('/') ? templatizedPath : `/${templatizedPath}`}`,
        headers,
        queryParams,
        body,
        description: typeof operation.description === 'string' ? operation.description.trim() : undefined,
        source: 'swagger',
        swaggerOperationId: typeof operation.operationId === 'string' ? operation.operationId : undefined,
        matchedFromFile: matchedFromFile ?? undefined,
        lastRun: null,
      })
    }
  }

  let totalOperations = 0
  for (const pathItemRaw of Object.values(paths)) {
    if (!pathItemRaw || typeof pathItemRaw !== 'object') continue
    const pathItem = pathItemRaw as JsonObject
    for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
      if (pathItem[m] && typeof pathItem[m] === 'object') totalOperations += 1
    }
  }

  return {
    totalOperations,
    matchedCount,
    hints: hints.map((item) => item.hint),
    cases: allCases,
  }
}

function tokenizeShellArgs(input: string): string[] {
  const normalized = input.replace(/\\\r?\n/g, ' ').replace(/\^\r?\n/g, ' ').trim()
  const tokens: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let escaped = false

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]!
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current) tokens.push(current)
  return tokens
}

export function parseCurlCommand(rawCurl: string, baseUrls: readonly string[] = []): ApiTestCase | null {
  const tokens = tokenizeShellArgs(rawCurl)
  if (tokens.length === 0) return null
  const startIndex = tokens[0]?.toLowerCase() === 'curl' ? 1 : 0

  let method: HttpMethod | null = null
  let rawUrl = ''
  const headers: KeyValueEntry[] = []
  const dataParts: string[] = []

  for (let i = startIndex; i < tokens.length; i += 1) {
    const token = tokens[i]!
    const next = tokens[i + 1]
    if ((token === '-X' || token === '--request') && next) {
      method = normalizeHttpMethod(next)
      i += 1
    } else if ((token === '-H' || token === '--header') && next) {
      const colon = next.indexOf(':')
      if (colon > 0) {
        const key = next.slice(0, colon).trim()
        const value = next.slice(colon + 1).trim()
        headers.push(sanitizeExportHeader({ key, value, enabled: true }))
      }
      i += 1
    } else if (
      (token === '-d' || token === '--data' || token === '--data-raw' || token === '--data-binary' || token === '--data-urlencode') &&
      next !== undefined
    ) {
      dataParts.push(next)
      i += 1
    } else if (token === '--url' && next) {
      rawUrl = next
      i += 1
    } else if (!token.startsWith('-') && !rawUrl) {
      rawUrl = token
    }
  }

  if (!rawUrl) return null
  const bodyRaw = dataParts.join('&')
  let body = bodyRaw
  if (bodyRaw) {
    try {
      body = JSON.stringify(JSON.parse(bodyRaw), null, 2)
    } catch {
      body = bodyRaw
    }
  }

  const finalMethod: HttpMethod = method ?? (body ? 'POST' : 'GET')
  const queryParams: KeyValueEntry[] = []
  let cleanUrl = rawUrl
  try {
    const parsed = new URL(rawUrl)
    for (const [key, value] of parsed.searchParams.entries()) {
      queryParams.push({ key, value, enabled: true })
    }
    parsed.search = ''
    cleanUrl = parsed.toString()
  } catch {
    // Keep template URLs as-is
    const qIdx = rawUrl.indexOf('?')
    if (qIdx >= 0) {
      const qs = new URLSearchParams(rawUrl.slice(qIdx + 1))
      for (const [key, value] of qs.entries()) {
        queryParams.push({ key, value, enabled: true })
      }
      cleanUrl = rawUrl.slice(0, qIdx)
    }
  }

  const finalUrl = templatizeUrlBase(cleanUrl, baseUrls)
  if (!headers.some((h) => /^authorization$/i.test(h.key))) {
    headers.unshift({ key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true })
  }

  const pathname = finalUrl.replace(/^\{\{baseUrl\}\}/, '').replace(/^https?:\/\/[^/]+/i, '') || '/'
  return {
    id: `curl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: `${finalMethod} ${pathname}`,
    method: finalMethod,
    url: finalUrl,
    headers,
    queryParams,
    body,
    source: 'curl',
    lastRun: null,
  }
}

export function buildCurlCommand(
  testCase: ApiTestCase,
  env: ApiEnvironment | null,
  options: { maskToken?: boolean } = {},
): string {
  const maskToken = options.maskToken !== false
  const vars = env ? buildEnvVarMap(env) : { baseUrl: '{{baseUrl}}', accessToken: '{{accessToken}}' }
  if (maskToken) {
    for (const key of Object.keys(vars)) {
      if (isSensitiveVariableName(key)) {
        vars[key] = `{{${key}}}`
      }
    }
    vars.accessToken = '{{accessToken}}'
    vars.refreshToken = '{{refreshToken}}'
  }

  let url = interpolateVariables(testCase.url, vars)
  if (maskToken) {
    url = sanitizeUrlSensitiveQuery(url)
  }
  const activeParams = testCase.queryParams.filter((item) => item.enabled && item.key.trim())
  if (activeParams.length > 0) {
    const qs = new URLSearchParams()
    for (const item of activeParams) {
      const safeItem = maskToken ? sanitizeExportQueryParam(item) : item
      qs.append(safeItem.key.trim(), interpolateVariables(safeItem.value, vars))
    }
    url += (url.includes('?') ? '&' : '?') + qs.toString()
  }

  const lines: string[] = [`curl -X ${testCase.method} "${url.replace(/"/g, '\\"')}"`]
  for (const header of testCase.headers) {
    if (!header.enabled || !header.key.trim()) continue
    const safeHeader = maskToken ? sanitizeExportHeader(header) : header
    const value = interpolateVariables(safeHeader.value, vars)
    lines.push(`  -H "${safeHeader.key.trim()}: ${value.replace(/"/g, '\\"')}"`)
  }
  if (testCase.body.trim()) {
    const bodyText = maskToken
      ? sanitizeJsonPayload(testCase.body, 8000)
      : interpolateVariables(testCase.body, vars)
    lines.push(`  -d '${bodyText.replace(/'/g, "'\\''")}'`)
  }
  return lines.join(' \\\n')
}

export type PostmanCollectionV21 = {
  info: {
    name: string
    description: string
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
  }
  variable: Array<{ key: string; value: string; type: 'string' }>
  item: Array<Record<string, unknown>>
}

function buildPostmanUrlObject(rawUrl: string, queryParams: readonly KeyValueEntry[]): Record<string, unknown> {
  const activeQuery = queryParams
    .filter((q) => q.key.trim())
    .map((q) => ({ key: q.key.trim(), value: q.value, disabled: !q.enabled }))

  const enabledQs = activeQuery
    .filter((q) => !q.disabled)
    .map((q) => `${encodeURIComponent(q.key)}=${encodeURIComponent(q.value)}`)
    .join('&')
  const rawWithQuery = enabledQs ? `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}${enabledQs}` : rawUrl

  if (rawUrl.startsWith('{{baseUrl}}')) {
    const rest = rawUrl.slice('{{baseUrl}}'.length).replace(/^\/+/, '')
    return {
      raw: rawWithQuery,
      host: ['{{baseUrl}}'],
      path: rest ? rest.split('/') : [],
      ...(activeQuery.length > 0 ? { query: activeQuery } : {}),
    }
  }

  try {
    const parsed = new URL(rawUrl)
    return {
      raw: rawWithQuery,
      protocol: parsed.protocol.replace(/:$/, ''),
      host: parsed.hostname.split('.'),
      ...(parsed.port ? { port: parsed.port } : {}),
      path: parsed.pathname.replace(/^\/+/, '').split('/').filter(Boolean),
      ...(activeQuery.length > 0 ? { query: activeQuery } : {}),
    }
  } catch {
    return {
      raw: rawWithQuery,
      ...(activeQuery.length > 0 ? { query: activeQuery } : {}),
    }
  }
}

export function exportPostmanCollectionV21(input: {
  taskKey: string
  summary?: string
  cases: readonly ApiTestCase[]
  baseUrls?: readonly string[]
  envVariables?: Record<string, string>
}): PostmanCollectionV21 {
  const baseUrls = input.baseUrls ?? []
  const title = input.summary ? `${input.taskKey} - ${input.summary}` : `${input.taskKey} API Tests`
  const discoveredVarKeys = new Set<string>(['baseUrl', 'accessToken'])
  if (input.envVariables) {
    for (const key of Object.keys(input.envVariables)) {
      if (key.trim() && !isSensitiveVariableName(key)) {
        discoveredVarKeys.add(key.trim())
      }
    }
  }

  const items = input.cases.map((testCase) => {
    for (const varName of extractTemplateVariables({
      url: testCase.url,
      headers: testCase.headers,
      queryParams: testCase.queryParams,
      body: testCase.body,
    })) {
      discoveredVarKeys.add(varName)
    }

    const sanitizedUrl = sanitizeUrlSensitiveQuery(templatizeUrlBase(testCase.url, baseUrls))
    const sanitizedQueryParams = testCase.queryParams.map((q) => sanitizeExportQueryParam(q))
    const sanitizedHeaders = testCase.headers
      .filter((h) => h.key.trim())
      .map((h) => {
        const clean = sanitizeExportHeader(h)
        return {
          key: clean.key.trim(),
          value: clean.value,
          disabled: !clean.enabled,
        }
      })

    const hasBody = Boolean(testCase.body.trim())
    const sanitizedBody = hasBody ? sanitizeJsonPayload(testCase.body, 16000) : ''

    const requestObj: Record<string, unknown> = {
      method: testCase.method,
      header: sanitizedHeaders,
      url: buildPostmanUrlObject(sanitizedUrl, sanitizedQueryParams),
      ...(hasBody
        ? {
            body: {
              mode: 'raw',
              raw: sanitizedBody,
              options: { raw: { language: 'json' } },
            },
          }
        : {}),
      ...(testCase.description ? { description: testCase.description } : {}),
    }

    const responses: Array<Record<string, unknown>> = []
    if (testCase.lastRun && testCase.lastRun.status > 0) {
      const safeRespHeaders = Object.entries(sanitizeHeadersMap(testCase.lastRun.responseHeaders)).map(
        ([key, value]) => ({ key, value }),
      )
      responses.push({
        name: `${testCase.lastRun.status} ${testCase.lastRun.statusText || ''} (${testCase.lastRun.environmentName})`.trim(),
        originalRequest: requestObj,
        status: testCase.lastRun.statusText || (testCase.lastRun.ok ? 'OK' : 'Error'),
        code: testCase.lastRun.status,
        _postman_previewlanguage: 'json',
        header: safeRespHeaders,
        body: sanitizeJsonPayload(testCase.lastRun.responseBody, 16000),
      })
    }

    return {
      name: testCase.name || `${testCase.method} ${sanitizedUrl}`,
      request: requestObj,
      response: responses,
    }
  })

  const variableEntries = [...discoveredVarKeys].map((key) => {
    const customVal = input.envVariables?.[key]
    const safeValue =
      key === 'baseUrl' || key === 'accessToken' || isSensitiveVariableName(key)
        ? ''
        : typeof customVal === 'string'
          ? customVal
          : ''
    return { key, value: safeValue, type: 'string' as const }
  })

  return {
    info: {
      name: title,
      description: `Generated by Dev Orchestrator for ${input.taskKey}. Uses {{baseUrl}} and {{accessToken}} variables (no hardcoded credentials).`,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: variableEntries,
    item: items,
  }
}

export function importPostmanCollectionV21(
  rawJson: unknown,
  baseUrls: readonly string[] = [],
): ApiTestCase[] {
  if (!rawJson || typeof rawJson !== 'object') return []
  const root = rawJson as JsonObject
  const out: ApiTestCase[] = []

  function visit(items: unknown, prefix = '') {
    if (!Array.isArray(items)) return
    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as JsonObject
      const itemName = typeof item.name === 'string' ? item.name.trim() : ''
      if (Array.isArray(item.item)) {
        visit(item.item, prefix ? `${prefix} / ${itemName}` : itemName)
        continue
      }
      if (!item.request || typeof item.request !== 'object') continue
      const req = item.request as JsonObject
      const method = normalizeHttpMethod(typeof req.method === 'string' ? req.method : 'GET')

      let rawUrl = ''
      const queryParams: KeyValueEntry[] = []
      if (typeof req.url === 'string') {
        rawUrl = req.url
      } else if (req.url && typeof req.url === 'object') {
        const urlObj = req.url as JsonObject
        rawUrl = typeof urlObj.raw === 'string' ? urlObj.raw : ''
        if (Array.isArray(urlObj.query)) {
          for (const q of urlObj.query) {
            if (!q || typeof q !== 'object') continue
            const qObj = q as JsonObject
            if (typeof qObj.key === 'string' && qObj.key.trim()) {
              queryParams.push({
                key: qObj.key.trim(),
                value: qObj.value == null ? '' : String(qObj.value),
                enabled: !qObj.disabled,
              })
            }
          }
        }
      }

      // Strip query string from rawUrl when queryParams were already extracted
      const qIndex = rawUrl.indexOf('?')
      if (qIndex >= 0) {
        if (queryParams.length === 0) {
          const parsedQs = new URLSearchParams(rawUrl.slice(qIndex + 1))
          for (const [k, v] of parsedQs.entries()) {
            queryParams.push({ key: k, value: v, enabled: true })
          }
        }
        rawUrl = rawUrl.slice(0, qIndex)
      }

      const headers: KeyValueEntry[] = []
      if (Array.isArray(req.header)) {
        for (const h of req.header) {
          if (!h || typeof h !== 'object') continue
          const hObj = h as JsonObject
          if (typeof hObj.key === 'string' && hObj.key.trim()) {
            headers.push(
              sanitizeExportHeader({
                key: hObj.key.trim(),
                value: hObj.value == null ? '' : String(hObj.value),
                enabled: !hObj.disabled,
              }),
            )
          }
        }
      }
      if (!headers.some((h) => /^authorization$/i.test(h.key))) {
        headers.unshift({ key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true })
      }

      let body = ''
      if (req.body && typeof req.body === 'object') {
        const bodyObj = req.body as JsonObject
        if (typeof bodyObj.raw === 'string') {
          body = bodyObj.raw
        }
      }

      const fullName = prefix ? `${prefix} / ${itemName || method}` : itemName || `${method} ${rawUrl}`
      out.push({
        id: `pm-${Date.now().toString(36)}-${out.length}-${Math.random().toString(36).slice(2, 5)}`,
        name: fullName,
        method,
        url: templatizeUrlBase(rawUrl, baseUrls),
        headers,
        queryParams,
        body,
        description: typeof req.description === 'string' ? req.description : undefined,
        source: 'postman',
        lastRun: null,
      })
    }
  }

  visit(root.item)
  return out
}

export function formatApiTestQaSection(evidence: QaApiTestEvidence | null | undefined): string[] {
  if (!evidence) return []
  const hasCases = evidence.cases.length > 0
  const hasLinks = Boolean(evidence.postmanUrl?.trim() || evidence.exportedCollectionPath?.trim())
  if (!hasCases && !hasLinks) return []

  const lines: string[] = []
  lines.push('6. Kết quả kiểm thử API & Postman:')
  if (evidence.postmanUrl?.trim()) {
    lines.push(`   - Postman Collection: ${evidence.postmanUrl.trim()}`)
  }
  if (evidence.exportedCollectionPath?.trim()) {
    lines.push(`   - File Postman v2.1 (Task Pack): ${evidence.exportedCollectionPath.trim()}`)
  }
  for (const item of evidence.cases) {
    const run = item.lastRun
    const badge = run.ok ? 'PASS' : 'FAIL'
    const statusLabel = run.status > 0 ? `${run.status} ${run.statusText || ''}`.trim() : 'ERROR'
    const cleanUrl = item.url.replace(/^\{\{baseUrl\}\}/, '') || item.url
    lines.push(`   - [${badge}] ${item.method} ${cleanUrl} → ${statusLabel} · ${run.durationMs}ms (${run.environmentName})`)
    if (evidence.includeSnippets) {
      if (run.requestBodyPreview?.trim()) {
        lines.push(`     Request: ${sanitizeJsonPayload(run.requestBodyPreview, 600).replace(/\r?\n/g, ' ')}`)
      }
      if (run.responseBody.trim()) {
        lines.push(`     Response: ${sanitizeJsonPayload(run.responseBody, 800).replace(/\r?\n/g, ' ')}`)
      }
    }
  }
  return lines
}
