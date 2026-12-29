import { detectSecrets, redactText } from '../notes'
import type { AssigneeTarget, BreakdownSyncState, ExistingSubtaskSummary, SecretWarning, TaskContext } from '../types'

export type BreakdownScope = 'BE' | 'FE' | 'DB' | 'QA' | 'OTHER'

export const BREAKDOWN_SCOPES: ReadonlyArray<{ id: BreakdownScope; label: string; prefix: string }> = [
  { id: 'BE', label: 'BE', prefix: '[BE]' },
  { id: 'FE', label: 'FE', prefix: '[FE]' },
  { id: 'DB', label: 'DB', prefix: '[DB]' },
  { id: 'QA', label: 'QA', prefix: '[QA]' },
  { id: 'OTHER', label: 'Khác', prefix: '' },
]

export type BreakdownDraftRow = {
  id: string
  selected: boolean
  scope: BreakdownScope
  summary: string
  description: string
  originalEstimate: string
  priority: string
  components: string[]
  labels: string[]
  assignee: AssigneeTarget | null
  duplicateOf: ExistingSubtaskSummary | null
  secretWarnings: SecretWarning[]
  createdKey?: string | null
  createdUrl?: string | null
  estimateApplied?: string | null
  estimateWarning?: string | null
  error?: string | null
}

export type ParseBreakdownResult =
  | { ok: true; items: BreakdownDraftRow[]; warnings: string[] }
  | { ok: false; error: string }

export function normalizeScope(raw: unknown, fallbackSummary = ''): BreakdownScope {
  const token = String(raw ?? '').trim().toUpperCase()
  if (token === 'BE' || token === 'BACKEND' || token === 'API' || token === 'SERVER') return 'BE'
  if (token === 'FE' || token === 'FRONTEND' || token === 'UI' || token === 'WEB' || token === 'MOBILE') return 'FE'
  if (token === 'DB' || token === 'DATABASE' || token === 'SQL' || token === 'MIGRATION') return 'DB'
  if (token === 'QA' || token === 'TEST' || token === 'QC' || token === 'TESTING') return 'QA'

  const upperSummary = fallbackSummary.trim().toUpperCase()
  if (/^\[(?:DEV\]\[)?BE\]/.test(upperSummary)) return 'BE'
  if (/^\[(?:DEV\]\[)?FE\]/.test(upperSummary)) return 'FE'
  if (/^\[(?:DEV\]\[)?DB\]/.test(upperSummary)) return 'DB'
  if (/^\[(?:DEV\]\[)?QA\]/.test(upperSummary)) return 'QA'
  return 'OTHER'
}

export function applyScopePrefix(summary: string, scope: BreakdownScope, enabled = true): string {
  const clean = summary.trim()
  if (!clean || !enabled || scope === 'OTHER') return clean
  if (/^\[[^\]]+\]/.test(clean)) return clean
  return `[${scope}] ${clean}`
}

export function normalizeEstimateDisplay(raw: unknown): string {
  if (raw == null) return ''
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return ''
    const totalMins = Math.round(raw * 60)
    const h = Math.floor(totalMins / 60)
    const m = totalMins % 60
    if (h > 0 && m > 0) return `${h}h ${m}m`
    if (h > 0) return `${h}h`
    return `${m}m`
  }
  const trimmed = String(raw).trim()
  if (!trimmed) return ''
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return normalizeEstimateDisplay(Number(trimmed))
  }
  const normalized = trimmed.replace(/,/g, '.').replace(/\s+/g, ' ')
  const tokens = normalized.match(/\d+(?:\.\d+)?\s*[wdhm](?![a-zA-Z])/gi)
  if (!tokens || tokens.length === 0) return trimmed
  const remainder = normalized.replace(/\d+(?:\.\d+)?\s*[wdhm](?![a-zA-Z])/gi, '').trim()
  if (remainder) return trimmed
  let totalMins = 0
  let hasDecimal = false
  for (const tok of tokens) {
    const match = tok.trim().match(/^(\d+(?:\.\d+)?)\s*([wdhm])$/i)
    if (!match) return trimmed
    const val = Number(match[1])
    if (match[1]!.includes('.')) hasDecimal = true
    const unit = match[2]!.toLowerCase()
    if (unit === 'w') totalMins += Math.round(val * 5 * 8 * 60)
    else if (unit === 'd') totalMins += Math.round(val * 8 * 60)
    else if (unit === 'h') totalMins += Math.round(val * 60)
    else totalMins += Math.round(val)
  }
  if (totalMins <= 0) return ''
  if (hasDecimal) {
    const h = Math.floor(totalMins / 60)
    const m = totalMins % 60
    return h > 0 && m > 0 ? `${h}h ${m}m` : h > 0 ? `${h}h` : `${m}m`
  }
  return tokens.map((t) => t.replace(/\s+/g, '').toLowerCase()).join(' ')
}

export function estimateTextToHours(raw: string): number {
  const trimmed = raw.trim().replace(/,/g, '.')
  if (!trimmed) return 0
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed)
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  const tokens = trimmed.match(/\d+(?:\.\d+)?\s*[wdhm](?![a-zA-Z])/gi) ?? []
  let hours = 0
  for (const tok of tokens) {
    const m = tok.trim().match(/^(\d+(?:\.\d+)?)\s*([wdhm])$/i)
    if (!m) continue
    const val = Number(m[1])
    const unit = m[2]!.toLowerCase()
    if (unit === 'w') hours += val * 40
    else if (unit === 'd') hours += val * 8
    else if (unit === 'h') hours += val
    else if (unit === 'm') hours += val / 60
  }
  return Number.isFinite(hours) && hours > 0 ? hours : 0
}

export function formatHoursCompact(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return '0h'
  const rounded = Math.round(hours * 10) / 10
  return Number.isInteger(rounded) ? `${rounded}h` : `${rounded}h`
}

export function normalizeTextForDuplicate(text: string): string {
  return text
    .replace(/^(?:\[[^\]]+\]\s*)+/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function findPotentialDuplicateSubtask(
  summary: string,
  existingSubtasks: readonly ExistingSubtaskSummary[],
): ExistingSubtaskSummary | null {
  const normA = normalizeTextForDuplicate(summary)
  if (!normA || normA.length < 4) return null
  const tokensA = new Set(normA.split(' ').filter((w) => w.length >= 2))

  for (const item of existingSubtasks) {
    const normB = normalizeTextForDuplicate(item.summary)
    if (!normB) continue
    if (normA === normB) return item
    if (normA.length >= 14 && normB.length >= 14 && (normA.includes(normB) || normB.includes(normA))) {
      return item
    }
    if (tokensA.size >= 3) {
      const tokensB = new Set(normB.split(' ').filter((w) => w.length >= 2))
      if (tokensB.size >= 3) {
        let intersect = 0
        for (const t of tokensA) {
          if (tokensB.has(t)) intersect += 1
        }
        const union = tokensA.size + tokensB.size - intersect
        if (union > 0 && intersect / union >= 0.72) return item
      }
    }
  }
  return null
}

function stripTrailingJsonCommas(jsonText: string): string {
  return jsonText.replace(/,\s*([}\]])/g, '$1')
}

function tryParseJson(candidate: string): unknown | null {
  const cleaned = candidate.trim()
  if (!cleaned) return null
  try {
    return JSON.parse(cleaned)
  } catch {
    try {
      return JSON.parse(stripTrailingJsonCommas(cleaned))
    } catch {
      return null
    }
  }
}

function scanBalancedJsonBlock(text: string): string | null {
  const startIdx = text.search(/[{\[]/)
  if (startIdx < 0) return null
  const stack: string[] = []
  let inString = false
  let escaped = false

  for (let i = startIdx; i < text.length; i += 1) {
    const ch = text[i]!
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{') stack.push('}')
    else if (ch === '[') stack.push(']')
    else if (ch === '}' || ch === ']') {
      if (stack.length === 0 || stack[stack.length - 1] !== ch) return null
      stack.pop()
      if (stack.length === 0) {
        return text.slice(startIdx, i + 1)
      }
    }
  }
  return null
}

/** Extract JSON value from raw text or Markdown code fences copied from an external AI Agent. */
export function extractJsonFromAgentText(raw: string): unknown | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  // 1. Direct JSON first
  const direct = tryParseJson(trimmed)
  if (direct !== null) return direct

  // 2. Fenced code blocks (prefer json-tagged blocks, try from last to first in case agent revised)
  const fencedBlocks: Array<{ isJson: boolean; body: string }> = []
  const fenceRe = /```([a-zA-Z0-9_-]*)\s*\r?\n([\s\S]*?)```/g
  for (const match of trimmed.matchAll(fenceRe)) {
    const lang = (match[1] ?? '').trim().toLowerCase()
    const body = (match[2] ?? '').trim()
    if (body) fencedBlocks.push({ isJson: lang === 'json' || lang === 'jsonc', body })
  }
  const orderedBlocks = [
    ...fencedBlocks.filter((b) => b.isJson).reverse(),
    ...fencedBlocks.filter((b) => !b.isJson).reverse(),
  ]
  for (const block of orderedBlocks) {
    const parsed = tryParseJson(block.body)
    if (parsed !== null) return parsed
  }

  // 3. Fallback balanced JSON scanner inside mixed prose
  let cursor = 0
  while (cursor < trimmed.length) {
    const rel = trimmed.slice(cursor)
    const offset = rel.search(/[{\[]/)
    if (offset < 0) break
    const candidate = scanBalancedJsonBlock(rel.slice(offset))
    if (candidate) {
      const parsed = tryParseJson(candidate)
      if (parsed !== null) return parsed
      cursor += offset + candidate.length
    } else {
      cursor += offset + 1
    }
  }
  return null
}

function formatDescriptionFromRawItem(rec: Record<string, unknown>): string {
  const sections: string[] = []
  const baseDesc = [rec.description, rec.details, rec.body, rec.notes]
    .find((val): val is string => typeof val === 'string' && val.trim().length > 0)
    ?.trim()
  if (baseDesc) sections.push(baseDesc)

  const files = Array.isArray(rec.files)
    ? rec.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
    : []
  if (files.length > 0 && !baseDesc?.includes(files[0]!)) {
    sections.push(`File liên quan:\n${files.map((f) => `- ${f.trim()}`).join('\n')}`)
  }

  const checklist = Array.isArray(rec.checklist)
    ? rec.checklist
    : Array.isArray(rec.acceptanceCriteria)
      ? rec.acceptanceCriteria
      : Array.isArray(rec.steps)
        ? rec.steps
        : []
  const cleanChecklist = checklist.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
  if (cleanChecklist.length > 0) {
    const formatted = cleanChecklist
      .map((line) => {
        const clean = line.trim().replace(/^[-*•]\s*(?:\[[ xX]\]\s*)?/, '')
        return `- [ ] ${clean}`
      })
      .join('\n')
    sections.push(`Checklist:\n${formatted}`)
  }

  return sections.join('\n\n').trim()
}

export function scanDraftRowSecrets(summary: string, description: string): SecretWarning[] {
  return detectSecrets(`${summary}\n${description}`)
}

export function redactDraftRowSecrets(row: BreakdownDraftRow): BreakdownDraftRow {
  const nextSummary = redactText(row.summary)
  const nextDescription = redactText(row.description)
  return {
    ...row,
    summary: nextSummary,
    description: nextDescription,
    secretWarnings: scanDraftRowSecrets(nextSummary, nextDescription),
  }
}

export function parseBreakdownAgentOutput(
  rawText: string,
  options: {
    existingSubtasks?: readonly ExistingSubtaskSummary[]
    applyPrefix?: boolean
    defaultAssignee?: AssigneeTarget | null
  } = {},
): ParseBreakdownResult {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { ok: false, error: 'Chưa có nội dung JSON để phân tích. Hãy dán kết quả từ AI Agent vào ô trên.' }
  }

  const parsed = extractJsonFromAgentText(trimmed)
  if (parsed === null) {
    return {
      ok: false,
      error: 'Không tìm thấy khối JSON hợp lệ trong văn bản vừa dán. Hãy đảm bảo AI Agent trả về JSON đúng mẫu `{ "subtasks": [...] }`.',
    }
  }

  let rawList: unknown[] | null = null
  if (Array.isArray(parsed)) {
    rawList = parsed
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj.subtasks)) rawList = obj.subtasks
    else if (Array.isArray(obj.items)) rawList = obj.items
    else if (Array.isArray(obj.tasks)) rawList = obj.tasks
    else if (obj.data && typeof obj.data === 'object' && Array.isArray((obj.data as Record<string, unknown>).subtasks)) {
      rawList = (obj.data as Record<string, unknown>).subtasks as unknown[]
    }
  }

  if (!rawList || rawList.length === 0) {
    return {
      ok: false,
      error: 'JSON hợp lệ nhưng không có phần tử nào trong mảng `subtasks`.',
    }
  }

  const existing = options.existingSubtasks ?? []
  const warnings: string[] = []
  const items: BreakdownDraftRow[] = []
  const applyPrefix = options.applyPrefix !== false

  if (rawList.length > 30) {
    warnings.push(`Danh sách có ${rawList.length} dòng — hệ thống chỉ nạp 30 Sub-task đầu tiên mỗi đợt.`)
  }

  const sliced = rawList.slice(0, 30)
  let skippedInvalid = 0
  const seenNormalizedInBatch = new Set<string>()

  for (let i = 0; i < sliced.length; i += 1) {
    const entry = sliced[i]
    if (!entry || typeof entry !== 'object') {
      skippedInvalid += 1
      continue
    }
    const rec = entry as Record<string, unknown>
    const rawSummary = [rec.summary, rec.title, rec.name]
      .find((val): val is string => typeof val === 'string' && val.trim().length > 0)
      ?.trim()
    if (!rawSummary) {
      skippedInvalid += 1
      continue
    }

    const scope = normalizeScope(rec.scope ?? rec.layer ?? rec.type, rawSummary)
    const summary = applyScopePrefix(rawSummary, scope, applyPrefix)
    const description = formatDescriptionFromRawItem(rec)
    const originalEstimate = normalizeEstimateDisplay(
      rec.originalEstimate ?? rec.estimate ?? rec.estimatedHours ?? rec.timeEstimate ?? rec.hours,
    )
    const priority = typeof rec.priority === 'string' ? rec.priority.trim() : ''
    const components = Array.isArray(rec.components)
      ? rec.components.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim())
      : []
    const labels = Array.isArray(rec.labels)
      ? rec.labels.filter((l): l is string => typeof l === 'string' && l.trim().length > 0).map((l) => l.trim())
      : []

    const duplicateOf = findPotentialDuplicateSubtask(summary, existing)
    const normKey = normalizeTextForDuplicate(summary)
    if (normKey && seenNormalizedInBatch.has(normKey)) {
      warnings.push(`Có dòng bị trùng tiêu đề ngay trong danh sách dán: "${summary}".`)
    } else if (normKey) {
      seenNormalizedInBatch.add(normKey)
    }

    const secretWarnings = scanDraftRowSecrets(summary, description)
    items.push({
      id: `sub-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
      selected: duplicateOf === null,
      scope,
      summary,
      description,
      originalEstimate,
      priority,
      components,
      labels,
      assignee: options.defaultAssignee ?? null,
      duplicateOf,
      secretWarnings,
    })
  }

  if (items.length === 0) {
    return {
      ok: false,
      error: 'Không có Sub-task hợp lệ nào (mỗi phần tử cần có trường `summary` hoặc `title`).',
    }
  }

  if (skippedInvalid > 0) {
    warnings.push(`Đã bỏ qua ${skippedInvalid} dòng thiếu tiêu đề hợp lệ.`)
  }
  const dupCount = items.filter((item) => item.duplicateOf !== null).length
  if (dupCount > 0) {
    warnings.push(`Phát hiện ${dupCount} Sub-task trùng với Sub-task đã có trên Jira — đã tự bỏ tick để tránh tạo đúp.`)
  }
  const secretCount = items.filter((item) => item.secretWarnings.length > 0).length
  if (secretCount > 0) {
    warnings.push(`Secret Guard phát hiện ${secretCount} Sub-task có chuỗi nhạy cảm (token/password) — nên bấm "Che secret" trước khi tạo.`)
  }

  return { ok: true, items, warnings }
}

/** Suggest initial breakdown scopes (`BE`, `FE`, ...) based on configured local repos. */
export function inferDefaultScopesFromContext(context: TaskContext): BreakdownScope[] {
  const scopes = new Set<BreakdownScope>()
  for (const repo of context.suggestedRepos ?? []) {
    const label = `${repo.id} ${repo.name}`.toLowerCase()
    if (/be|api|backend|server|core|service/.test(label)) scopes.add('BE')
    if (/fe|web|admin|client|ui|portal|mobile|app/.test(label)) scopes.add('FE')
  }
  if (scopes.size === 0) {
    scopes.add('BE')
    scopes.add('FE')
  }
  return [...scopes]
}

/** Build the standardized Zero-Chat prompt for external AI Coding Agents to scan the repo & output Sub-task JSON. */
export function buildUsBreakdownPrompt(options: {
  context: TaskContext
  existingSubtasks: readonly ExistingSubtaskSummary[]
  scopes: readonly BreakdownScope[]
  extraInstruction?: string
  inheritedComponents?: readonly string[]
  inheritedPriority?: string | null
  dailyTargetHours?: number | null
}): string {
  const { context, existingSubtasks, scopes, extraInstruction, inheritedComponents, inheritedPriority } = options
  const maxDayHours =
    typeof options.dailyTargetHours === 'number' && Number.isFinite(options.dailyTargetHours) && options.dailyTargetHours > 0
      ? options.dailyTargetHours
      : 9
  const issue = context.issue
  const rawType = (issue.issueType ?? '').trim()
  const isStoryOrEpic =
    !rawType || /^(?:story|user\s*story|us|epic)$/i.test(rawType) || /\buser\s*story\b/i.test(rawType)
  const parentHeadingLabel = isStoryOrEpic ? 'User Story (US)' : rawType
  const parentCodeLabel = isStoryOrEpic ? 'Mã US' : `Mã ${rawType}`
  const activeScopes = scopes.length > 0 ? scopes : (['BE', 'FE'] as const)
  const scopePrefixList = activeScopes
    .filter((s) => s !== 'OTHER')
    .map((s) => `\`[${s}]\``)
    .join(', ')

  const lines: string[] = [
    `# Yêu cầu phân rã ${parentHeadingLabel} thành Sub-task kỹ thuật — ${issue.key}`,
    '',
    `Bạn là kỹ sư phần mềm đang làm việc trực tiếp trên codebase cục bộ. Hãy **quét codebase thực tế** (controller/API, service, repository, schema DB, component UI, test liên quan) trước khi phân rã ${parentHeadingLabel} dưới đây thành danh sách **Sub-task** sẵn sàng tạo lên Jira.`,
    '',
    `## 1. Thông tin ${parentHeadingLabel}`,
    `- **${parentCodeLabel}:** \`${issue.key}\``,
    `- **Loại issue:** ${issue.issueType || 'Story'}`,
    `- **Tiêu đề:** ${issue.summary}`,
  ]

  const priority = inheritedPriority ?? issue.priority
  if (priority) lines.push(`- **Priority mặc định (kế thừa):** ${priority}`)
  const components = (inheritedComponents && inheritedComponents.length > 0 ? inheritedComponents : issue.components) ?? []
  if (components.length > 0) lines.push(`- **Components mặc định (kế thừa):** ${components.join(', ')}`)
  if (context.parent) {
    lines.push(`- **Epic / Issue cha:** \`${context.parent.key}\` — ${context.parent.summary}`)
  }

  lines.push('', `### Mô tả & Acceptance Criteria (${isStoryOrEpic ? 'US' : rawType})`)
  lines.push(issue.descriptionMarkdown?.trim() ? redactText(issue.descriptionMarkdown.trim()) : '_Chưa có mô tả chi tiết trên Jira._')

  const validDocs = (context.confluencePages ?? []).filter((doc) => doc.markdown && doc.markdown.trim())
  if (validDocs.length > 0) {
    lines.push('', '## 2. Tài liệu đặc tả Confluence liên kết')
    for (const doc of validDocs.slice(0, 3)) {
      const md = redactText((doc.markdown ?? '').trim())
      const trimmedMd = md.length > 6000 ? `${md.slice(0, 6000)}\n\n...(đã rút gọn)...` : md
      lines.push('', `### ${doc.title || doc.url}`, trimmedMd)
    }
  }

  if ((context.figmaUrls ?? []).length > 0) {
    lines.push('', '## Thiết kế Figma liên quan')
    for (const url of context.figmaUrls) {
      lines.push(`- ${url}`)
    }
  }

  if ((context.suggestedRepos ?? []).length > 0) {
    lines.push('', '## 3. Repository cục bộ cần quét')
    for (const repo of context.suggestedRepos) {
      const branchHint = repo.currentBranch ? ` (nhánh hiện tại: \`${repo.currentBranch}\`)` : ''
      lines.push(`- **${repo.name}** (\`${repo.id}\`)${branchHint}`)
    }
  }

  lines.push('', `## 4. Sub-task đã tồn tại trên ${isStoryOrEpic ? 'US' : issue.key} (KHÔNG tạo trùng)`)
  if (existingSubtasks.length === 0) {
    lines.push(`- _Hiện chưa có Sub-task nào trên ${isStoryOrEpic ? 'US' : rawType} này._`)
  } else {
    for (const sub of existingSubtasks) {
      lines.push(`- \`${sub.key}\` [${sub.status || 'Open'}] ${sub.summary}`)
    }
    lines.push('', '> **Quan trọng:** Tuyệt đối KHÔNG sinh lại các đầu việc đã được bao phủ bởi danh sách Sub-task ở trên; chỉ đề xuất phần việc còn thiếu.')
  }

  lines.push(
    '',
    '## 5. Quy tắc phân rã bắt buộc',
    `1. **Phạm vi cần tách:** ${scopePrefixList || '`[BE]`, `[FE]`'}. Đặt prefix tương ứng ở đầu mỗi \`summary\` (ví dụ: \`[BE] Thêm endpoint ...\`, \`[FE] Cập nhật màn hình ...\`).`,
    '2. **Dựa trên code thật:** Quét mã nguồn trước khi trả lời; trong `description` của từng Sub-task hãy liệt kê cụ thể **file/module dự kiến sửa**, thay đổi kỹ thuật chính, và checklist kiểm thử/unit test.',
    `3. **Giới hạn 1 ngày / Sub-task:** Mỗi Sub-task **không vượt quá 1 ngày làm việc được cấu hình (${maxDayHours}h)** (ưu tiên \`2h\`–\`6h\`). Nếu khối lượng công việc vượt quá \`${maxDayHours}h\`, bắt buộc **tách giữ tối thiểu 2 Sub-task** (không gộp quá ${maxDayHours}h vào 1 Sub-task).`,
    '4. **Định dạng estimate Jira:** Dùng chuỗi chuẩn Jira như `"2h"`, `"4h"`, `"1h 30m"`, `"45m"`.',
    '5. **Bảo mật (Zero-Leak):** Không đưa PAT, token, password, mật khẩu DB hay đường dẫn cá nhân vào kết quả.',
    '',
    '### Quy ước triển khai theo DEV_FLOW.md (khi chia Sub-task)',
    `- Mỗi Sub-task là 1 phần việc gọn (<= ${maxDayHours}h), có scope \`[BE]\`/\`[FE]\`/\`[DB]\`/\`[QA]\`, tương ứng 1 đơn vị merge vào \`develop\` (\`merge = sub-task Done\`).`,
    '- Tên nhánh gốc `feature/` | `bugfix/` | `hotfix/<KEY>` tách từ `origin/staging` (hoặc nhánh gốc ticket phụ thuộc); nhánh `-dev` tách từ `origin/develop` và chép commit riêng bằng cherry-pick; mở song song MR `Draft:` vào `staging`.',
    '- Format commit & MR: `[<KEY>] - Mô tả ngắn`.',
    '- **Quy tắc AI Agent (Mục 7):** Chỉ ghi file JSON phân rã, không tự commit/push/merge/force-push, dừng hỏi nếu thiếu thông tin phụ thuộc, và ghi rõ nếu chưa test giao diện.',
  )

  if (extraInstruction?.trim()) {
    lines.push('', '### Ghi chú bổ sung từ Dev', redactText(extraInstruction.trim()))
  }

  const resultFilename = `${issue.key}-breakdown-subtasks.json`
  const relativeSyncPath = `.ai/tasks/${context.folderKey}/${resultFilename}`

  lines.push(
    '',
    '## 6. Định dạng & Đồng bộ kết quả đầu ra (BẮT BUỘC)',
    `Sau khi quét codebase xong (có thể tham khảo thêm \`./spec.md\` nếu có trong cùng thư mục \`${context.folderKey}\`), hãy **ghi thẳng nội dung JSON thuần hợp lệ** (không kèm markdown fence trong file) vào file \`./${resultFilename}\` (đường dẫn thư mục task: \`${relativeSyncPath}\`) để **Dev Orchestrator tự động đồng bộ và tạo Sub-task lên Jira**.`,
    '',
    'Đồng thời có thể in lại đúng khối JSON đó trong câu trả lời theo schema sau:',
    '',
    '```json',
    JSON.stringify(
      {
        parentKey: issue.key,
        subtasks: [
          {
            scope: activeScopes[0] === 'OTHER' ? 'BE' : activeScopes[0],
            summary: `[${activeScopes[0] === 'OTHER' ? 'BE' : activeScopes[0]}] Mô tả ngắn gọn đầu việc cụ thể`,
            description:
              '- Mục tiêu: ...\n- File / Module liên quan: ...\n- Checklist:\n  - [ ] Triển khai logic chính\n  - [ ] Bổ sung unit test / tự kiểm thử',
            originalEstimate: '4h',
          },
        ],
      },
      null,
      2,
    ),
    '```',
  )

  return lines.join('\n')
}

export function exceedsOneDayEstimate(rawEstimate: string, dailyTargetHours = 9): boolean {
  const hours = estimateTextToHours(rawEstimate)
  const limit = Number.isFinite(dailyTargetHours) && dailyTargetHours > 0 ? dailyTargetHours : 9
  return hours > limit + 1e-6
}

/**
 * Guard deciding whether a polled `.ai/tasks/` breakdown JSON file should trigger
 * automatic Jira Sub-task creation (prevents stale-file or duplicate auto-triggers).
 */
export function shouldTriggerAutoCreateFromSync(input: {
  autoCreateArmed: boolean
  syncState: Pick<BreakdownSyncState, 'exists' | 'rawText' | 'contentHash' | 'alreadyApplied' | 'error'>
  baselineHash: string | null
  processedHashes: ReadonlySet<string>
}): boolean {
  if (!input.autoCreateArmed) return false
  const { syncState } = input
  if (syncState.error || !syncState.exists || !syncState.rawText?.trim() || !syncState.contentHash) return false
  if (syncState.alreadyApplied) return false
  if (input.baselineHash && syncState.contentHash === input.baselineHash) return false
  if (input.processedHashes.has(syncState.contentHash)) return false
  return true
}

/**
 * Only lock a `.ai/tasks/` breakdown file hash in `<US-KEY>-breakdown-applied.json`
 * once EVERY selected/pending row in the batch has succeeded (`failedCount === 0` and
 * no pending rows remain). Partial success (e.g. 3/5 OK, 2 HTTP 400) intentionally
 * leaves the hash unlocked so failed items can be fixed and retried cleanly.
 */
export function shouldMarkSyncHashApplied(input: {
  createdCount: number
  failedCount: number
  remainingPendingCount: number
}): boolean {
  return input.createdCount > 0 && input.failedCount === 0 && input.remainingPendingCount === 0
}

export type BreakdownPollParseDecision =
  | { action: 'retry_silent' }
  | { action: 'show_error'; error: string }
  | { action: 'loaded'; items: BreakdownDraftRow[]; warnings: string[] }

/**
 * Evaluate a polled `.ai/tasks/<folderKey>/<US-KEY>-breakdown-subtasks.json` payload.
 * During background polling (`manual === false`), truncated/mid-write invalid JSON is
 * ignored silently (`retry_silent`) so the watcher stays armed for the next 2.5s tick
 * without flashing false error banners on the UI.
 */
export function evaluateBreakdownSyncPoll(
  rawText: string,
  options: {
    manual: boolean
    existingSubtasks?: readonly ExistingSubtaskSummary[]
    applyPrefix?: boolean
  },
): BreakdownPollParseDecision {
  const parsed = parseBreakdownAgentOutput(rawText, {
    existingSubtasks: options.existingSubtasks,
    applyPrefix: options.applyPrefix ?? true,
  })
  if (!parsed.ok) {
    return options.manual ? { action: 'show_error', error: parsed.error } : { action: 'retry_silent' }
  }
  return { action: 'loaded', items: parsed.items, warnings: parsed.warnings }
}

/** Convert total minutes into clean Jira duration syntax (`2h`, `1h 30m`, `45m`). */
export function minutesToEstimateText(totalMinutes: number): string {
  const safe = Math.round(totalMinutes)
  if (!Number.isFinite(safe) || safe <= 0) return ''
  const hours = Math.floor(safe / 60)
  const mins = safe % 60
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`
  if (hours > 0) return `${hours}h`
  return `${mins}m`
}

/** Sum multiple Jira estimate strings accurately (e.g. `2h` + `1h 30m` -> `3h 30m`). */
export function sumEstimateStrings(values: readonly string[]): string {
  const totalMinutes = values.reduce((sum, raw) => sum + Math.round(estimateTextToHours(raw) * 60), 0)
  return totalMinutes > 0 ? minutesToEstimateText(totalMinutes) : ''
}

/**
 * Split one Jira estimate into two clean halves rounded to 15-minute increments
 * so the two halves add back up to the original estimate (e.g. `4h` -> `2h` + `2h`,
 * `3h` -> `1h 30m` + `1h 30m`, `45m` -> `30m` + `15m`, `15m` -> `15m` + `15m`).
 */
export function splitEstimateString(raw: string): [string, string] {
  const totalMinutes = Math.round(estimateTextToHours(raw) * 60)
  if (totalMinutes <= 0) return ['', '']
  if (totalMinutes <= 15) return [minutesToEstimateText(totalMinutes), minutesToEstimateText(totalMinutes)]
  const firstHalf = Math.max(15, Math.ceil(totalMinutes / 2 / 15) * 15)
  const secondHalf = Math.max(15, totalMinutes - firstHalf)
  return [minutesToEstimateText(firstHalf), minutesToEstimateText(secondHalf)]
}

function stripLeadingScopeBracket(summary: string): string {
  return summary.replace(/^\[(?:BE|FE|DB|QA|DEV\]\[BE|DEV\]\[FE)\]\s*/i, '').trim()
}

function stripPartSuffix(summary: string): string {
  return summary.replace(/\s*\(Phần\s*\d+\)\s*$/i, '').trim()
}

/**
 * Merge 2+ selected pending draft rows into a single Sub-task row at the position of
 * the first selected row, combining descriptions and summing `originalEstimate`.
 */
export function mergeBreakdownDraftRows(
  rows: readonly BreakdownDraftRow[],
  selectedIds: readonly string[],
  existingSubtasks: readonly ExistingSubtaskSummary[] = [],
): { rows: BreakdownDraftRow[]; mergedId: string | null } {
  const idSet = new Set(selectedIds)
  const targets = rows.filter((row) => idSet.has(row.id) && !row.createdKey)
  if (targets.length < 2) {
    return { rows: [...rows], mergedId: null }
  }

  const first = targets[0]!
  const uniqueScopes = [...new Set(targets.map((row) => row.scope))]
  const mergedScope: BreakdownScope = uniqueScopes.length === 1 ? uniqueScopes[0]! : first.scope

  const cleanTitles = targets.map((row) => stripLeadingScopeBracket(row.summary)).filter(Boolean)
  let rawMergedTitle = cleanTitles[0] || first.summary.trim()
  if (cleanTitles.length === 2) {
    const combined = `${cleanTitles[0]} & ${cleanTitles[1]}`
    rawMergedTitle = combined.length <= 110 ? combined : `${cleanTitles[0]} (+1 đầu việc)`
  } else if (cleanTitles.length > 2) {
    rawMergedTitle = `${cleanTitles[0]} (+${cleanTitles.length - 1} đầu việc)`
  }
  const mergedSummary = applyScopePrefix(rawMergedTitle, mergedScope, mergedScope !== 'OTHER')

  const mergedDescSections = targets.map((row, idx) => {
    const header = `### ${idx + 1}. ${row.summary.trim() || `Phần ${idx + 1}`}`
    const estMeta = row.originalEstimate.trim() ? ` (${row.originalEstimate.trim()})` : ''
    const body = row.description.trim()
    return body ? `${header}${estMeta}\n${body}` : `${header}${estMeta}`
  })
  const mergedDescription = mergedDescSections.join('\n\n')
  const mergedEstimate = sumEstimateStrings(targets.map((row) => row.originalEstimate))
  const mergedComponents = [...new Set(targets.flatMap((row) => row.components))]
  const mergedLabels = [...new Set(targets.flatMap((row) => row.labels))]
  const mergedPriority = targets.find((row) => row.priority.trim())?.priority ?? ''
  const mergedAssignee = targets.find((row) => row.assignee !== null)?.assignee ?? null

  const mergedId = `merged-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const mergedRow: BreakdownDraftRow = {
    id: mergedId,
    selected: true,
    scope: mergedScope,
    summary: mergedSummary,
    description: mergedDescription,
    originalEstimate: mergedEstimate,
    priority: mergedPriority,
    components: mergedComponents,
    labels: mergedLabels,
    assignee: mergedAssignee,
    duplicateOf: findPotentialDuplicateSubtask(mergedSummary, existingSubtasks),
    secretWarnings: scanDraftRowSecrets(mergedSummary, mergedDescription),
    error: null,
  }

  const nextRows: BreakdownDraftRow[] = []
  let inserted = false
  for (const row of rows) {
    if (idSet.has(row.id) && !row.createdKey) {
      if (!inserted) {
        nextRows.push(mergedRow)
        inserted = true
      }
      continue
    }
    nextRows.push(row)
  }

  return { rows: nextRows, mergedId }
}

function splitDescriptionSmart(description: string): [string, string] {
  const trimmed = description.trim()
  if (!trimmed) return ['', '']

  const lines = trimmed.replace(/\r\n/g, '\n').split('\n')
  const bulletIndices: number[] = []
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*(?:[-*•]\s*(?:\[[ xX]\]\s*)?|\d+[.)]\s+)/.test(lines[i]!)) {
      bulletIndices.push(i)
    }
  }

  if (bulletIndices.length >= 2) {
    const firstBulletIdx = bulletIndices[0]!
    const splitAtBullet = Math.ceil(bulletIndices.length / 2)
    const splitLineIdx = bulletIndices[splitAtBullet]!
    const prefix = lines.slice(0, firstBulletIdx).join('\n').trim()
    const firstPart = lines.slice(firstBulletIdx, splitLineIdx).join('\n').trim()
    const secondPart = lines.slice(splitLineIdx).join('\n').trim()
    return [
      prefix ? `${prefix}\n${firstPart}` : firstPart,
      prefix ? `${prefix}\n${secondPart}` : secondPart,
    ]
  }

  const paragraphs = trimmed.split(/\n{2,}/).filter((p) => p.trim().length > 0)
  if (paragraphs.length >= 2) {
    const mid = Math.ceil(paragraphs.length / 2)
    return [paragraphs.slice(0, mid).join('\n\n'), paragraphs.slice(mid).join('\n\n')]
  }

  return [trimmed, trimmed]
}

/**
 * Split 1 pending draft row into 2 adjacent editable rows, halving `originalEstimate`
 * cleanly and splitting checklist/paragraph descriptions when possible.
 */
export function splitBreakdownDraftRow(
  rows: readonly BreakdownDraftRow[],
  targetId: string,
  existingSubtasks: readonly ExistingSubtaskSummary[] = [],
): { rows: BreakdownDraftRow[]; splitIds: [string, string] | null } {
  const idx = rows.findIndex((row) => row.id === targetId && !row.createdKey)
  if (idx < 0) {
    return { rows: [...rows], splitIds: null }
  }

  const target = rows[idx]!
  const baseSummary = stripPartSuffix(target.summary)
  const summary1 = baseSummary ? `${baseSummary} (Phần 1)` : applyScopePrefix('Phần 1', target.scope, target.scope !== 'OTHER')
  const summary2 = baseSummary ? `${baseSummary} (Phần 2)` : applyScopePrefix('Phần 2', target.scope, target.scope !== 'OTHER')
  const [est1, est2] = splitEstimateString(target.originalEstimate)
  const [desc1, desc2] = splitDescriptionSmart(target.description)

  const id1 = `split-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const id2 = `split-b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

  const row1: BreakdownDraftRow = {
    ...target,
    id: id1,
    selected: true,
    summary: summary1,
    description: desc1,
    originalEstimate: est1,
    duplicateOf: findPotentialDuplicateSubtask(summary1, existingSubtasks),
    secretWarnings: scanDraftRowSecrets(summary1, desc1),
    error: null,
  }
  const row2: BreakdownDraftRow = {
    ...target,
    id: id2,
    selected: true,
    summary: summary2,
    description: desc2,
    originalEstimate: est2,
    duplicateOf: findPotentialDuplicateSubtask(summary2, existingSubtasks),
    secretWarnings: scanDraftRowSecrets(summary2, desc2),
    error: null,
  }

  const nextRows = [...rows.slice(0, idx), row1, row2, ...rows.slice(idx + 1)]
  return { rows: nextRows, splitIds: [id1, id2] }
}

export function buildSampleBreakdownJson(parentKey: string, scopes: readonly BreakdownScope[]): string {
  const wantBe = scopes.includes('BE') || scopes.length === 0
  const wantFe = scopes.includes('FE') || scopes.length === 0
  const subtasks: Array<{ scope: string; summary: string; description: string; originalEstimate: string }> = []
  if (wantBe) {
    subtasks.push(
      {
        scope: 'BE',
        summary: `[BE] Xây dựng API xử lý nghiệp vụ chính cho ${parentKey}`,
        description:
          '- Mục tiêu: Triển khai endpoint, validate DTO và xử lý idempotency.\n- Checklist:\n  - [ ] Implement controller + service\n  - [ ] Bổ sung unit test cho happy path & edge cases',
        originalEstimate: '4h',
      },
      {
        scope: 'BE',
        summary: `[BE] Kiểm tra ràng buộc dữ liệu & migration cho ${parentKey}`,
        description:
          '- Mục tiêu: Đảm bảo index/constraint và xử lý lỗi trả về mã HTTP rõ ràng.\n- Checklist:\n  - [ ] Cập nhật schema/query\n  - [ ] Kiểm tra hiệu năng truy vấn',
        originalEstimate: '2h',
      },
    )
  }
  if (wantFe) {
    subtasks.push({
      scope: 'FE',
      summary: `[FE] Hoàn thiện giao diện & tích hợp API cho ${parentKey}`,
      description:
        '- Mục tiêu: Kết nối API mới, xử lý loading/error state và validate form.\n- Checklist:\n  - [ ] Gắn API client & state\n  - [ ] Kiểm tra hiển thị Light/Dark Mode',
      originalEstimate: '3h',
    })
  }
  if (scopes.includes('QA')) {
    subtasks.push({
      scope: 'QA',
      summary: `[QA] Viết test case & kiểm thử hồi quy cho ${parentKey}`,
      description: '- Kiểm thử các kịch bản chính và edge cases theo Acceptance Criteria.',
      originalEstimate: '2h',
    })
  }
  return JSON.stringify({ parentKey, subtasks }, null, 2)
}
