export type GoogleAgentMode = 'auto-safe' | 'supervised' | 'supervised-strict'

export type DoRFieldKey =
  | 'objectiveAndNonScope'
  | 'targetFilesOrModules'
  | 'acceptanceCriteriaAndEdgeCases'
  | 'agentMode'

export const DOR_FIELD_LABELS: Record<DoRFieldKey, string> = {
  objectiveAndNonScope: 'Objective & Non-Scope',
  targetFilesOrModules: 'Target Files / Modules',
  acceptanceCriteriaAndEdgeCases: 'Acceptance Criteria & Edge Cases',
  agentMode: 'Agent Mode (auto-safe | supervised | supervised-strict)',
}

export type GoogleTaskRowForDoR = {
  taskId: string
  title: string
  status: string
  acNotes?: string
  dorFields?: {
    objectiveAndNonScope?: string
    targetFilesOrModules?: string
    acceptanceCriteriaAndEdgeCases?: string
    agentMode?: string
  }
}

export type GoogleTaskDoREvaluation = {
  dorPassed: boolean
  passedCount: number
  totalRequired: 4
  missingFields: DoRFieldKey[]
  isNonGoal: boolean
  extracted: {
    objectiveAndNonScope: string
    targetFilesOrModules: string
    acceptanceCriteriaAndEdgeCases: string
    agentMode: GoogleAgentMode | null
  }
}

const NON_GOAL_RE = /\b(?:non[-_\s]?goal|won'?t(?:\s+do)?|khong\s+lam|không\s+làm)\b/i

export function normalizeGoogleAgentMode(raw: string | null | undefined): {
  mode: GoogleAgentMode | null
  isNonGoal: boolean
} {
  const clean = (raw ?? '').trim().toLowerCase()
  if (!clean) return { mode: null, isNonGoal: false }
  if (NON_GOAL_RE.test(clean)) return { mode: null, isNonGoal: true }
  if (clean === 'auto-safe' || clean === 'autosafe' || clean === 'auto_safe') {
    return { mode: 'auto-safe', isNonGoal: false }
  }
  if (
    clean === 'supervised-strict' ||
    clean === 'supervised_strict' ||
    clean === 'strict'
  ) {
    return { mode: 'supervised-strict', isNonGoal: false }
  }
  if (clean === 'supervised') {
    return { mode: 'supervised', isNonGoal: false }
  }
  return { mode: null, isNonGoal: false }
}

function extractTaggedBlock(notes: string, tagNames: readonly string[]): string {
  if (!notes.trim()) return ''
  const pattern = tagNames.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const re = new RegExp(
    `\\[(?:${pattern})\\]\\s*:?\\s*([\\s\\S]*?)(?=\\n\\s*\\[[A-Za-zÀ-ỹ0-9_\\s/-]+\\]|$)`,
    'i',
  )
  const match = re.exec(notes)
  return (match?.[1] ?? '').trim()
}

function extractDocSubSection(markdown: string, keywords: readonly string[]): string {
  if (!markdown.trim()) return ''
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const kwRe = new RegExp(keywords.join('|'), 'i')

  let startIdx = -1
  let startLevel = 0
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const hMatch = /^(#{2,6})\s+(.+)$/.exec(line)
    if (hMatch && kwRe.test(hMatch[2]!)) {
      startIdx = i + 1
      startLevel = hMatch[1]!.length
      break
    }
    const boldInline = /^\s*(?:[-*]\s*)?\*\*([^*]+)\*\*\s*:?\s*(.+)$/.exec(line)
    if (boldInline && kwRe.test(boldInline[1]!)) {
      return boldInline[2]!.trim()
    }
  }

  if (startIdx < 0) return ''
  const collected: string[] = []
  for (let i = startIdx; i < lines.length; i += 1) {
    const hMatch = /^(#{1,6})\s+/.exec(lines[i]!)
    if (hMatch && hMatch[1]!.length <= startLevel) break
    collected.push(lines[i]!)
  }
  return collected.join('\n').trim()
}

function extractAgentModeFromText(text: string): string {
  if (!text.trim()) return ''
  const tagged = extractTaggedBlock(text, ['AgentMode', 'Agent Mode', 'Mode'])
  if (tagged) return tagged.split(/\r?\n/)[0]!.trim()
  const inline = /(?:agent\s*mode|chế\s*độ\s*agent)\s*[:=-]\s*`?([A-Za-z_-]+)`?/i.exec(text)
  return (inline?.[1] ?? '').trim()
}

/**
 * Chấm Cổng Definition of Ready (DoR) 4 trường bắt buộc cho task từ Google Sheets / Google Docs (`DO-027`).
 * Từ chối task có trạng thái/nhãn `Non-Goal` hoặc thiếu bất kỳ trường nào trong 4 trường.
 */
export function evaluateGoogleTaskDoR(
  row: GoogleTaskRowForDoR,
  docSectionMarkdown?: string | null,
): GoogleTaskDoREvaluation {
  const notes = row.acNotes ?? ''
  const doc = docSectionMarkdown ?? ''

  // Objective & Non-Scope
  let objectiveAndNonScope = (row.dorFields?.objectiveAndNonScope ?? '').trim()
  if (!objectiveAndNonScope) {
    const goalPart = extractTaggedBlock(notes, ['Goal', 'Objective', 'Mục tiêu'])
    const nonScopePart = extractTaggedBlock(notes, ['Non-Scope', 'NonScope', 'Out of Scope', 'Ngoài phạm vi'])
    if (goalPart && nonScopePart) {
      objectiveAndNonScope = `Goal: ${goalPart}\nNon-Scope: ${nonScopePart}`
    } else if (goalPart && /non[-_\s]?scope|ngoài phạm vi/i.test(goalPart)) {
      objectiveAndNonScope = goalPart
    }
  }
  if (!objectiveAndNonScope && doc) {
    const docObj = extractDocSubSection(doc, ['objective', 'mục tiêu', 'goal'])
    const docNon = extractDocSubSection(doc, ['non-scope', 'non scope', 'out of scope', 'ngoài phạm vi'])
    if (docObj && docNon) {
      objectiveAndNonScope = `${docObj}\nNon-Scope: ${docNon}`
    } else if (docObj && /non[-_\s]?scope|ngoài phạm vi/i.test(docObj)) {
      objectiveAndNonScope = docObj
    }
  }

  // Target Files / Modules
  let targetFilesOrModules = (row.dorFields?.targetFilesOrModules ?? '').trim()
  if (!targetFilesOrModules) {
    targetFilesOrModules = extractTaggedBlock(notes, ['Files', 'Target Files', 'Modules', 'File mục tiêu'])
  }
  if (!targetFilesOrModules && doc) {
    targetFilesOrModules = extractDocSubSection(doc, [
      'target files',
      'target modules',
      'files / modules',
      'file mục tiêu',
      'module cần sửa',
    ])
  }

  // Acceptance Criteria & Edge Cases
  let acceptanceCriteriaAndEdgeCases = (row.dorFields?.acceptanceCriteriaAndEdgeCases ?? '').trim()
  if (!acceptanceCriteriaAndEdgeCases) {
    const acPart = extractTaggedBlock(notes, ['AC', 'Acceptance Criteria', 'Tiêu chí nghiệm thu'])
    const edgePart = extractTaggedBlock(notes, ['Edge Cases', 'Edge', 'Biên'])
    acceptanceCriteriaAndEdgeCases = [acPart, edgePart].filter(Boolean).join('\n')
  }
  if (!acceptanceCriteriaAndEdgeCases && doc) {
    const docAc = extractDocSubSection(doc, ['acceptance criteria', 'tiêu chí nghiệm thu', 'edge cases'])
    acceptanceCriteriaAndEdgeCases = docAc
  }

  // Agent Mode
  const rawModeCandidate =
    (row.dorFields?.agentMode ?? '').trim() ||
    extractAgentModeFromText(notes) ||
    extractAgentModeFromText(doc)
  const statusNonGoal = NON_GOAL_RE.test(row.status) || NON_GOAL_RE.test(row.title)
  const parsedMode = normalizeGoogleAgentMode(rawModeCandidate)
  const isNonGoal = statusNonGoal || parsedMode.isNonGoal
  const agentMode = isNonGoal ? null : parsedMode.mode

  const missingFields: DoRFieldKey[] = []
  if (!objectiveAndNonScope) missingFields.push('objectiveAndNonScope')
  if (!targetFilesOrModules) missingFields.push('targetFilesOrModules')
  if (!acceptanceCriteriaAndEdgeCases) missingFields.push('acceptanceCriteriaAndEdgeCases')
  if (!agentMode) missingFields.push('agentMode')

  const passedCount = 4 - missingFields.length

  return {
    dorPassed: !isNonGoal && missingFields.length === 0,
    passedCount,
    totalRequired: 4,
    missingFields,
    isNonGoal,
    extracted: {
      objectiveAndNonScope,
      targetFilesOrModules,
      acceptanceCriteriaAndEdgeCases,
      agentMode,
    },
  }
}
