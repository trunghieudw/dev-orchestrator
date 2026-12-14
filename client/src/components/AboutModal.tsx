import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react'
import { errorText, getDiagnosticsBundle } from '../api/client'
import { QUICK_CAPTURE_HOTKEY_OPTIONS, type DesktopUpdateChannel, type UseDesktopBridgeResult } from '../hooks/useDesktopBridge'
import type { AppAboutInfo } from '../types'
import { SelectDropdown } from './SelectDropdown'
import { SlidingTabs } from './SlidingTabs'
import {
  formatRelativeUpdateTime,
  formatTransferProgress,
  getLatestVersionLabel,
  resolveAboutUpdateCheckOutcome,
  STATIC_INSTALLER_PAGE_URL,
} from '../utils/desktop-update'

type Props = {
  open: boolean
  info: AppAboutInfo | null
  desktop?: UseDesktopBridgeResult
  onClose: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

const FALLBACK_INFO: AppAboutInfo = {
  app: 'Dev Orchestrator',
  version: '1.0.0',
  author: 'Lê Trung Hiếu',
  handle: 'trunghieudw',
  repositoryUrl: 'https://github.com/trunghieudw/dev-orchestrator',
  commitSha: 'dev',
  builtAt: '',
  channel: 'stable',
  runtimeMode: 'dev',
  nodeVersion: '—',
  appHomeDir: '%USERPROFILE%\\.dev-orchestrator',
}

function formatBuiltAt(raw: string): string {
  if (!raw || raw === 'dev') return 'Bản dev (chưa đóng gói)'
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  return date.toLocaleString('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function AboutModal({ open, info, desktop, onClose, onNotify }: Props) {
  const [copiedPath, setCopiedPath] = useState(false)
  const [copiedSupport, setCopiedSupport] = useState(false)
  const [diagOpen, setDiagOpen] = useState(false)
  const [diagLoading, setDiagLoading] = useState(false)
  const [diagMarkdown, setDiagMarkdown] = useState<string | null>(null)
  const [copiedDiag, setCopiedDiag] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)

  useEffect(() => {
    if (!open) {
      setDiagOpen(false)
      return
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const about = info ?? FALLBACK_INFO
  const releasesUrl = `${about.repositoryUrl.replace(/\/+$/, '')}/releases`
  const shortCommit = about.commitSha && about.commitSha !== 'unknown' ? `#${about.commitSha}` : null
  const modeLabel = about.runtimeMode === 'single-server' ? 'Single-Server (API + UI)' : 'Dev Mode'
  const versionFloor = about.versionFloor
  const updateState = desktop?.updateState ?? null
  const targetVer = getLatestVersionLabel(updateState)
  const activeChannel = desktop?.settings?.updateChannel ?? about.channel

  async function handleToggleDiagnostics() {
    if (diagOpen && diagMarkdown) {
      setDiagOpen(false)
      return
    }
    setDiagOpen(true)
    setDiagLoading(true)
    try {
      const res = await getDiagnosticsBundle()
      setDiagMarkdown(res.markdown)
    } catch (error) {
      onNotify(errorText(error), 'err')
      setDiagOpen(false)
    } finally {
      setDiagLoading(false)
    }
  }

  async function handleCopyDiagnostics() {
    if (!diagMarkdown) return
    try {
      await navigator.clipboard.writeText(diagMarkdown)
      setCopiedDiag(true)
      onNotify('Đã sao chép gói chẩn đoán lỗi (đã lọc PAT & URL nội bộ)', 'ok')
      window.setTimeout(() => setCopiedDiag(false), 1800)
    } catch {
      onNotify('Không sao chép được clipboard', 'err')
    }
  }

  function handleDownloadDiagnostics() {
    if (!diagMarkdown) return
    const blob = new Blob([diagMarkdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    const stamp = new Date().toISOString().slice(0, 10)
    link.href = url
    link.download = `dev-orchestrator-diagnostics-v${about.version}-${stamp}.md`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    onNotify('Đã tải file diagnostics Markdown', 'ok')
  }

  async function handleCopyPath() {
    try {
      await navigator.clipboard.writeText(about.appHomeDir)
      setCopiedPath(true)
      onNotify('Đã sao chép đường dẫn thư mục dữ liệu', 'ok')
      window.setTimeout(() => setCopiedPath(false), 1800)
    } catch {
      onNotify('Không sao chép được clipboard', 'err')
    }
  }

  async function handleCopySupport() {
    const lines = [
      `${about.app} v${about.version}${shortCommit ? ` (${shortCommit})` : ''}`,
      `Author: ${about.author} (@${about.handle})`,
      `Channel: ${activeChannel}`,
      `Runtime: ${modeLabel}`,
      `Node: ${about.nodeVersion}`,
      `Built At: ${about.builtAt || 'dev'}`,
      `Releases: ${releasesUrl}`,
    ].join('\n')
    try {
      await navigator.clipboard.writeText(lines)
      setCopiedSupport(true)
      onNotify('Đã sao chép thông tin hỗ trợ', 'ok')
      window.setTimeout(() => setCopiedSupport(false), 1800)
    } catch {
      onNotify('Không sao chép được clipboard', 'err')
    }
  }

  async function handleCheckUpdates() {
    if (!desktop) return
    setCheckingUpdate(true)
    try {
      const next = await desktop.checkForUpdates()
      const outcome = resolveAboutUpdateCheckOutcome(next)
      if (outcome === 'notify-latest') {
        onNotify('Bạn đang dùng phiên bản mới nhất', 'ok')
      } else if (outcome === 'notify-error-and-open') {
        onNotify(next?.error || 'Không kiểm tra được cập nhật', 'err')
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setCheckingUpdate(false)
    }
  }

  async function handleDirectDownload() {
    if (!desktop) return
    setActionBusy(true)
    try {
      const next = await desktop.downloadUpdate()
      if (next?.status === 'error') {
        onNotify(next.error || 'Tải bản cập nhật thất bại', 'err')
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setActionBusy(false)
    }
  }

  async function handleDirectInstall() {
    if (!desktop) return
    setActionBusy(true)
    try {
      const res = await desktop.installUpdate()
      if (res.blocked) {
        onNotify(res.reason || 'Đang có tác vụ Jira gửi dở, vui lòng thử lại sau ít giây.', 'err')
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setActionBusy(false)
    }
  }

  function handleOpenChangelog() {
    if (!desktop) return
    onClose()
    desktop.setUpdateModalOpen(true)
  }

  return (
    <div className="modal-backdrop z-40" onClick={onClose}>
      <div
        className="panel-enter modal !max-w-[500px] overflow-hidden !rounded-[16px] !border-[#E4E4E7] !bg-white !p-0 shadow-xl dark:!border-[#27272A] dark:!bg-[#09090B]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#E4E4E7] px-5 pt-5 pb-4 dark:border-[#27272A]">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] border border-[#E4E4E7] bg-[#F5F5F5] dark:border-[#27272A] dark:bg-[#18181B]">
              <img src="/brand/logo-icon-dark.svg" alt="Dev Orchestrator" className="h-6 w-6 select-none dark:hidden" />
              <img src="/brand/logo-icon-light.svg" alt="Dev Orchestrator" className="hidden h-6 w-6 select-none dark:block" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 id="about-modal-title" className="text-[15px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]">
                  {about.app}
                </h2>
                <span className="inline-flex items-center rounded-full border border-[#E4E4E7] bg-[#F5F5F5] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#18181B] dark:border-[#27272A] dark:bg-[#18181B] dark:text-[#FAFAFA]">
                  v{about.version}
                </span>
                {shortCommit ? (
                  <span className="inline-flex items-center rounded-full border border-[#E4E4E7] bg-white px-2 py-0.5 font-mono text-[11px] tabular-nums text-[#71717A] dark:border-[#27272A] dark:bg-[#09090B] dark:text-zinc-400">
                    {shortCommit}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-[12.5px] text-[#71717A] dark:text-zinc-400">
                Crafted by <span className="font-medium text-[#27272A] dark:text-zinc-200">{about.author}</span>{' '}
                <span className="text-[#9CA3AF] dark:text-zinc-500">(@{about.handle})</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            title="Đóng"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#111111] dark:text-zinc-400 dark:hover:bg-[#18181B] dark:hover:text-[#FAFAFA]"
          >
            <X size={15} strokeWidth={1.5} />
          </button>
        </div>

        <div className="scroll-stable min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {versionFloor && versionFloor.status !== 'ok' ? (
            <div
              className={`flex items-start gap-2.5 rounded-[12px] border p-3 text-[12px] ${
                versionFloor.status === 'unsupported'
                  ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B] dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-300'
                  : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-300'
              }`}
            >
              <AlertTriangle size={15} strokeWidth={1.5} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {versionFloor.status === 'unsupported'
                    ? `Phiên bản v${versionFloor.currentVersion} đã dưới sàn hỗ trợ (tối thiểu v${versionFloor.minSupportedVersion})`
                    : `Cần cập nhật thủ công lên tối thiểu v${versionFloor.minAutoUpdateVersion}`}
                </p>
                {versionFloor.reason ? <p className="mt-0.5 opacity-90">{versionFloor.reason}</p> : null}
              </div>
              <a
                href={versionFloor.downloadUrl}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 rounded-full border border-current/25 bg-white/80 px-2.5 py-1 text-[11px] font-medium hover:bg-white dark:bg-[#09090B]"
              >
                Tải bản mới
              </a>
            </div>
          ) : null}

          <div className="rounded-[12px] border border-[#E4E4E7] bg-[#F5F5F5] p-3.5 dark:border-[#27272A] dark:bg-[#18181B]">
            <dl className="grid grid-cols-[118px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-[12px] tabular-nums">
              <dt className="text-[#71717A] dark:text-zinc-400">Phiên bản</dt>
              <dd className="truncate font-mono font-medium text-[#09090B] dark:text-[#FAFAFA]">
                v{about.version}
                {shortCommit ? <span className="ml-1.5 font-normal text-[#71717A] dark:text-zinc-400">({shortCommit})</span> : null}
              </dd>

              <dt className="text-[#71717A] dark:text-zinc-400">Ngày build</dt>
              <dd className="truncate text-[#27272A] dark:text-zinc-200">{formatBuiltAt(about.builtAt)}</dd>

              <dt className="text-[#71717A] dark:text-zinc-400">Chế độ chạy</dt>
              <dd className="truncate text-[#27272A] dark:text-zinc-200">
                {modeLabel}
                <span className="ml-1.5 font-mono text-[11px] text-[#71717A] dark:text-zinc-400">· Node {about.nodeVersion}</span>
              </dd>

              <dt className="self-center text-[#71717A] dark:text-zinc-400">Thư mục dữ liệu</dt>
              <dd className="flex min-w-0 items-center gap-1.5">
                <span
                  className="min-w-0 flex-1 truncate rounded-md border border-[#E4E4E7] bg-white px-2 py-1 font-mono text-[11px] text-[#3F3F46] dark:border-[#27272A] dark:bg-[#09090B] dark:text-zinc-300"
                  title={about.appHomeDir}
                >
                  {about.appHomeDir}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyPath()}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#27272A] transition-colors hover:bg-[#EAEAEA] dark:border-[#27272A] dark:bg-[#09090B] dark:text-zinc-200 dark:hover:bg-zinc-800"
                  title="Sao chép đường dẫn thư mục dữ liệu"
                >
                  {copiedPath ? (
                    <>
                      <Check size={12} strokeWidth={1.8} className="text-emerald-600 dark:text-emerald-400" />
                      <span>Đã copy</span>
                    </>
                  ) : (
                    <>
                      <Copy size={12} strokeWidth={1.5} />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </dd>
            </dl>
          </div>

          {desktop?.isDesktop && desktop.settings ? (
            <div className="space-y-3 rounded-[12px] border border-[#E4E4E7] bg-[#F5F5F5] p-3.5 dark:border-[#27272A] dark:bg-[#18181B]">
              {/* Trung tâm cập nhật trực tiếp ngay trong About */}
              <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
                <div className="min-w-0">
                  <p className="text-[12.5px] font-medium text-[#09090B] dark:text-[#FAFAFA]">Cập nhật ứng dụng</p>
                  <p className="text-[11px] tabular-nums text-[#71717A] dark:text-zinc-400">
                    Kiểm tra gần nhất: {formatRelativeUpdateTime(updateState?.lastCheckedAt ?? updateState?.checkedAt)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleOpenChangelog}
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#18181B] transition-colors hover:bg-[#EAEAEA] dark:border-[#27272A] dark:bg-[#09090B] dark:text-[#FAFAFA] dark:hover:bg-zinc-800"
                  >
                    <History size={12} strokeWidth={1.5} />
                    <span>Xem lịch sử phiên bản</span>
                  </button>
                  <button
                    type="button"
                    disabled={checkingUpdate || updateState?.status === 'checking' || updateState?.status === 'downloading'}
                    onClick={() => void handleCheckUpdates()}
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-[#09090B] px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-[#27272A] disabled:opacity-55 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
                  >
                    <RefreshCw
                      size={12}
                      strokeWidth={1.5}
                      className={
                        checkingUpdate || updateState?.status === 'checking'
                          ? 'animate-spin motion-reduce:animate-none'
                          : ''
                      }
                    />
                    <span>{checkingUpdate || updateState?.status === 'checking' ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật'}</span>
                  </button>
                </div>
              </div>

              {/* Thao tác tải & cài đặt trực tiếp tại chỗ */}
              {updateState &&
              (updateState.status === 'available' ||
                updateState.status === 'downloading' ||
                updateState.status === 'downloaded' ||
                updateState.status === 'deferred-busy' ||
                updateState.status === 'floor-blocked' ||
                updateState.status === 'error') ? (
                <div className="rounded-[10px] border border-[#E4E4E7] bg-white p-2.5 text-[12px] dark:border-[#27272A] dark:bg-[#09090B]">
                  {updateState.status === 'downloading' ? (
                    (() => {
                      const transfer = formatTransferProgress(updateState)
                      return (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-[11.5px] tabular-nums">
                            <span className="font-medium text-[#09090B] dark:text-[#FAFAFA]">
                              Đang tải v{targetVer ?? 'mới'}...
                            </span>
                            <span className="font-mono text-[#3B82F6] dark:text-[#60A5FA]">{transfer.summaryLine}</span>
                          </div>
                          <div className="h-[3px] overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-[#27272A]">
                            <div
                              className="h-full rounded-full bg-[#3B82F6] transition-[width] duration-200 motion-reduce:transition-none dark:bg-[#60A5FA]"
                              style={{ width: `${transfer.percent}%` }}
                            />
                          </div>
                        </div>
                      )
                    })()
                  ) : updateState.status === 'available' ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
                      <span className="min-w-0 truncate text-[#18181B] dark:text-[#FAFAFA]">
                        Có bản mới <strong className="font-mono">v{targetVer}</strong> sẵn sàng tải
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleOpenChangelog}
                          className="inline-flex h-7 items-center rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#18181B] hover:bg-[#F5F5F5] dark:border-[#27272A] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                        >
                          Changelog
                        </button>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleDirectDownload()}
                          className="inline-flex h-7 items-center gap-1 rounded-full bg-[#3B82F6] px-3 text-[11px] font-medium text-white transition-colors hover:bg-[#2563EB] disabled:opacity-60"
                        >
                          <ArrowDownToLine size={12} strokeWidth={1.5} />
                          <span>Tải &amp; Cập nhật</span>
                        </button>
                      </div>
                    </div>
                  ) : updateState.status === 'downloaded' || updateState.status === 'deferred-busy' ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
                        <span className="min-w-0 truncate font-medium text-[#18181B] dark:text-[#FAFAFA]">
                          {updateState.status === 'deferred-busy' || (updateState.activeSubmissionsCount ?? 0) > 0
                            ? `Đang hoàn tất ${updateState.activeSubmissionsCount ?? 0} tác vụ Jira — sẽ tự mở khóa`
                            : `Đã tải xong v${targetVer ?? 'mới'} (SHA-512)`}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              void desktop.installLaterOnQuit().then(() => {
                                onNotify('Đã hẹn tự động cập nhật khi thoát ứng dụng', 'ok')
                              })
                            }
                            className="inline-flex h-7 items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#18181B] hover:bg-[#F5F5F5] dark:border-[#27272A] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                          >
                            <Clock size={11.5} strokeWidth={1.5} />
                            <span>{updateState.deferredUntilQuit ? 'Đã hẹn khi thoát' : 'Khi thoát'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={
                              actionBusy ||
                              updateState.status === 'deferred-busy' ||
                              (updateState.activeSubmissionsCount ?? 0) > 0
                            }
                            onClick={() => void handleDirectInstall()}
                            className="inline-flex h-7 items-center gap-1 rounded-full bg-[#09090B] px-3 text-[11px] font-medium text-white transition-colors hover:bg-[#27272A] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#FAFAFA] dark:text-[#09090B]"
                          >
                            <RotateCcw size={11.5} strokeWidth={1.5} />
                            <span>Khởi động lại &amp; Cập nhật</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : updateState.status === 'floor-blocked' ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
                      <span className="min-w-0 truncate text-amber-700 dark:text-amber-300">
                        Cần tải bộ cài mới từ trang phát hành
                      </span>
                      <button
                        type="button"
                        onClick={() => void desktop.openExternal(updateState.downloadUrl || STATIC_INSTALLER_PAGE_URL)}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-[#09090B] px-3 text-[11px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                      >
                        <span>Mở trang tải</span>
                        <ExternalLink size={11.5} strokeWidth={1.5} />
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
                      <span className="min-w-0 truncate text-red-700 dark:text-red-300">
                        {updateState.error || 'Kiểm tra cập nhật thất bại'}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCheckUpdates()}
                          className="inline-flex h-7 items-center rounded-full bg-[#09090B] px-2.5 text-[11px] font-medium text-white dark:bg-[#FAFAFA] dark:text-[#09090B]"
                        >
                          Thử lại
                        </button>
                        <button
                          type="button"
                          onClick={() => void desktop.openExternal(STATIC_INSTALLER_PAGE_URL)}
                          className="inline-flex h-7 items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#18181B] dark:border-[#27272A] dark:bg-[#18181B] dark:text-[#FAFAFA]"
                        >
                          <span>Trang tải tĩnh</span>
                          <ExternalLink size={11} strokeWidth={1.5} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : null}

              {/* Kênh cập nhật SlidingTabs */}
              <div className="space-y-1.5 border-t border-[#E4E4E7] pt-2.5 dark:border-[#27272A]">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[12px] text-[#3F3F46] dark:text-zinc-300">Kênh cập nhật</span>
                  <SlidingTabs
                    variant="pill"
                    value={activeChannel}
                    ariaLabel="Chọn kênh cập nhật"
                    onChange={(nextChannel) => {
                      const val = nextChannel as DesktopUpdateChannel
                      void desktop.updateSettings({ updateChannel: val }).then(() => {
                        onNotify(`Đã chuyển sang kênh ${val === 'beta' ? 'Beta' : 'Stable'}`, 'ok')
                      })
                    }}
                    options={[
                      { id: 'stable', label: 'Stable' },
                      { id: 'beta', label: 'Beta' },
                    ]}
                  />
                </div>
                <p className="text-[11px] text-[#71717A] dark:text-zinc-400">
                  {activeChannel === 'beta'
                    ? 'Beta: nhận sớm tính năng mới & bản sửa lỗi thử nghiệm trước khi phát hành chính thức.'
                    : 'Stable: khuyến nghị hằng ngày với các bản phát hành đã kiểm chứng ổn định.'}
                </p>
              </div>

              <div className="space-y-2.5 border-t border-[#E4E4E7] pt-2.5 text-[12px] dark:border-[#27272A]">
                <label className="flex cursor-pointer items-center justify-between gap-3">
                  <span className="text-[#3F3F46] dark:text-zinc-300">Khởi động cùng Windows (chạy ngầm)</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={desktop.settings.autoLaunch}
                    onClick={() => {
                      const nextVal = !desktop.settings?.autoLaunch
                      void desktop.updateSettings({ autoLaunch: nextVal }).then(() => {
                        onNotify(nextVal ? 'Đã bật tự khởi động cùng Windows' : 'Đã tắt tự khởi động cùng Windows', 'ok')
                      })
                    }}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      desktop.settings.autoLaunch ? 'bg-[#111111] dark:bg-white' : 'bg-[#D4D4D8] dark:bg-zinc-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform dark:bg-zinc-950 ${
                        desktop.settings.autoLaunch ? 'translate-x-[18px]' : 'translate-x-[3px]'
                      }`}
                    />
                  </button>
                </label>

                <div className="flex items-center justify-between gap-3 pt-0.5">
                  <div className="min-w-0">
                    <p className="text-[#3F3F46] dark:text-zinc-300">Phím tắt Quick Note toàn cục</p>
                    <p className="text-[11px] text-[#71717A] dark:text-zinc-400">Mở nhanh Quick Note nổi ngay cả khi đang code trong IDE</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-label="Bật phím tắt Quick Capture toàn cục"
                      aria-checked={desktop.settings.quickCaptureEnabled !== false}
                      onClick={() => {
                        const nextVal = !(desktop.settings?.quickCaptureEnabled !== false)
                        void desktop.updateSettings({ quickCaptureEnabled: nextVal }).then(() => {
                          onNotify(nextVal ? 'Đã bật phím tắt Quick Capture toàn cục' : 'Đã tắt phím tắt Quick Capture toàn cục', 'ok')
                        })
                      }}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                        desktop.settings.quickCaptureEnabled !== false ? 'bg-[#111111] dark:bg-white' : 'bg-[#D4D4D8] dark:bg-zinc-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform dark:bg-zinc-950 ${
                          desktop.settings.quickCaptureEnabled !== false ? 'translate-x-[18px]' : 'translate-x-[3px]'
                        }`}
                      />
                    </button>
                    <div className="w-[165px]">
                      <SelectDropdown
                        value={desktop.settings.quickCaptureHotkey || 'CommandOrControl+Alt+N'}
                        disabled={desktop.settings.quickCaptureEnabled === false}
                        ariaLabel="Chọn phím tắt Quick Capture"
                        options={QUICK_CAPTURE_HOTKEY_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                        onChange={(nextHotkey) => {
                          void desktop.updateSettings({ quickCaptureHotkey: nextHotkey }).then(() => {
                            onNotify(`Đã đổi phím tắt Quick Capture sang ${nextHotkey.replace('CommandOrControl', 'Ctrl')}`, 'ok')
                          })
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          {diagOpen ? (
            <div className="rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] p-3 dark:border-[#27272A] dark:bg-[#18181B]">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[12px] font-medium text-[#111111] dark:text-[#FAFAFA]">
                  <ShieldCheck size={14} strokeWidth={1.5} className="text-emerald-600 dark:text-emerald-400" />
                  <span>Gói chẩn đoán sạch (đã ẩn PAT, cookie &amp; email)</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={diagLoading || !diagMarkdown}
                    onClick={() => void handleCopyDiagnostics()}
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] disabled:opacity-50 dark:border-[#27272A] dark:bg-[#09090B] dark:text-[#FAFAFA]"
                  >
                    {copiedDiag ? <Check size={12} strokeWidth={1.8} className="text-emerald-600" /> : <Copy size={12} strokeWidth={1.5} />}
                    <span>{copiedDiag ? 'Đã copy' : 'Copy Markdown'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={diagLoading || !diagMarkdown}
                    onClick={handleDownloadDiagnostics}
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] disabled:opacity-50 dark:border-[#27272A] dark:bg-[#09090B] dark:text-[#FAFAFA]"
                  >
                    <Download size={12} strokeWidth={1.5} />
                    <span>Tải .md</span>
                  </button>
                </div>
              </div>
              <pre className="max-h-44 overflow-auto rounded-[10px] border border-[#E4E4E7] bg-white p-2.5 font-mono text-[11px] leading-relaxed text-[#27272A] dark:border-[#27272A] dark:bg-[#09090B] dark:text-zinc-300">
                {diagLoading ? 'Đang tạo gói chẩn đoán...' : diagMarkdown || 'Không có dữ liệu'}
              </pre>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E4E4E7] px-5 py-3.5 dark:border-[#27272A]">
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={releasesUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-3.5 text-[12px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] dark:border-[#27272A] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-zinc-800"
            >
              <span>GitHub Releases</span>
              <ExternalLink size={12.5} strokeWidth={1.5} />
            </a>
            <button
              type="button"
              onClick={() => void handleToggleDiagnostics()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-3.5 text-[12px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] dark:border-[#27272A] dark:bg-[#18181B] dark:text-[#FAFAFA] dark:hover:bg-zinc-800"
            >
              <ShieldCheck size={13} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
              <span>{diagOpen ? 'Ẩn chẩn đoán' : 'Gói chẩn đoán lỗi'}</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopySupport()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#09090B] px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
            >
              {copiedSupport ? <Check size={13} strokeWidth={1.8} /> : <Copy size={13} strokeWidth={1.5} />}
              <span>{copiedSupport ? 'Đã copy thông tin' : 'Copy thông tin hỗ trợ'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
