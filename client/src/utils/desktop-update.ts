import type { DesktopUpdateInfo } from '../hooks/useDesktopBridge'

export type AboutUpdateClickDecision = 'open-modal' | 'check'
export type AboutUpdateCheckOutcome = 'open-modal' | 'notify-latest' | 'notify-error-and-open' | 'noop'

/**
 * Decides whether clicking the update button in AboutModal should immediately open the
 * UpdateChangelogModal (when an update is already available/downloading/downloaded/blocked)
 * or trigger a fresh checkForUpdates() call.
 */
export function resolveAboutUpdateButtonAction(
  state: DesktopUpdateInfo | null,
  hasBadge: boolean,
): AboutUpdateClickDecision {
  if (hasBadge) return 'open-modal'
  if (
    state &&
    (state.status === 'available' ||
      state.status === 'downloading' ||
      state.status === 'downloaded' ||
      state.status === 'floor-blocked')
  ) {
    return 'open-modal'
  }
  return 'check'
}

export function resolveAboutUpdateButtonLabel(
  state: DesktopUpdateInfo | null,
  hasBadge: boolean,
  checkingUpdate: boolean,
): string {
  if (checkingUpdate || state?.status === 'checking') return 'Đang kiểm tra...'
  if (state?.status === 'downloaded') return 'Cài bản cập nhật'
  if (state?.status === 'downloading') return `Đang tải (${state.downloadPercent}%)`
  if (hasBadge || state?.status === 'available' || state?.status === 'floor-blocked') {
    return 'Có bản cập nhật'
  }
  return 'Kiểm tra cập nhật'
}

export function resolveAboutUpdateCheckOutcome(next: DesktopUpdateInfo | null): AboutUpdateCheckOutcome {
  if (!next) return 'noop'
  if (
    next.status === 'available' ||
    next.status === 'downloading' ||
    next.status === 'downloaded' ||
    next.status === 'floor-blocked'
  ) {
    return 'open-modal'
  }
  if (next.status === 'not-available') {
    return 'notify-latest'
  }
  if (next.status === 'error') {
    return 'notify-error-and-open'
  }
  return 'noop'
}
