export type ReportFormatItem = {
  issueKey: string
  summary: string
  statusName?: string
  jiraUrl: string
  commits?: ReadonlyArray<{ subject: string }>
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch)
}

export function sanitizeHttpUrl(url: string): string {
  const trimmed = url.trim()
  return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : ''
}

export function withReporterPrefix(line: string, prefix: string): string {
  const cleanLine = line.trim()
  if (!cleanLine) return ''
  const cleanPrefix = prefix.trim()
  if (!cleanPrefix) return cleanLine
  const escapedPrefix = cleanPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const alreadyPrefixed = new RegExp(`^${escapedPrefix}\\s*-\\s*`, 'i')
  if (alreadyPrefixed.test(cleanLine)) {
    return `${cleanPrefix} - ${cleanLine.replace(alreadyPrefixed, '').trim()}`
  }
  return `${cleanPrefix} - ${cleanLine}`
}

export function cleanCommitSubject(subject: string, issueKey: string): string {
  const key = issueKey.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = key ? new RegExp(`^\\[${key}\\]\\s*(?:-\\s*)?`, 'i') : null
  let text = subject.trim()
  if (pattern) {
    text = text.replace(pattern, '').trim()
  }
  return text || subject.trim()
}

function uniqueCommitLines(item: ReportFormatItem): string[] {
  const seen = new Set<string>()
  const lines: string[] = []
  for (const commit of item.commits ?? []) {
    const cleaned = cleanCommitSubject(commit.subject, item.issueKey)
    if (!cleaned) continue
    const norm = cleaned.toLowerCase()
    if (seen.has(norm)) continue
    seen.add(norm)
    lines.push(cleaned)
  }
  return lines
}

export function formatConfluenceItemHtml(
  item: ReportFormatItem,
  options: { prefix: string; includeStatus?: boolean; includeCommitBullets?: boolean },
): string {
  const cleanPrefix = options.prefix.trim()
  const prefixLead = cleanPrefix ? `${escapeHtml(cleanPrefix)} - ` : ''
  const label = `${escapeHtml(item.issueKey)} - ${escapeHtml(item.summary)}`
  const safeUrl = sanitizeHttpUrl(item.jiraUrl)
  const linkHtml = safeUrl ? `<a href="${escapeHtml(safeUrl)}">${label}</a>` : label
  const statusText = item.statusName?.trim()
  const statusHtml = options.includeStatus && statusText ? ` <strong>${escapeHtml(statusText.toUpperCase())}</strong>` : ''
  const mainLine = `<p>${prefixLead}${linkHtml}${statusHtml}</p>`

  if (!options.includeCommitBullets) return mainLine
  const commits = uniqueCommitLines(item)
  if (commits.length === 0) return mainLine
  const listItems = commits.map((line) => `<li>${escapeHtml(line)}</li>`).join('')
  return `${mainLine}<ul>${listItems}</ul>`
}

export function formatConfluenceColumnHtml(options: {
  items: readonly ReportFormatItem[]
  customLines?: readonly string[]
  prefix: string
  includeStatus?: boolean
  includeCommitBullets?: boolean
}): string {
  const blocks: string[] = options.items.map((item) =>
    formatConfluenceItemHtml(item, {
      prefix: options.prefix,
      includeStatus: options.includeStatus,
      includeCommitBullets: options.includeCommitBullets,
    }),
  )
  for (const raw of options.customLines ?? []) {
    const text = withReporterPrefix(raw, options.prefix)
    if (!text) continue
    blocks.push(`<p>${escapeHtml(text)}</p>`)
  }
  return blocks.join('\n')
}

export function formatConfluenceItemUrlLine(
  item: Pick<ReportFormatItem, 'issueKey' | 'jiraUrl'>,
  prefix: string,
): string {
  const cleanPrefix = prefix.trim()
  const target = sanitizeHttpUrl(item.jiraUrl) || item.issueKey
  return cleanPrefix ? `${cleanPrefix} - ${target}` : target
}

export function formatConfluenceColumnUrls(options: {
  items: readonly ReportFormatItem[]
  customLines?: readonly string[]
  prefix: string
  includeCommitBullets?: boolean
}): string {
  const lines: string[] = []
  for (const item of options.items) {
    lines.push(formatConfluenceItemUrlLine(item, options.prefix))
    if (options.includeCommitBullets) {
      for (const commit of uniqueCommitLines(item)) {
        lines.push(`  - ${commit}`)
      }
    }
  }
  for (const raw of options.customLines ?? []) {
    const text = withReporterPrefix(raw, options.prefix)
    if (text) lines.push(text)
  }
  return lines.join('\n')
}

export function shortDayLabel(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim())
  if (!match) return isoDate
  return `${match[3]}/${match[2]}`
}

export function formatMorningStandupText(options: {
  reportDate: string
  previousDate: string
  reporterPrefix: string
  yesterdayItems: readonly ReportFormatItem[]
  yesterdayCustomLines?: readonly string[]
  todayItems: readonly ReportFormatItem[]
  todayCustomLines?: readonly string[]
  blockerText?: string
  includeCommitBullets?: boolean
}): string {
  const lines: string[] = []
  const prevLabel = shortDayLabel(options.previousDate)
  const todayLabel = shortDayLabel(options.reportDate)

  lines.push(`1. Đã làm (${prevLabel}):`)
  const hasYesterday = options.yesterdayItems.length > 0 || (options.yesterdayCustomLines?.some((line) => line.trim()) ?? false)
  if (!hasYesterday) {
    lines.push('- (Chưa chọn mục nào)')
  } else {
    for (const item of options.yesterdayItems) {
      const statusSuffix = item.statusName?.trim() ? ` [${item.statusName.trim().toUpperCase()}]` : ''
      lines.push(`- ${item.issueKey} - ${item.summary}${statusSuffix}`)
      if (options.includeCommitBullets) {
        for (const commit of uniqueCommitLines(item)) {
          lines.push(`  · ${commit}`)
        }
      }
    }
    for (const raw of options.yesterdayCustomLines ?? []) {
      const text = withReporterPrefix(raw, options.reporterPrefix)
      if (text) lines.push(`- ${text}`)
    }
  }

  lines.push('')
  lines.push(`2. Kế hoạch hôm nay (${todayLabel}):`)
  const hasToday = options.todayItems.length > 0 || (options.todayCustomLines?.some((line) => line.trim()) ?? false)
  if (!hasToday) {
    lines.push('- (Chưa pick task/bug)')
  } else {
    for (const item of options.todayItems) {
      lines.push(`- ${item.issueKey} - ${item.summary}`)
    }
    for (const raw of options.todayCustomLines ?? []) {
      const text = withReporterPrefix(raw, options.reporterPrefix)
      if (text) lines.push(`- ${text}`)
    }
  }

  lines.push('')
  lines.push('3. Khó khăn / Cần hỗ trợ:')
  const cleanBlocker = (options.blockerText ?? '').trim()
  if (!cleanBlocker) {
    lines.push('- Không có')
  } else {
    for (const row of cleanBlocker.split(/\r?\n/)) {
      const trimmed = row.trim()
      if (trimmed) lines.push(trimmed.startsWith('-') ? trimmed : `- ${trimmed}`)
    }
  }

  return lines.join('\n')
}
