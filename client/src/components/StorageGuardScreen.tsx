import { useState } from 'react'
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react'
import { errorText, getDiagnosticsBundle } from '../api/client'
import type { DesktopUpdateChannel, UseDesktopBridgeResult } from '../hooks/useDesktopBridge'
import type { AppAboutInfo, StorageGuardStatus } from '../types'
import {
  formatTransferProgress,
  getLatestVersionLabel,
  resolveStorageGuardUpdateAction,
  STATIC_INSTALLER_PAGE_URL,
} from '../utils/desktop-update'
import { SlidingTabs } from './SlidingTabs'

type Props = {
  guard: StorageGuardStatus
  about: AppAboutInfo | null
  desktop?: UseDesktopBridgeResult
  onNotify?: (message: string, tone: 'ok' | 'err') => void
}

export function StorageGuardScreen({ guard, about, desktop, onNotify }: Props) {
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  const updateState = desktop?.updateState ?? null
  const isDesktop = Boolean(desktop?.isDesktop)
  const activeChannel: DesktopUpdateChannel =
    updateState?.channel ?? desktop?.settings?.updateChannel ?? (about?.channel === 'beta' ? 'beta' : 'stable')
  const action = resolveStorageGuardUpdateAction(updateState)
  const targetVer = getLatestVersionLabel(updateState)

  const releasesUrl =
    updateState?.downloadUrl ||
    about?.versionFloor?.downloadUrl ||
    `${(about?.repositoryUrl || 'https://github.com/trunghieudw/dev-orchestrator').replace(/\/+$/, '')}/releases/latest`

  async function handleCopyDiagnostics() {
    setCopying(true)
    try {
      const { markdown } = await getDiagnosticsBundle()
      await navigator.clipboard.writeText(markdown)
      setCopied(true)
      onNotify?.('Đã sao chép gói chẩn đoán (đã lọc PAT & URL nội bộ)', 'ok')
      window.setTimeout(() => setCopied(false), 2000)
    } catch (error) {
      onNotify?.(errorText(error), 'err')
    } finally {
      setCopying(false)
    }
  }

  async function handleDirectUpdateAction() {
    if (!desktop || updating) return
    setLocalError(null)
    if (action === 'open-manual') {
      await desktop.openExternal(releasesUrl || STATIC_INSTALLER_PAGE_URL)
      return
    }
    setUpdating(true)
    try {
      if (action === 'install') {
        const res = await desktop.installUpdate()
        if (res.blocked) {
          const msg = res.reason || 'Chưa thể khởi động lại ngay, vui lòng thử lại sau ít giây.'
          setLocalError(msg)
          onNotify?.(msg, 'err')
        }
        return
      }
      if (action === 'download') {
        const next = await desktop.downloadUpdate()
        if (next?.status === 'error') {
          setLocalError(next.error || 'Tải bản cập nhật thất bại')
          onNotify?.(next.error || 'Tải bản cập nhật thất bại', 'err')
        }
        return
      }
      // check-and-download: kiểm tra và tự tải ngay nếu tìm thấy bản mới
      const checked = await desktop.checkForUpdates()
      if (!checked) return
      if (checked.status === 'available') {
        onNotify?.(`Đã tìm thấy v${getLatestVersionLabel(checked) ?? 'mới'} — đang tải gói cài đặt...`, 'ok')
        const dl = await desktop.downloadUpdate()
        if (dl?.status === 'error') {
          setLocalError(dl.error || 'Tải bản cập nhật thất bại')
          onNotify?.(dl.error || 'Tải bản cập nhật thất bại', 'err')
        }
      } else if (checked.status === 'not-available') {
        const hint =
          activeChannel === 'stable'
            ? 'Chưa có bản Stable mới hơn — nếu dữ liệu v2 đến từ bản thử nghiệm, hãy chuyển sang kênh Beta bên trên rồi bấm cập nhật lại.'
            : 'Chưa thấy bản phát hành mới hơn trên kênh Beta. Bạn có thể tải thủ công từ GitHub Releases.'
        setLocalError(hint)
        onNotify?.(hint, 'err')
      } else if (checked.status === 'error') {
        setLocalError(checked.error || 'Không kiểm tra được bản cập nhật')
        onNotify?.(checked.error || 'Không kiểm tra được bản cập nhật', 'err')
      }
    } catch (error) {
      const msg = errorText(error)
      setLocalError(msg)
      onNotify?.(msg, 'err')
    } finally {
      setUpdating(false)
    }
  }

  return (
    <div className="scroll-stable flex h-full w-full flex-col items-center overflow-y-auto bg-[#FFFFFF] px-6 py-10 text-[#111111] dark:bg-[#09090B] dark:text-[#FAFAFA]">
      <div className="panel-enter my-auto w-full max-w-[580px] rounded-[18px] border border-[#E4E4E7] bg-white p-6 shadow-sm dark:border-[#27272A] dark:bg-[#18181B]">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] text-[#EF4444] dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-400">
            <ShieldAlert size={22} strokeWidth={1.5} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[16px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]">
                Phát hiện dữ liệu từ phiên bản mới hơn
              </h1>
              <span className="inline-flex items-center rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#B91C1C] dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-300">
                Read-Only Guard
              </span>
            </div>
            <p className="mt-1.5 text-[13px] leading-5 text-[#52525B] dark:text-zinc-400">
              Bản Dev Orchestrator hiện tại ({about ? `v${about.version}` : 'hiện hành'}) chỉ hỗ trợ tối đa{' '}
              <span className="font-mono font-medium text-[#111111] dark:text-[#FAFAFA]">schemaVersion v{guard.supportedVersion}</span>. Để tránh
              ghi đè hoặc đánh dấu nhầm dữ liệu thành <span className="font-mono text-[#111111] dark:text-[#FAFAFA]">.corrupt.bak</span>, mọi
              thao tác ghi đã được khóa an toàn.
            </p>
          </div>
        </div>

        <div className="mt-5 rounded-[14px] border border-[#E4E4E7] bg-[#F5F5F5] p-3.5 dark:border-[#27272A] dark:bg-[#09090B]">
          <div className="flex items-center justify-between gap-2 pb-2 text-[12px] font-medium text-[#27272A] dark:text-zinc-200">
            <span>Tệp có schema mới hơn ({guard.conflicts.length})</span>
            {about?.appHomeDir ? (
              <span className="max-w-[260px] truncate font-mono text-[11px] text-[#71717A] dark:text-zinc-400" title={about.appHomeDir}>
                {about.appHomeDir}
              </span>
            ) : null}
          </div>
          <ul className="space-y-1.5">
            {guard.conflicts.map((conflict) => (
              <li
                key={conflict.relativePath}
                className="flex items-center justify-between gap-3 rounded-[10px] border border-[#E4E4E7] bg-white px-3 py-2 text-[12px] tabular-nums dark:border-[#27272A] dark:bg-[#18181B]"
              >
                <span className="truncate font-mono text-[#18181B] dark:text-[#FAFAFA]">{conflict.relativePath}</span>
                <span className="shrink-0 font-mono text-[11px] text-[#B91C1C] dark:text-red-400">
                  v{conflict.foundVersion} &gt; v{conflict.supportedVersion}
                </span>
              </li>
            ))}
          </ul>
        </div>

        {isDesktop && desktop ? (
          <div className="mt-4 space-y-2.5 rounded-[14px] border border-[#E4E4E7] bg-[#FAFAFA] p-3.5 dark:border-[#27272A] dark:bg-[#09090B]">
            <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
              <div className="min-w-0">
                <p className="text-[12.5px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                  Cập nhật &amp; cài đè trực tiếp ngay tại đây
                </p>
                <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                  Giữ nguyên toàn bộ dữ liệu tại <code>~/.dev-orchestrator/</code> và tự sao lưu trước khi cài.
                </p>
              </div>
              <SlidingTabs
                variant="pill"
                value={activeChannel}
                ariaLabel="Chọn kênh cập nhật để khôi phục"
                onChange={(next) => {
                  const channel = next as DesktopUpdateChannel
                  setLocalError(null)
                  void desktop.updateSettings({ updateChannel: channel }).then(() => {
                    onNotify?.(`Đã chọn kênh ${channel === 'beta' ? 'Beta' : 'Stable'}`, 'ok')
                  })
                }}
                options={[
                  { id: 'stable', label: 'Stable' },
                  { id: 'beta', label: 'Beta' },
                ]}
              />
            </div>

            {updateState?.status === 'downloading' ? (
              (() => {
                const transfer = formatTransferProgress(updateState)
                return (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium tabular-nums">
                      <span className="text-[#18181B] dark:text-[#FAFAFA]">
                        Đang tải gói cài đặt{targetVer ? ` v${targetVer}` : ''}...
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
            ) : null}

            {localError || (updateState?.status === 'error' && updateState.error) ? (
              <div className="flex items-start gap-2 rounded-[10px] border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-300">
                <AlertTriangle size={14} strokeWidth={1.5} className="mt-0.5 shrink-0" />
                <p className="min-w-0 flex-1 break-words">{localError || updateState?.error}</p>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2.5 border-t border-[#E4E4E7] pt-4 sm:flex-nowrap dark:border-[#27272A]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyDiagnostics()}
              disabled={copying}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-3.5 text-[12px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] disabled:opacity-60 dark:border-[#27272A] dark:bg-[#09090B] dark:text-[#FAFAFA] dark:hover:bg-zinc-800"
            >
              {copied ? <Check size={13.5} strokeWidth={1.8} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={13.5} strokeWidth={1.5} />}
              <span>{copying ? 'Đang gom log...' : copied ? 'Đã copy chẩn đoán' : 'Copy chẩn đoán'}</span>
            </button>

            {isDesktop ? (
              <button
                type="button"
                onClick={() => void desktop?.openExternal(releasesUrl)}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-3.5 text-[12px] font-medium text-[#52525B] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111] dark:border-[#27272A] dark:bg-[#09090B] dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <span>Tải thủ công</span>
                <ExternalLink size={12.5} strokeWidth={1.5} />
              </button>
            ) : null}
          </div>

          {isDesktop ? (
            <button
              type="button"
              disabled={updating || action === 'downloading' || updateState?.status === 'checking'}
              onClick={() => void handleDirectUpdateAction()}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#09090B] px-4 text-[12.5px] font-medium text-white transition-colors hover:bg-[#27272A] disabled:opacity-60 dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
            >
              {action === 'install' ? (
                <>
                  <RotateCcw size={13.5} strokeWidth={1.5} />
                  <span>Khởi động lại &amp; Cài đè ngay</span>
                </>
              ) : action === 'downloading' ? (
                <>
                  <ArrowDownToLine size={13.5} strokeWidth={1.5} />
                  <span className="tabular-nums">Đang tải ({formatTransferProgress(updateState!).percent}%)...</span>
                </>
              ) : action === 'download' ? (
                <>
                  <ArrowDownToLine size={13.5} strokeWidth={1.5} />
                  <span>Tải &amp; Cài đè {targetVer ? `v${targetVer}` : 'bản mới'}</span>
                </>
              ) : action === 'open-manual' ? (
                <>
                  <span>Tải bộ cài mới</span>
                  <ExternalLink size={13.5} strokeWidth={1.5} />
                </>
              ) : (
                <>
                  <RefreshCw
                    size={13.5}
                    strokeWidth={1.5}
                    className={updating || updateState?.status === 'checking' ? 'animate-spin motion-reduce:animate-none' : ''}
                  />
                  <span>
                    {updating || updateState?.status === 'checking' ? 'Đang kiểm tra...' : 'Cập nhật & Cài đè ngay'}
                  </span>
                </>
              )}
            </button>
          ) : (
            <a
              href={releasesUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#09090B] px-4 text-[12.5px] font-medium text-white transition-colors hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
            >
              <span>Tải phiên bản mới nhất trên GitHub</span>
              <ExternalLink size={13.5} strokeWidth={1.5} />
            </a>
          )}
        </div>
      </div>
    </div>
  )
}
