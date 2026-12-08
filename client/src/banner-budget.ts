// Ngân sách banner hệ thống: tối đa 1 banner hiện cùng lúc, phần còn lại gom vào chip "+N nhắc nhở".
// Logic thuần (không phụ thuộc React/DOM) để test bằng node:test.

export const BANNER_PRIORITY = {
  liveSync: 1,
  logwork: 2,
  dueNotes: 3,
} as const

export type BannerCandidate<Id extends string = string> = {
  id: Id
  /** Số nhỏ hơn = ưu tiên cao hơn. */
  priority: number
  active: boolean
}

export type BannerBudget<Id extends string = string> = {
  /** Banner ưu tiên cao nhất đang active (null nếu không có banner nào). */
  primaryId: Id | null
  /** Các banner được render đầy đủ, theo thứ tự ưu tiên. */
  visibleIds: Id[]
  /** Các banner đang bị gom vào chip (rỗng khi đã mở rộng). */
  hiddenIds: Id[]
  /** Số banner sẽ bị gom khi thu gọn; > 0 nghĩa là cần hiện chip (dù đang mở rộng hay không). */
  overflowCount: number
}

/**
 * Chọn banner hiển thị. Sắp xếp ổn định theo priority, cùng priority giữ thứ tự đầu vào.
 * `expanded = true` hiện tất cả banner active (người dùng bấm chip để xem hết).
 */
export function selectBanners<Id extends string>(
  candidates: readonly BannerCandidate<Id>[],
  expanded = false,
): BannerBudget<Id> {
  const active = candidates
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ candidate }) => candidate.active)
    .sort((a, b) => a.candidate.priority - b.candidate.priority || a.index - b.index)
    .map(({ candidate }) => candidate.id)

  const primaryId = active[0] ?? null
  const overflowCount = Math.max(0, active.length - 1)
  if (expanded) {
    return { primaryId, visibleIds: active, hiddenIds: [], overflowCount }
  }
  return {
    primaryId,
    visibleIds: primaryId ? [primaryId] : [],
    hiddenIds: active.slice(1),
    overflowCount,
  }
}

/** Nhãn chip: "+N nhắc nhở" khi thu gọn, "Thu gọn" khi đang mở rộng; null nếu không cần chip. */
export function bannerChipLabel(budget: Pick<BannerBudget, 'overflowCount' | 'hiddenIds'>): string | null {
  if (budget.overflowCount <= 0) return null
  return budget.hiddenIds.length > 0 ? `+${budget.hiddenIds.length} nhắc nhở` : 'Thu gọn'
}
