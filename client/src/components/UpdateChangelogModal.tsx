import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
  Zap,
} from 'lucide-react'
import type { DesktopUpdateInfo } from '../hooks/useDesktopBridge'
import {
  formatReleaseDateLabel,
  formatTransferProgress,
  getLatestVersionLabel,
  parseReleaseNotesSections,
  STATIC_INSTALLER_PAGE_URL,
  type ReleaseBulletKind,
} from '../utils/desktop-update'

type Props = {
  open: boolean
  state: DesktopUpdateInfo | null
  onClose: () => void
  onCheck: () => Promise<DesktopUpdateInfo | null>
  onDownload: () => Promise<DesktopUpdateInfo | null>
  onInstall: () => Promise<{ blocked: boolean; reason: string | null }>
  onInstallLater?: () => Promise<DesktopUpdateInfo | null>
  onOpenExternal: (url: string) => Promise<void>
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

function bulletIcon(kind: ReleaseBulletKind) {
  if (kind === 'feat') return <Sparkles size={13} strokeWidth={1.5} className="mt-0.5 shrink-0 text-blue-600 dark:text-blue-400" />
  if (kind === 'fix') return <Wrench size={13} strokeWidth={1.5} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
  if (kind === 'perf') return <Zap size={13} strokeWidth={1.5} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
  return <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#71717A] dark:bg-zinc-500" />
}

export function UpdateChangelogModal({
  open,
  state,
  onClose,
  onCheck,
  onDownload,
  onInstall,
  onInstallLater,
  onOpenExternal,
  onNotify,
}: Props) {
  const [busy, setBusy] = useState(false)
  const [installBlockMsg, setInstallBlockMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setInstallBlockMsg(null)
      return
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const sections = useMemo(() => parseReleaseNotesSections(state?.releaseNotes), [state?.releaseNotes])

  if (!open || !state) return null

  const targetVersion = getLatestVersionLabel(state)
  const releasesUrl = state.downloadUrl || 'https://github.com/trunghieudw/dev-orchestrator/releases/latest'
  const transfer = formatTransferProgress(state)
  const releaseDateText = formatReleaseDateLabel(state.releaseDate)
  const activeJiraCount = state.activeSubmissionsCount ?? 0
  const isDeferredBusy = state.status === 'deferred-busy' || activeJiraCount > 0
  const isFloorBlocked = state.status === 'floor-blocked' || Boolean(state.isVersionFloorBlocked)

  async function handleCheck() {
    setBusy(true)
    setInstallBlockMsg(null)
    try {
      const next = await onCheck()
      if (next?.status === 'not-available') {
        onNotify('Bạn đang dùng phiên bản mới nhất', 'ok')
      }
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Không kiểm tra được cập nhật', 'err')
    } finally {
      setBusy(false)
    }
  }

  async function handleDownload() {
    setBusy(true)
    setInstallBlockMsg(null)
    try {
      const next = await onDownload()
      if (next?.status === 'error') {
        onNotify(next.error || 'Tải bản cập nhật thất bại', 'err')
      }
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Tải bản cập nhật thất bại', 'err')
    } finally {
      setBusy(false)
    }
  }

  async function handleInstall() {
    setBusy(true)
    setInstallBlockMsg(null)
    try {
      const res = await onInstall()
      if (res.blocked) {
        setInstallBlockMsg(res.reason || 'Đang bận xử lý tác vụ Jira, vui lòng thử lại sau ít giây.')
      }
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Không thể khởi động lại để cài đặt', 'err')
    } finally {
      setBusy(false)
    }
  }

  async function handleInstallLater() {
    if (!onInstallLater) {
      onClose()
      return
    }
    setBusy(true)
    try {
      await onInstallLater()
      onNotify('Đã lên lịch tự động cập nhật khi bạn thoát Dev Orchestrator', 'ok')
      onClose()
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Không đặt được lịch cập nhật khi thoát', 'err')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop z-50" onClick={onClose}>
      <div
        className="panel-enter modal !max-w-[560px] overflow-hidden !rounded-[16px] !border-[#E4E4E7] !bg-white !p-0 shadow-xl dark:!border-[#27272A] dark:!bg-[#09090B]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E4E4E7] px-5 pt-5 pb-4 dark:border-[#27272A]">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="update-modal-title" className="text-[15px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]">
                Cập nhật Dev Orchestrator
              </h2>
              <span className="inline-flex items-center rounded-full border border-[#E4E4E7] bg-[#F5F5F5] px-2.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#18181B] dark:border-[#27272A] dark:bg-[#18181B] dark:text-[#FAFAFA]">
                v{state.currentVersion}
                {targetVersion && targetVersion !== state.currentVersion ? ` → v${targetVersion}` : ''}
              </span>
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  state.channel === 'beta'
                    ? 'border-[#3B82F6]/40 bg-[#EFF6FF] text-[#1D4ED8] dark:border-[#60A5FA]/40 dark:bg-[#1E3A8A]/25 dark:text-[#60A5FA]'
                    : 'border-[#E4E4E7] bg-white text-[#52525B] dark:border-[#27272A] dark:bg-[#18181B] dark:text-zinc-300'
                }`}
              >
                {state.channel === 'beta' ? 'Beta' : 'Stable'}
              </span>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-[#71717A] dark:text-zinc-400">
              {releaseDateText ? <span className="tabular-nums">Phát hành {releaseDateText}</span> : null}
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  state.sha512Verified
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'border-[#E4E4E7] bg-[#F5F5F5] text-[#52525B] dark:border-[#27272A] dark:bg-[#18181B] dark:text-zinc-300'
                }`}
              >
                <ShieldCheck size={12} strokeWidth={1.5} />
                <span>{state.sha512Verified ? 'SHA-512 Verified' : 'Xác thực SHA-512'}</span>
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-[#E4E4E7] bg-[#F5F5F5] px-2 py-0.5 text-[11px] text-[#52525B] dark:border-[#27272A] dark:bg-[#18181B] dark:text-zinc-300">
                <CheckCircle2 size={12} strokeWidth={1.5} />
                <span>Tự động sao lưu data/ trước khi cài</span>
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#111111] dark:text-zinc-400 dark:hover:bg-[#18181B] dark:hover:text-[#FAFAFA]"
          >
            <X size={15} strokeWidth={1.5} />
          </button>
        </div>

        {/* Body */}
        <div className="scroll-stable min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {isFloorBlocked ? (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] p-3 text-[12.5px] text-[#991B1B] dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-300">
              <AlertTriangle size={16} strokeWidth={1.5} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  Cần cài đặt thủ công bản mới
                  {state.minimumSupportedVersion ? ` (yêu cầu từ v${state.minimumSupportedVersion})` : ''}
                </p>
                <p className="mt-0.5 opacity-90">
                  {state.floorReason ||
                    'Phiên bản hiện tại nằm dưới sàn cập nhật tự động (version floor). Hãy tải bộ cài .exe mới từ trang tĩnh để giữ nguyên toàn bộ cấu hình tại ~/.dev-orchestrator/.'}
                </p>
              </div>
            </div>
          ) : null}

          {isDeferredBusy || installBlockMsg || state.blockedReason ? (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-amber-500/35 bg-amber-500/10 p-3 text-[12.5px] text-amber-800 dark:text-amber-300">
              <Clock size={16} strokeWidth={1.5} className="mt-0.5 shrink-0" />
              <p className="min-w-0 flex-1">
                {activeJiraCount > 0
                  ? `Đang hoàn tất ${activeJiraCount} tác vụ Jira — sẽ tự mở khóa ngay sau đó.`
                  : installBlockMsg || state.blockedReason}
              </p>
            </div>
          ) : null}

          {state.deferredUntilQuit ? (
            <div className="flex items-center gap-2 rounded-[12px] border border-[#3B82F6]/30 bg-[#EFF6FF] px-3 py-2 text-[12px] text-[#1D4ED8] dark:border-[#60A5FA]/30 dark:bg-[#1E3A8A]/20 dark:text-[#60A5FA]">
              <Clock size={14} strokeWidth={1.5} className="shrink-0" />
              <span>Đã chọn “Cập nhật khi thoát” — gói cài đặt sẽ chạy tự động ngay khi bạn đóng ứng dụng.</span>
            </div>
          ) : null}

          {state.status === 'error' && state.error ? (
            <div className="flex items-start gap-2.5 rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] p-3 text-[12px] text-[#991B1B] dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-300">
              <AlertTriangle size={15} strokeWidth={1.5} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium">Không thể hoàn tất kiểm tra/tải bản cập nhật</p>
                <p className="break-words opacity-90">{state.error}</p>
              </div>
            </div>
          ) : null}

          <div className="rounded-[12px] border border-[#E4E4E7] bg-[#F5F5F5] p-3.5 dark:border-[#27272A] dark:bg-[#18181B]">
            <div className="mb-2.5 flex items-center justify-between gap-2 text-[12px] font-medium text-[#18181B] dark:text-[#FAFAFA]">
              <span>Chi tiết thay đổi phiên bản</span>
              {state.status === 'not-available' ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 size={13} strokeWidth={1.5} />
                  <span>Đang ở bản mới nhất</span>
                </span>
              ) : null}
            </div>

            {sections.length > 0 ? (
              <div className="space-y-3 rounded-[10px] border border-[#E4E4E7] bg-white p-3.5 text-[12.5px] leading-relaxed text-[#27272A] dark:border-[#27272A] dark:bg-[#09090B] dark:text-zinc-200">
                {sections.map((section, idx) => (
                  <div key={`${section.heading ?? 'group'}-${idx}`} className="space-y-1.5">
                    {section.heading ? (
                      <h3 className="text-[11.5px] font-semibold uppercase tracking-wide text-[#71717A] dark:text-zinc-400">
                        {section.heading}
                      </h3>
                    ) : null}
                    <ul className="space-y-1.5">
                      {section.bullets.map((bullet, bIdx) => (
                        <li key={bIdx} className="flex items-start gap-2">
                          {bulletIcon(bullet.kind)}
                          <span className="min-w-0 flex-1">{bullet.text}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-[10px] border border-[#E4E4E7] bg-white p-3.5 text-[12.5px] text-[#71717A] dark:border-[#27272A] dark:bg-[#09090B] dark:text-zinc-400">
                {state.releaseNotes?.trim() ||
                  'Chưa có changelog kèm theo từ gói cập nhật. Bạn có thể xem chi tiết đầy đủ trên GitHub Releases hoặc trang tải tĩnh.'}
              </div>
            )}
          </div>
        </div>

        {/* Fixed Footer */}
        <div className="border-t border-[#E4E4E7] bg-[#FAFAFA] px-5 py-3.5 dark:border-[#27272A] dark:bg-[#18181B]/70">
          {state.status === 'downloading' ? (
            <div className="mb-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium tabular-nums text-[#18181B] dark:text-[#FAFAFA]">
                <span>Đang tải gói cài đặt...</span>
                <span className="text-[#3B82F6] dark:text-[#60A5FA]">{transfer.summaryLine}</span>
              </div>
              <div className="h-[3px] overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-[#27272A]">
                <div
                  className="h-full rounded-full bg-[#3B82F6] transition-[width] duration-200 motion-reduce:transition-none dark:bg-[#60A5FA]"
                  style={{ width: `${transfer.percent}%` }}
                />
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void onOpenExternal(state.status === 'error' ? STATIC_INSTALLER_PAGE_URL : releasesUrl)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#E4E4E7] bg-white px-3 text-[12px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] dark:border-[#27272A] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-zinc-800"
              >
                <span>{state.status === 'error' ? 'Trang tải bộ cài' : 'GitHub Releases'}</span>
                <ExternalLink size={12.5} strokeWidth={1.5} />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 sm:flex-nowrap">
              {state.status === 'available' ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDownload()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#09090B] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A] disabled:opacity-60 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
                >
                  <ArrowDownToLine size={13.5} strokeWidth={1.5} />
                  <span>Tải bản cập nhật</span>
                </button>
              ) : state.status === 'downloading' ? (
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#E4E4E7] bg-white px-4 text-[12px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] dark:border-[#27272A] dark:bg-[#09090B] dark:text-[#FAFAFA] dark:hover:bg-zinc-800"
                >
                  <span>Tải ngầm</span>
                </button>
              ) : state.status === 'downloaded' || state.status === 'deferred-busy' ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleInstallLater()}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#E4E4E7] bg-white px-3.5 text-[12px] font-medium text-[#18181B] transition-colors hover:bg-[#F5F5F5] disabled:opacity-60 dark:border-[#27272A] dark:bg-[#09090B] dark:text-[#FAFAFA] dark:hover:bg-zinc-800"
                  >
                    <Clock size={13} strokeWidth={1.5} />
                    <span>{state.deferredUntilQuit ? 'Đã hẹn khi thoát' : 'Cập nhật khi thoát'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy || isDeferredBusy}
                    onClick={() => void handleInstall()}
                    title={
                      isDeferredBusy
                        ? `Đang hoàn tất ${activeJiraCount} tác vụ Jira — sẽ tự mở khóa ngay sau đó`
                        : 'Khởi động lại ứng dụng và cài đặt bản mới'
                    }
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#09090B] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A] disabled:cursor-not-allowed disabled:opacity-55 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
                  >
                    <RotateCcw size={13.5} strokeWidth={1.5} />
                    <span>
                      {isDeferredBusy
                        ? `Đợi ${activeJiraCount > 0 ? `${activeJiraCount} ` : ''}tác vụ Jira`
                        : 'Khởi động lại & Cập nhật'}
                    </span>
                  </button>
                </>
              ) : isFloorBlocked ? (
                <button
                  type="button"
                  onClick={() => void onOpenExternal(state.downloadUrl || STATIC_INSTALLER_PAGE_URL)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#09090B] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
                >
                  <span>Tải bộ cài mới</span>
                  <ExternalLink size={13} strokeWidth={1.5} />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy || state.status === 'checking'}
                  onClick={() => void handleCheck()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#09090B] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A] disabled:opacity-60 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
                >
                  <RefreshCw size={13} strokeWidth={1.5} className={state.status === 'checking' || busy ? 'animate-spin motion-reduce:animate-none' : ''} />
                  <span>
                    {state.status === 'checking' || busy
                      ? 'Đang kiểm tra...'
                      : state.status === 'error'
                        ? 'Thử lại'
                        : 'Kiểm tra cập nhật'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
