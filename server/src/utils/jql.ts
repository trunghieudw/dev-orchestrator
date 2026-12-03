const CONTROL_RE = /[\u0000-\u001f]/

/** Escape a value so it stays inside one Jira quoted string. */
export function escapeJqlString(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error('Giá trị lọc trống')
  }
  if (trimmed.length > 200) {
    throw new Error('Giá trị lọc quá dài')
  }
  if (CONTROL_RE.test(trimmed)) {
    throw new Error('Giá trị lọc chứa ký tự điều khiển')
  }
  return trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function buildMyTasksJql(text?: string): string {
  const parts = ['assignee = currentUser()', 'statusCategory != Done']
  if (text && text.trim()) {
    parts.push(`summary ~ "${escapeJqlString(text)}"`)
  }
  return `${parts.join(' AND ')} ORDER BY updated DESC`
}
