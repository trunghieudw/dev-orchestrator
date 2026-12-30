import { collectRuntimeSecretsList } from './diagnostics'
import { detectSecrets, redactText, type SecretWarning } from './secret-guard'

export type CloudSanitizerOptions = {
  runtimeSecrets?: readonly string[]
  homeDir?: string
  blockedPatterns?: readonly string[]
  strictBlockOnResidualSecret?: boolean
  /** Khi true, áp dụng thêm `neutralizeSheetFormula` chống Formula Injection cho mọi ô chuỗi. */
  sheetCells?: boolean
}

export type SanitizeCloudResult<T> = {
  sanitized: T
  redactedCount: number
  residualSecrets: SecretWarning[]
  blocked: boolean
}

const GOOGLE_TOKEN_RE = /\b(ya29\.[A-Za-z0-9._-]{12,}|1\/\/[A-Za-z0-9._-]{16,}|GOCSPX-[A-Za-z0-9_-]{12,})\b/g
const PEM_PRIVATE_KEY_RE = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----|$)/gi
const FORMULA_PREFIX_RE = /^([\t\r\n ]*[=+\-@])/
const UNSAFE_REGEX_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*?{]/

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Chống Formula Injection trên Google Sheets (`=`, `+`, `-`, `@`, kể cả có khoảng trắng/tab đầu dòng).
 * Giữ nguyên số âm thuần túy như `-12.5`? Không — khi ghi `valueInputOption: 'RAW'`, tiền tố `'` hoặc kiểm soát
 * chuỗi công thức giúp an toàn cả khi người dùng mở lại hoặc export CSV/Excel. Với số âm thuần (`-42`),
 * không phải công thức nên cho phép `-` theo sau chỉ bởi chữ số (`^-\d+(\.\d+)?$`), còn lại (`-cmd`, `=SUM`, `+1+1`, `@HYPERLINK`) đều gắn `'`.
 */
export function neutralizeSheetFormula(value: string): string {
  if (!value) return value
  if (/^-\d+(?:\.\d+)?$/.test(value.trim())) return value
  if (FORMULA_PREFIX_RE.test(value)) {
    return `'${value}`
  }
  return value
}

function compileSafeBlockedPattern(pattern: string): RegExp | null {
  const trimmed = pattern.trim()
  if (!trimmed || trimmed.length > 120) return null
  // Hỗ trợ cú pháp `/regex/i` nếu không chứa nested quantifier gây ReDoS; ngược lại coi là chuỗi literal an toàn.
  const regexLiteral = /^\/(.+)\/([i]?)$/.exec(trimmed)
  if (regexLiteral?.[1]) {
    const body = regexLiteral[1]
    if (UNSAFE_REGEX_QUANTIFIER_RE.test(body)) {
      return new RegExp(escapeRegExp(body), 'gi')
    }
    try {
      const flags = regexLiteral[2]?.includes('i') ? 'gi' : 'g'
      return new RegExp(body, flags)
    } catch {
      return new RegExp(escapeRegExp(trimmed), 'gi')
    }
  }
  return new RegExp(escapeRegExp(trimmed), 'gi')
}

function sanitizeSingleString(
  raw: string,
  runtimeSecrets: readonly string[],
  blockedRegexes: readonly RegExp[],
  homeDir: string | undefined,
  sheetCells: boolean,
): { text: string; redactions: number; residuals: SecretWarning[] } {
  if (!raw) return { text: raw, redactions: 0, residuals: [] }

  const initialFindings = detectSecrets(raw, {
    runtimeSecrets,
    homeDir,
    includeEmailsAndPaths: true,
  })
  let redactions = initialFindings.length

  let text = redactText(raw, {
    runtimeSecrets,
    homeDir,
    includeEmailsAndPaths: true,
  })

  const emailRedactions = (text.match(/\[REDACTED_EMAIL\]/g) ?? []).length
  const homeRedactions = (text.match(/<USER_HOME>/g) ?? []).length
  redactions = Math.max(redactions, initialFindings.length + emailRedactions + homeRedactions)

  // Redact thêm Google OAuth tokens nếu vô tình dán vào ghi chú
  text = text.replace(GOOGLE_TOKEN_RE, () => {
    redactions += 1
    return '[REDACTED]'
  })

  for (const rx of blockedRegexes) {
    rx.lastIndex = 0
    if (rx.test(text)) {
      rx.lastIndex = 0
      text = text.replace(rx, () => {
        redactions += 1
        return '[REDACTED_PATTERN]'
      })
    }
  }

  if (text !== raw && redactions === 0) {
    redactions = 1
  }

  // Phát hiện & khóa cứng PEM Private Key (luôn đẩy cảnh báo vào residualSecrets để Strict Block chặn xuất lên Cloud)
  PEM_PRIVATE_KEY_RE.lastIndex = 0
  const hadPemKey = PEM_PRIVATE_KEY_RE.test(text)
  if (hadPemKey) {
    PEM_PRIVATE_KEY_RE.lastIndex = 0
    text = text.replace(PEM_PRIVATE_KEY_RE, () => {
      redactions += 1
      return '[REDACTED_PRIVATE_KEY]'
    })
  }

  // Quét lại lần 2 để phát hiện bất kỳ residual secret nào còn sót
  const residuals = detectSecrets(text, {
    runtimeSecrets,
    homeDir,
    includeEmailsAndPaths: true,
  })
  if (hadPemKey) {
    residuals.push({
      type: 'key_value_secret',
      label: 'PEM Private Key Block',
      preview: '-----BEGIN … PRIVATE KEY-----',
    })
  }
  GOOGLE_TOKEN_RE.lastIndex = 0
  const residualGoogle = GOOGLE_TOKEN_RE.exec(text)
  if (residualGoogle?.[1]) {
    residuals.push({
      type: 'known_token_prefix',
      label: 'Google OAuth Token',
      preview: `${residualGoogle[1].slice(0, 5)}…`,
    })
  }

  if (sheetCells) {
    text = neutralizeSheetFormula(text)
  }

  return { text, redactions, residuals }
}

/**
 * Bộ lọc Zero-Leak Cloud Sanitizer phía server (DO-028 / ADR-007).
 * Chạy bắt buộc trước mọi thao tác ghi Google Sheets / Google Docs.
 */
export function sanitizeCloudPayload<T>(
  payload: T,
  options: CloudSanitizerOptions = {},
): SanitizeCloudResult<T> {
  const runtimeSecrets = options.runtimeSecrets ?? collectRuntimeSecretsList()
  const blockedRegexes = (options.blockedPatterns ?? [])
    .map(compileSafeBlockedPattern)
    .filter((rx): rx is RegExp => rx !== null)
  const sheetCells = Boolean(options.sheetCells)
  const strictBlock = options.strictBlockOnResidualSecret !== false

  let redactedCount = 0
  const residualSecrets: SecretWarning[] = []

  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      const res = sanitizeSingleString(node, runtimeSecrets, blockedRegexes, options.homeDir, sheetCells)
      redactedCount += res.redactions
      for (const r of res.residuals) residualSecrets.push(r)
      return res.text
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item))
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
        out[key] = walk(val)
      }
      return out
    }
    return node
  }

  const sanitized = walk(payload) as T
  const blocked = strictBlock && residualSecrets.length > 0

  return {
    sanitized,
    redactedCount,
    residualSecrets,
    blocked,
  }
}
