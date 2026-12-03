import { addIsoDays, isIsoDate } from './jira-sprint'

const DEFAULT_WORK_DAYS = [1, 2, 3, 4, 5]

/**
 * Steps backwards from `dateStr` (YYYY-MM-DD) to find the nearest preceding
 * working calendar day matching `workDays` and not listed in `skipDates`.
 */
export function getPreviousWorkDay(
  dateStr: string,
  workDays: readonly number[] = DEFAULT_WORK_DAYS,
  skipDates: readonly string[] = [],
): string {
  if (!isIsoDate(dateStr)) {
    throw new Error('Ngày không hợp lệ (YYYY-MM-DD)')
  }
  const normalizedDays = workDays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
  const allowed = new Set(normalizedDays.length > 0 ? normalizedDays : DEFAULT_WORK_DAYS)
  const skipped = new Set(skipDates)

  for (let offset = 1; offset <= 120; offset += 1) {
    const candidate = addIsoDays(dateStr, -offset)
    if (!candidate) break
    const [year, month, day] = candidate.split('-').map(Number)
    const weekday = new Date(year, month - 1, day).getDay()
    if (allowed.has(weekday) && !skipped.has(candidate)) {
      return candidate
    }
  }

  return addIsoDays(dateStr, -1) ?? dateStr
}
