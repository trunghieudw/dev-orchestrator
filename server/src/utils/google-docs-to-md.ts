export type GoogleDocTextRun = {
  content?: string
  textStyle?: {
    bold?: boolean
    italic?: boolean
    strikethrough?: boolean
    weightedFontFamily?: { fontFamily?: string }
    link?: { url?: string }
  }
}

export type GoogleDocParagraph = {
  elements?: Array<{ textRun?: GoogleDocTextRun }>
  paragraphStyle?: {
    namedStyleType?: string
  }
  bullet?: {
    listId?: string
    nestingLevel?: number
  }
}

export type GoogleDocTableCell = {
  content?: GoogleDocStructuralElement[]
}

export type GoogleDocTableRow = {
  tableCells?: GoogleDocTableCell[]
}

export type GoogleDocTable = {
  tableRows?: GoogleDocTableRow[]
}

export type GoogleDocStructuralElement = {
  startIndex?: number
  endIndex?: number
  paragraph?: GoogleDocParagraph
  table?: GoogleDocTable
}

export type GoogleDocLike = {
  title?: string
  body?: {
    content?: GoogleDocStructuralElement[]
  }
  lists?: Record<
    string,
    {
      listProperties?: {
        nestingLevels?: Array<{ glyphType?: string; glyphSymbol?: string }>
      }
    }
  >
}

const MONOSPACE_FONTS = new Set(['consolas', 'courier new', 'roboto mono', 'fira code', 'jetbrains mono', 'monospace'])

function isMonospaceStyle(style?: GoogleDocTextRun['textStyle']): boolean {
  const family = style?.weightedFontFamily?.fontFamily?.trim().toLowerCase() ?? ''
  return Boolean(family && MONOSPACE_FONTS.has(family))
}

function formatInlineRun(run: GoogleDocTextRun): { text: string; isMono: boolean } {
  const raw = run.content ?? ''
  if (!raw || raw === '\n') return { text: '', isMono: false }
  const clean = raw.replace(/\n$/g, '')
  if (!clean) return { text: '', isMono: false }

  const style = run.textStyle
  const mono = isMonospaceStyle(style)
  const trimmed = clean.trim()
  if (!trimmed) return { text: clean, isMono: mono }

  const lead = clean.slice(0, clean.indexOf(trimmed))
  const trail = clean.slice(clean.indexOf(trimmed) + trimmed.length)

  let formatted = trimmed
  if (mono && !formatted.includes('`')) {
    formatted = `\`${formatted}\``
  } else {
    if (style?.bold) formatted = `**${formatted}**`
    if (style?.italic) formatted = `*${formatted}*`
    if (style?.strikethrough) formatted = `~~${formatted}~~`
  }
  if (style?.link?.url) {
    formatted = `[${formatted}](${style.link.url})`
  }
  return { text: `${lead}${formatted}${trail}`, isMono: mono }
}

function headingPrefix(namedStyle?: string): string {
  switch (namedStyle) {
    case 'TITLE':
    case 'HEADING_1':
      return '# '
    case 'SUBTITLE':
    case 'HEADING_2':
      return '## '
    case 'HEADING_3':
      return '### '
    case 'HEADING_4':
      return '#### '
    case 'HEADING_5':
      return '##### '
    case 'HEADING_6':
      return '###### '
    default:
      return ''
  }
}

function isOrderedBullet(doc: GoogleDocLike, bullet: NonNullable<GoogleDocParagraph['bullet']>): boolean {
  const listId = bullet.listId
  if (!listId || !doc.lists?.[listId]) return false
  const level = bullet.nestingLevel ?? 0
  const glyphType = doc.lists[listId]?.listProperties?.nestingLevels?.[level]?.glyphType ?? ''
  return /DECIMAL|ALPHA|ROMAN/i.test(glyphType)
}

function extractPlainParagraphText(paragraph: GoogleDocParagraph): {
  rawText: string
  formattedText: string
  allMonospace: boolean
} {
  const rawParts: string[] = []
  const fmtParts: string[] = []
  let hasNonEmpty = false
  let allMonospace = true

  for (const el of paragraph.elements ?? []) {
    if (!el.textRun) continue
    const raw = (el.textRun.content ?? '').replace(/\n$/g, '')
    if (!raw) continue
    rawParts.push(raw)
    if (raw.trim()) {
      hasNonEmpty = true
      if (!isMonospaceStyle(el.textRun.textStyle)) {
        allMonospace = false
      }
    }
    fmtParts.push(formatInlineRun(el.textRun).text)
  }

  return {
    rawText: rawParts.join(''),
    formattedText: fmtParts.join(''),
    allMonospace: hasNonEmpty && allMonospace,
  }
}

function renderTableToGfm(table: GoogleDocTable, doc: GoogleDocLike): string {
  const rows = table.tableRows ?? []
  if (rows.length === 0) return ''

  const matrix: string[][] = rows.map((row) =>
    (row.tableCells ?? []).map((cell) => {
      const cellLines: string[] = []
      for (const el of cell.content ?? []) {
        if (el.paragraph) {
          const text = extractPlainParagraphText(el.paragraph).formattedText.trim()
          if (text) cellLines.push(text)
        }
      }
      return cellLines.join(' <br> ').replace(/\|/g, '\\|')
    }),
  )

  const colCount = Math.max(1, ...matrix.map((r) => r.length))
  const normalized = matrix.map((r) => {
    const copy = [...r]
    while (copy.length < colCount) copy.push('')
    return copy
  })

  const header = normalized[0]!
  const divider = header.map(() => '---')
  const out = [
    `| ${header.join(' | ')} |`,
    `| ${divider.join(' | ')} |`,
    ...normalized.slice(1).map((r) => `| ${r.join(' | ')} |`),
  ]
  void doc
  return out.join('\n')
}

/**
 * Chuyển JSON của Google Docs API v1 sang GitHub Flavored Markdown (GFM) sạch,
 * trả kèm `endIndex` của tài liệu để nối nhật ký tiến độ chính xác.
 */
export function googleDocToMarkdown(rawDoc: Record<string, unknown>): {
  title: string
  markdown: string
  endIndex: number
} {
  const doc = rawDoc as unknown as GoogleDocLike
  const title = typeof doc.title === 'string' ? doc.title.trim() : ''
  const elements = doc.body?.content ?? []
  let endIndex = 1
  for (const el of elements) {
    if (typeof el.endIndex === 'number' && el.endIndex > endIndex) {
      endIndex = el.endIndex
    }
  }

  const blocks: string[] = []
  let codeBuffer: string[] = []
  let listBuffer: string[] = []

  const flushCode = () => {
    if (codeBuffer.length === 0) return
    blocks.push(['```', ...codeBuffer, '```'].join('\n'))
    codeBuffer = []
  }

  const flushList = () => {
    if (listBuffer.length === 0) return
    blocks.push(listBuffer.join('\n'))
    listBuffer = []
  }

  for (const el of elements) {
    if (el.table) {
      flushCode()
      flushList()
      const tableMd = renderTableToGfm(el.table, doc)
      if (tableMd) blocks.push(tableMd)
      continue
    }

    if (!el.paragraph) continue
    const para = el.paragraph
    const prefix = headingPrefix(para.paragraphStyle?.namedStyleType)
    const extracted = extractPlainParagraphText(para)

    if (para.bullet) {
      flushCode()
      if (!extracted.formattedText.trim()) continue
      const indent = '  '.repeat(Math.min(4, para.bullet.nestingLevel ?? 0))
      const marker = isOrderedBullet(doc, para.bullet) ? '1.' : '-'
      listBuffer.push(`${indent}${marker} ${extracted.formattedText.trim()}`)
      continue
    }

    flushList()

    // Đoạn code monospace nhiều dòng hoặc không phải heading
    if (!prefix && extracted.allMonospace && extracted.rawText.trim() && !extracted.rawText.trim().startsWith('`')) {
      codeBuffer.push(extracted.rawText)
      continue
    }

    flushCode()
    const line = extracted.formattedText.trim()
    if (!line) continue
    blocks.push(prefix ? `${prefix}${extracted.rawText.trim()}` : line)
  }

  flushCode()
  flushList()

  return {
    title,
    markdown: blocks.join('\n\n').trim(),
    endIndex,
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Trích riêng khối Markdown của một `taskId` (vd: `ACME-001` hoặc `DO-049`) từ tài liệu đặc tả tổng.
 * Dừng ở heading kế tiếp có cấp độ bằng hoặc cao hơn heading mở đầu của task.
 */
export function extractTaskSectionFromDocMarkdown(
  fullMarkdown: string,
  taskId: string,
  sectionRef?: string,
): string | null {
  if (!fullMarkdown.trim()) return null
  const lines = fullMarkdown.replace(/\r\n/g, '\n').split('\n')
  const cleanId = taskId.trim()
  const cleanRef = (sectionRef ?? '').trim().replace(/^#+\s*/, '')

  const idRe = cleanId ? new RegExp(`\\b${escapeRegExp(cleanId)}\\b`, 'i') : null
  const refRe = cleanRef ? new RegExp(escapeRegExp(cleanRef), 'i') : null

  let startIdx = -1
  let startLevel = 0

  for (let i = 0; i < lines.length; i += 1) {
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(lines[i]!)
    if (!headingMatch) continue
    const level = headingMatch[1]!.length
    const headingText = headingMatch[2]!.trim()
    const matchesRef = Boolean(refRe && refRe.test(headingText))
    const matchesId = Boolean(idRe && idRe.test(headingText))
    if (matchesRef || matchesId) {
      startIdx = i
      startLevel = level
      break
    }
  }

  if (startIdx < 0) return null

  const out: string[] = [lines[startIdx]!]
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const headingMatch = /^(#{1,6})\s+/.exec(lines[i]!)
    if (headingMatch && headingMatch[1]!.length <= startLevel) {
      break
    }
    out.push(lines[i]!)
  }

  return out.join('\n').trim()
}
