export function isInProgressStatus(status: string, statusCategory: string | null | undefined): boolean {
  const category = (statusCategory ?? '').trim().toLowerCase()
  if (category === 'indeterminate' || category === 'in progress' || category === 'in-progress') return true
  if (category === 'new' || category === 'done') return false
  return /in progress|đang làm|đang thực hiện/i.test(status.trim())
}

/** Pack when the task is still open and not already in progress. Logwork once work has started or closed. */
export function primaryAction(status: string, statusCategory: string | null | undefined): 'pack' | 'log' {
  const category = (statusCategory ?? '').trim().toLowerCase()
  if (category === 'indeterminate' || category === 'in progress' || category === 'in-progress' || category === 'done') return 'log'
  if (category === 'new') return 'pack'
  const name = status.trim().toLowerCase()
  if (/in progress|đang làm|đang thực hiện|doing|in development/.test(name)) return 'log'
  if (/done|closed|resolved|hoàn thành|đã xong|đã đóng/.test(name)) return 'log'
  return 'pack'
}
