export type SecretWarning = {
  type:
    | 'bearer_token'
    | 'jwt'
    | 'auth_header'
    | 'cookie'
    | 'known_token_prefix'
    | 'key_value_secret'
    | 'connection_string'
    | 'runtime_secret'
  label: string
  preview: string
}

export type SecretGuardOptions = {
  runtimeSecrets?: readonly string[]
  homeDir?: string
  includeEmailsAndPaths?: boolean
}

const KNOWN_PLACEHOLDER_RE =
  /^(?:\{\{[^}]+\}\}|\[redacted(?:_[a-z0-9_-]+)?\]|<redacted>|<internal_url>|<user_home>|<pat>|<token>|changeme|your[_-]?token|xxx+|000+)$/i

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function maskPreview(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ')
  if (clean.length <= 8) return '***'
  return `${clean.slice(0, 4)}…${clean.slice(-3)}`
}

function isPlaceholder(val: string): boolean {
  const trimmed = val.trim()
  if (KNOWN_PLACEHOLDER_RE.test(trimmed)) return true
  const withoutScheme = trimmed.replace(/^(?:Bearer|Basic|Token)\s+/i, '').trim()
  return withoutScheme !== trimmed && KNOWN_PLACEHOLDER_RE.test(withoutScheme)
}

const HEADER_VALUE_RE = /\b(Authorization|Proxy-Authorization|Cookie|Set-Cookie|X-Api-Key|X-Auth-Token)\b\s*:\s*([^\r\n]+)/gi
const BEARER_BASIC_RE =
  /\b(Bearer|Basic)\s+((?:\[[A-Za-z0-9_-]{2,}\][^\s,;}"'\r\n]*)|[A-Za-z0-9._~+/=-]{6,})/gi
const JWT_RE = /\b(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,})\b/g
const COOKIE_TOKEN_RE = /\b(JSESSIONID|atlassian\.xsrf\.token|seraph\.rememberme\.cookie)\s*=\s*([^;\s]+)/gi
const PREFIX_TOKEN_RE = /\b(glpat-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|PMAK-[A-Za-z0-9-]{16,}|sk-[A-Za-z0-9_-]{20,})\b/g
const KV_SECRET_RE =
  /(["']?\b[a-z0-9_]*(?:pat|token|secret|password|passwd|pwd|apikey|api_key|private_key)\b["']?)(\s*[:=]\s*)(["']?)((?:[^"'\s,;}\]\r\n]*\[[A-Za-z0-9_-]{2,}\](?:[^"'\s,;}\]\r\n]|\[[A-Za-z0-9_-]{2,}\])*)|[^"'\s,;}\]\r\n]{4,})\3/gi
const CONN_STRING_RE = /\b((?:postgres|postgresql|mysql|mssql|sqlserver|mongodb|redis|amqps?):\/\/[^:\s/]+:)([^@\s]+)@/gi

/**
 * Pure secret detector for Execution Notebook (`ADR-008`), API Test recipes, and Task Pack guard.
 * Intentionally avoids flagging normal Vietnamese text, Jira keys, or template `{{var}}` placeholders.
 */
export function detectSecrets(input: string, options: SecretGuardOptions = {}): SecretWarning[] {
  if (!input) return []
  const warnings: SecretWarning[] = []
  const seen = new Set<string>()
  const push = (type: SecretWarning['type'], label: string, rawMatch: string) => {
    const trimmed = rawMatch.trim()
    if (!trimmed || isPlaceholder(trimmed)) return
    const dedupeKey = `${type}:${trimmed.slice(0, 24)}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    warnings.push({ type, label, preview: maskPreview(trimmed) })
  }

  for (const runtimeSecret of options.runtimeSecrets ?? []) {
    const s = runtimeSecret.trim()
    if (s.length < 6 || s.startsWith('http://') || s.startsWith('https://')) continue
    if (s.includes('\\') || s.startsWith('/')) continue
    if (input.includes(s)) {
      push('runtime_secret', 'PAT / Secret cục bộ đang cấu hình', s)
    }
  }

  for (const match of input.matchAll(HEADER_VALUE_RE)) {
    const val = match[2] ?? ''
    if (!isPlaceholder(val)) push('auth_header', `Header ${match[1]}`, val)
  }
  for (const match of input.matchAll(BEARER_BASIC_RE)) {
    const val = match[2] ?? ''
    if (!isPlaceholder(val)) push('bearer_token', `${match[1]} token`, val)
  }
  for (const match of input.matchAll(JWT_RE)) {
    push('jwt', 'JWT Token', match[1] ?? '')
  }
  for (const match of input.matchAll(COOKIE_TOKEN_RE)) {
    push('cookie', `Session Cookie (${match[1]})`, match[2] ?? '')
  }
  for (const match of input.matchAll(PREFIX_TOKEN_RE)) {
    push('known_token_prefix', 'API / Git Token', match[1] ?? '')
  }
  for (const match of input.matchAll(KV_SECRET_RE)) {
    const val = match[4] ?? ''
    const cleanKey = (match[1] ?? '').replace(/^["']|["']$/g, '')
    if (!isPlaceholder(val)) push('key_value_secret', `Trường "${cleanKey}"`, val)
  }
  for (const match of input.matchAll(CONN_STRING_RE)) {
    const pwd = match[2] ?? ''
    if (!isPlaceholder(pwd)) push('connection_string', 'Mật khẩu Connection String', pwd)
  }

  return warnings
}

/**
 * Redacts PATs, tokens, auth headers, cookies, connection passwords, and (when requested)
 * internal endpoints, emails, and user home paths.
 */
export function redactText(input: string, options: SecretGuardOptions = {}): string {
  if (!input) return ''
  let text = input

  const candidates = [...(options.runtimeSecrets ?? [])]
    .map((item) => item.trim())
    .filter((item) => item.length >= 4)
    .sort((a, b) => b.length - a.length)

  for (const secret of candidates) {
    const isUrl = secret.startsWith('http://') || secret.startsWith('https://')
    if (isUrl && !options.includeEmailsAndPaths) continue
    const isPath = /^[A-Za-z]:[\\/]/.test(secret) || secret.startsWith('/')
    if (isPath && !options.includeEmailsAndPaths) continue
    const replacement = isUrl ? '<INTERNAL_URL>' : '[REDACTED]'
    text = text.replace(new RegExp(escapeRegExp(secret), 'gi'), replacement)
  }

  text = text
    .replace(BEARER_BASIC_RE, (_full, scheme: string, token: string) =>
      isPlaceholder(token) ? `${scheme} ${token}` : `${scheme} [REDACTED]`,
    )
    .replace(HEADER_VALUE_RE, (_full, header: string, val: string) =>
      isPlaceholder(val) ? `${header}: ${val}` : `${header}: [REDACTED]`,
    )
    .replace(COOKIE_TOKEN_RE, (_full, key: string, val: string) =>
      isPlaceholder(val) ? `${key}=${val}` : `${key}=[REDACTED]`,
    )
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(PREFIX_TOKEN_RE, '[REDACTED_TOKEN]')
    .replace(CONN_STRING_RE, (_full, prefix: string, pwd: string) =>
      isPlaceholder(pwd) ? `${prefix}${pwd}@` : `${prefix}[REDACTED]@`,
    )
    .replace(KV_SECRET_RE, (_full, key: string, sep: string, quote: string, val: string) =>
      isPlaceholder(val) ? `${key}${sep}${quote}${val}${quote}` : `${key}${sep}${quote}[REDACTED]${quote}`,
    )

  if (options.includeEmailsAndPaths) {
    const homeDir = options.homeDir?.trim()
    if (homeDir && homeDir.length >= 4) {
      text = text.replace(new RegExp(escapeRegExp(homeDir), 'gi'), '<USER_HOME>')
      text = text.replace(new RegExp(escapeRegExp(homeDir.replace(/\\/g, '/')), 'gi'), '<USER_HOME>')
    }
    text = text
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]')
      .replace(
        /(?:[A-Za-z]:\\Users\\[^\\/\s"']+|[A-Za-z]:\/Users\/[^/\s"']+|\/Users\/[^/\s"']+|\/home\/[^/\s"']+)/gi,
        '<USER_HOME>',
      )
  }

  return text
}
