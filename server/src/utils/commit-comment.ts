function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildSuggestedComment(subjects: string[], taskKey: string): string {
  const pattern = new RegExp(`^\\[${escapeRegExp(taskKey)}\\]\\s*-\\s*`, 'i')
  const seen = new Set<string>()
  const lines: string[] = []
  for (const subject of subjects) {
    let text = subject.trim()
    let next = text.replace(pattern, '').trim()
    while (next !== text) {
      text = next
      next = text.replace(pattern, '').trim()
    }
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    lines.push(text)
  }
  return lines.join('\n')
}
