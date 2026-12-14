import type { DesktopUpdateInfo } from '../hooks/useDesktopBridge'

export const STATIC_INSTALLER_PAGE_URL = 'https://trunghieudw.github.io/dev-orchestrator/'

export type AboutUpdateClickDecision = 'open-modal' | 'check'
export type AboutUpdateCheckOutcome = 'open-modal' | 'notify-latest' | 'notify-error-and-open' | 'noop'

export function getUpdatePercent(state: DesktopUpdateInfo | null | undefined): number {
  if (!state) return 0
  const raw =
    typeof state.percent === 'number' && (state.percent > 0 || !state.downloadPercent)
      ? state.percent
      : state.downloadPercent
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0
  return Math.min(100, Math.max(0, Math.round(raw)))
}

export function getLatestVersionLabel(state: DesktopUpdateInfo | null | undefined): string | null {
  if (!state) return null
  return state.latestVersion ?? state.availableVersion ?? null
}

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
      state.status === 'deferred-busy' ||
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
  if (state?.status === 'deferred-busy') return 'Đang đợi tác vụ Jira...'
  if (state?.status === 'downloaded') return 'Cài bản cập nhật'
  if (state?.status === 'downloading') return `Đang tải (${getUpdatePercent(state)}%)`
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
    next.status === 'deferred-busy' ||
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

function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0'
  return (bytes / (1024 * 1024)).toFixed(1)
}

export function formatTransferProgress(state: DesktopUpdateInfo): {
  percent: number
  transferredLabel: string
  totalLabel: string
  speedLabel: string
  summaryLine: string
} {
  const percent = getUpdatePercent(state)
  const transferred = state.transferredBytes ?? 0
  const total = state.totalBytes ?? 0
  const speed = state.bytesPerSecond ?? 0
  const transferredLabel = `${formatMegabytes(transferred)} MB`
  const totalLabel = `${formatMegabytes(total)} MB`
  const speedLabel = `${formatMegabytes(speed)} MB/s`
  const summaryLine =
    total > 0
      ? `${percent}% · ${formatMegabytes(transferred)} / ${totalLabel}${speed > 0 ? ` · ${speedLabel}` : ''}`
      : `${percent}%`

  return { percent, transferredLabel, totalLabel, speedLabel, summaryLine }
}

export function formatRelativeUpdateTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return 'Chưa kiểm tra'
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000))
  if (diffSec < 45) return 'Vừa xong'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} phút trước`
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return `${diffHours} giờ trước`
  return new Date(parsed).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatReleaseDateLabel(raw: string | null | undefined): string | null {
  if (!raw) return null
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  return date.toLocaleDateString('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

export type ReleaseBulletKind = 'feat' | 'fix' | 'perf' | 'note'

export type ReleaseNotesSection = {
  heading: string | null
  bullets: Array<{ kind: ReleaseBulletKind; text: string }>
}

function detectBulletKind(line: string, heading: string | null): ReleaseBulletKind {
  const hay = `${heading ?? ''} ${line}`.toLowerCase()
  if (/\b(fix|bug|hotfix|lỗi|sửa)\b/.test(hay)) return 'fix'
  if (/\b(feat|tính năng|thêm|mới|add)\b/.test(hay)) return 'feat'
  if (/\b(perf|polish|refactor|tối ưu|cải thiện|nâng cấp|ui|ux)\b/.test(hay)) return 'perf'
  return 'note'
}

export function parseReleaseNotesSections(markdown: string | null | undefined): ReleaseNotesSection[] {
  const clean = (markdown ?? '').trim()
  if (!clean) return []

  const sections: ReleaseNotesSection[] = []
  let current: ReleaseNotesSection = { heading: null, bullets: [] }

  const pushCurrent = () => {
    if (current.bullets.length > 0 || current.heading) {
      sections.push(current)
    }
  }

  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    const headingMatch = /^#{1,4}\s+(.+)$/.exec(line)
    if (headingMatch) {
      pushCurrent()
      current = { heading: headingMatch[1]!.replace(/[*_`]/g, '').trim(), bullets: [] }
      continue
    }

    const bulletText = line.replace(/^[-*•+]\s+/, '').replace(/^\d+\.\s+/, '').trim()
    if (!bulletText) continue
    current.bullets.push({
      kind: detectBulletKind(bulletText, current.heading),
      text: bulletText.replace(/\*\*(.+?)\*\*/g, '$1'),
    })
  }

  pushCurrent()
  return sections.filter((sec) => sec.bullets.length > 0)
}

export type StorageGuardUpdateAction =
  | 'check-and-download'
  | 'download'
  | 'downloading'
  | 'install'
  | 'open-manual'

export function resolveStorageGuardUpdateAction(
  state: DesktopUpdateInfo | null | undefined,
): StorageGuardUpdateAction {
  if (!state) return 'check-and-download'
  if (state.status === 'floor-blocked' || state.isVersionFloorBlocked) return 'open-manual'
  if (state.status === 'downloaded' || state.status === 'deferred-busy') return 'install'
  if (state.status === 'downloading') return 'downloading'
  if (state.status === 'available') return 'download'
  return 'check-and-download'
}
