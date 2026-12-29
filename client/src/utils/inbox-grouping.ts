import type { TaskSummary } from '../types'

export const STANDALONE_GROUP_KEY = '__STANDALONE__'

export type InboxTaskGroup = {
  groupKey: string
  isStandalone: boolean
  parentSummary: string | null
  /** Task cha nếu bản thân nó cũng đang có trong danh sách Inbox (kể cả khi đang bật bộ lọc Ẩn US). */
  parentIssue: TaskSummary | null
  /** True nếu task cha đang hiện diện trong danh sách đã lọc hiện tại. */
  parentVisibleInList: boolean
  /** Danh sách task con (hoặc task độc lập nếu isStandalone = true). */
  items: TaskSummary[]
}

/**
 * Gom nhóm danh sách task ở Workspace theo cây Cha -> Con (`parentKey`).
 * Giữ nguyên thứ tự ưu tiên đầu vào của `filteredIssues` cho từng nhóm và từng item bên trong.
 */
export function groupInboxTasks(filteredIssues: TaskSummary[], allIssues: TaskSummary[]): InboxTaskGroup[] {
  const allByKey = new Map<string, TaskSummary>()
  for (const issue of allIssues) {
    allByKey.set(issue.key.toUpperCase(), issue)
  }

  const filteredByKey = new Map<string, TaskSummary>()
  for (const issue of filteredIssues) {
    filteredByKey.set(issue.key.toUpperCase(), issue)
  }

  const childrenByParent = new Map<string, TaskSummary[]>()
  const parentOrder: string[] = []
  const noParentIssues: TaskSummary[] = []

  for (const issue of filteredIssues) {
    const pKey = issue.parentKey?.trim().toUpperCase() || ''
    if (pKey) {
      let bucket = childrenByParent.get(pKey)
      if (!bucket) {
        bucket = []
        childrenByParent.set(pKey, bucket)
        parentOrder.push(pKey)
      }
      bucket.push(issue)
    } else {
      noParentIssues.push(issue)
    }
  }

  // Các issue không có parentKey nhưng lại chính là cha của ít nhất 1 item trong danh sách đã lọc
  // sẽ được gắn làm header của nhóm đó thay vì rơi xuống nhóm Độc lập.
  const standaloneItems: TaskSummary[] = []
  for (const issue of noParentIssues) {
    const keyUpper = issue.key.toUpperCase()
    if (!childrenByParent.has(keyUpper)) {
      standaloneItems.push(issue)
    }
  }

  const groups: InboxTaskGroup[] = []
  for (const parentKey of parentOrder) {
    const items = childrenByParent.get(parentKey) ?? []
    const parentInAll = allByKey.get(parentKey) ?? null
    const parentInFiltered = filteredByKey.get(parentKey) ?? null
    const summaryFromChild = items.find((item) => item.parentSummary)?.parentSummary ?? null
    groups.push({
      groupKey: parentKey,
      isStandalone: false,
      parentSummary: parentInAll?.summary || summaryFromChild,
      parentIssue: parentInAll,
      parentVisibleInList: Boolean(parentInFiltered),
      items,
    })
  }

  if (standaloneItems.length > 0) {
    groups.push({
      groupKey: STANDALONE_GROUP_KEY,
      isStandalone: true,
      parentSummary: null,
      parentIssue: null,
      parentVisibleInList: false,
      items: standaloneItems,
    })
  }

  return groups
}
