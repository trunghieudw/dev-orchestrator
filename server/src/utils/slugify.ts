const TAG_RE = /\[DEV\]\[BE\]|\[DEV\]\[FE\]|\[BE\]|\[FE\]|\[FS\]|\[APP\]/gi
const ANY_BRACKET_TAG_RE = /\[[^\]]{1,32}\]/g
const ISSUE_KEY_TOKEN_RE = /\b[A-Za-z][A-Za-z0-9]{1,14}-\d+\b/g

const FILLER_PHRASES_RE =
  /\b(?:chuc nang|tinh nang|man hinh|giao dien|he thong|nguoi dung|thuc hien|bo sung them|cap nhat lai|dieu chinh lai)\b/g

const STOP_WORDS = new Set([
  // Vietnamese connectors / filler words
  'cua',
  'cho',
  'voi',
  'cac',
  'nhung',
  'trong',
  'tu',
  'den',
  'va',
  'hoac',
  'theo',
  'tai',
  'khi',
  'de',
  'bi',
  'la',
  'lai',
  'vao',
  'ra',
  'tren',
  'duoi',
  'o',
  'co',
  'duoc',
  'khong',
  'mot',
  'nhieu',
  'nay',
  'do',
  // English connectors / articles
  'the',
  'for',
  'with',
  'and',
  'from',
  'into',
  'that',
  'this',
  'on',
  'in',
  'of',
  'to',
  'a',
  'an',
  'by',
  'at',
  'as',
  'be',
  'is',
  'are',
  'or',
  'via',
])

export const DEFAULT_BRANCH_SLUG_MAX_LENGTH = 36
export const DEFAULT_BRANCH_SLUG_MAX_WORDS = 6

/** Bỏ dấu tiếng Việt, gồm đ/Đ (không tách bằng NFD). */
export function stripVietnamese(input: string): string {
  const replaced = input.replace(/Đ/g, 'D').replace(/đ/g, 'd')
  return replaced.normalize('NFD').replace(/\p{M}+/gu, '')
}

/**
 * Bỏ prefix [DEV][BE] / [DEV][FE] / [BE] / [FE] / [FS] / [APP],
 * chuyển phần còn lại thành kebab-case ASCII.
 */
export function slugify(summary: string): string {
  const withoutTags = summary.replace(TAG_RE, ' ')
  const ascii = stripVietnamese(withoutTags).toLowerCase()
  return ascii
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Tạo slug nhánh Git ngắn gọn, tường minh và cắt đúng ranh giới từ:
 * - Bỏ mọi tag `[DEV][BE]`, `[BUG]`, `[ERP-123]`, mã issue lặp trong tiêu đề
 * - Lược bớt cụm/từ nối thừa (chỉ khi vẫn còn đủ từ khóa chính)
 * - Giới hạn độ dài & số từ ở ranh giới `-` (không bao giờ cắt cụt giữa từ)
 */
export function buildBranchSlug(
  summary: string,
  options: {
    issueKey?: string
    maxLength?: number
    maxWords?: number
    keepStopWords?: boolean
  } = {},
): string {
  const maxLength = Math.max(8, options.maxLength ?? DEFAULT_BRANCH_SLUG_MAX_LENGTH)
  const maxWords = Math.max(1, options.maxWords ?? DEFAULT_BRANCH_SLUG_MAX_WORDS)

  let cleaned = summary.replace(ANY_BRACKET_TAG_RE, ' ')
  if (options.issueKey?.trim()) {
    const escapedKey = options.issueKey.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    cleaned = cleaned.replace(new RegExp(`\\b${escapedKey}\\b`, 'gi'), ' ')
  }
  cleaned = cleaned.replace(ISSUE_KEY_TOKEN_RE, ' ')

  const ascii = stripVietnamese(cleaned)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!ascii) return ''

  const allTokens = ascii.split(' ').filter(Boolean)
  let chosenTokens = allTokens

  if (!options.keepStopWords && allTokens.length > 3) {
    const withoutPhrases = ascii.replace(FILLER_PHRASES_RE, ' ').replace(/\s+/g, ' ').trim()
    const phraseTokens = withoutPhrases ? withoutPhrases.split(' ').filter(Boolean) : allTokens
    const filtered = phraseTokens.filter((token) => !STOP_WORDS.has(token))
    if (filtered.length >= 2) {
      chosenTokens = filtered
    } else if (phraseTokens.length >= 2) {
      chosenTokens = phraseTokens
    }
  }

  const out: string[] = []
  let currentLen = 0
  for (const token of chosenTokens) {
    if (out.length >= maxWords) break
    if (out.length > 0 && out[out.length - 1] === token) continue
    const addedLen = out.length === 0 ? token.length : token.length + 1
    if (out.length > 0 && currentLen + addedLen > maxLength) break
    if (out.length === 0 && token.length > maxLength) {
      out.push(token.slice(0, maxLength))
      break
    }
    out.push(token)
    currentLen += addedLen
  }

  return out.join('-')
}
