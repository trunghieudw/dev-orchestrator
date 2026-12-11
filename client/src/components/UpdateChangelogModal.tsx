import { useEffect, useState } from 'react'
import { AlertTriangle, ArrowDownToLine, CheckCircle2, ExternalLink, RefreshCw, RotateCcw, X } from 'lucide-react'
import type { DesktopUpdateInfo } from '../hooks/useDesktopBridge'

type Props = {
  open: boolean
  state: DesktopUpdateInfo | null
  onClose: () => void
  onCheck: () => Promise<DesktopUpdateInfo | null>
  onDownload: () => Promise<DesktopUpdateInfo | null>
  onInstall: () => Promise<{ blocked: boolean; reason: string | null }>
  onOpenExternal: (url: string) => Promise<void>
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

export function UpdateChangelogModal({
  open,
  state,
  onClose,
  onCheck,
  onDownload,
  onInstall,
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

  if (!open || !state) return null

  const releasesUrl = state.downloadUrl || 'https://github.com/trunghieudw/dev-orchestrator/releases/latest'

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
        setInstallBlockMsg(res.reason || 'Đang bận xử lý dữ liệu, vui lòng thử lại sau ít giây.')
      }
    } catch (error) {
      onNotify(error instanceof Error ? error.message : 'Không thể khởi động lại để cài đặt', 'err')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal !max-w-[500px] !rounded-[18px] !border-[#EBEBEB] !bg-white !p-0 shadow-lg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="update-modal-title" className="text-[15px] font-semibold tracking-tight text-[#111111]">
                Cập nhật Dev Orchestrator
              </h2>
              <span className="inline-flex items-center rounded-full border border-[#E4E4E7] bg-[#F5F5F5] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#18181B]">
                v{state.currentVersion}
                {state.availableVersion ? ` → v${state.availableVersion}` : ''}
              </span>
              <span className="inline-flex items-center rounded-full border border-[#EBEBEB] bg-white px-2 py-0.5 text-[11px] text-[#71717A]">
                {state.channel}
              </span>
            </div>
            <p className="mt-1 text-[12.5px] text-[#71717A]">
              {state.status === 'downloaded'
                ? 'Gói cài đặt mới đã tải xong và sẵn sàng áp dụng.'
                : state.status === 'downloading'
                  ? 'Đang tải gói cập nhật từ GitHub Releases...'
                  : state.status === 'checking'
                    ? 'Đang kiểm tra bản phát hành mới trên GitHub Releases...'
                    : state.status === 'floor-blocked'
                      ? 'Phiên bản hiện tại nằm dưới sàn cập nhật tự động.'
                      : state.status === 'available'
                        ? 'Đã có bản phát hành mới trên GitHub Releases.'
                        : state.status === 'error'
                          ? 'Không thể hoàn tất bước cập nhật. Xem chi tiết lỗi bên dưới.'
                          : 'Tự động kiểm tra và xác thực SHA-512 qua GitHub Releases.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#111111]"
          >
            <X size={15} strokeWidth={1.75} />
          </button>
        </div>

        <div className="space-y-3 px-5 pb-4">
          {state.status === 'downloading' ? (
            <div className="rounded-[14px] border border-[#EBEBEB] bg-[#F5F5F5] p-3.5">
              <div className="flex items-center justify-between text-[12px] font-medium tabular-nums text-[#111111]">
                <span>Đang tải bản cập nhật</span>
                <span>{state.downloadPercent}%</span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#E4E4E7]">
                <div
                  className="h-full rounded-full bg-[#1D8BF1] transition-all duration-200"
                  style={{ width: `${state.downloadPercent}%` }}
                />
              </div>
            </div>
          ) : null}

          {state.status === 'floor-blocked' ? (
            <div className="flex items-start gap-2.5 rounded-[14px] border border-[#FECACA] bg-[#FEF2F2] p-3 text-[12.5px] text-[#991B1B]">
              <AlertTriangle size={16} strokeWidth={1.6} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">Không thể dùng Delta Update từ phiên bản này</p>
                <p className="mt-0.5 opacity-90">
                  {state.floorReason || 'Vui lòng tải bộ cài đặt .exe mới nhất trực tiếp từ GitHub Releases.'}
                </p>
              </div>
            </div>
          ) : null}

          {installBlockMsg || state.blockedReason ? (
            <div className="flex items-start gap-2.5 rounded-[14px] border border-[#FDE68A] bg-[#FFFBEB] p-3 text-[12.5px] text-[#92400E]">
              <AlertTriangle size={16} strokeWidth={1.6} className="mt-0.5 shrink-0" />
              <p>{installBlockMsg || state.blockedReason}</p>
            </div>
          ) : null}

          {state.status === 'error' && state.error ? (
            <div className="flex items-start gap-2.5 rounded-[14px] border border-[#FECACA] bg-[#FEF2F2] p-3 text-[12px] text-[#991B1B]">
              <AlertTriangle size={15} strokeWidth={1.6} className="mt-0.5 shrink-0" />
              <p className="break-words">{state.error}</p>
            </div>
          ) : null}

          <div className="rounded-[14px] border border-[#EBEBEB] bg-[#F5F5F5] p-3.5">
            <div className="mb-2 flex items-center justify-between text-[12px] font-medium text-[#27272A]">
              <span>Release Notes</span>
              {state.status === 'not-available' ? (
                <span className="inline-flex items-center gap-1 text-[11px] text-[#16A34A]">
                  <CheckCircle2 size={13} strokeWidth={1.8} />
                  <span>Đã cập nhật mới nhất</span>
                </span>
              ) : null}
            </div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-[10px] border border-[#E4E4E7] bg-white p-3 font-mono text-[11.5px] leading-relaxed text-[#27272A]">
              {state.releaseNotes || 'Không có ghi chú phát hành kèm theo hoặc bạn đang ở phiên bản hiện hành.'}
            </pre>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F4F4F5] px-5 py-3.5">
          <button
            type="button"
            onClick={() => void onOpenExternal(releasesUrl)}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-3.5 text-[12px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5]"
          >
            <span>GitHub Releases</span>
            <ExternalLink size={12.5} strokeWidth={1.6} />
          </button>

          <div className="flex items-center gap-2">
            {state.status === 'available' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDownload()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#111111] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A] disabled:opacity-60"
              >
                <ArrowDownToLine size={13.5} strokeWidth={1.6} />
                <span>Tải bản cập nhật</span>
              </button>
            ) : state.status === 'downloading' ? (
              <button
                type="button"
                disabled
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#111111] px-4 text-[12px] font-medium tabular-nums text-white opacity-75"
              >
                <ArrowDownToLine size={13.5} strokeWidth={1.6} />
                <span>Đang tải ({state.downloadPercent}%)...</span>
              </button>
            ) : state.status === 'downloaded' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleInstall()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#111111] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A] disabled:opacity-60"
              >
                <RotateCcw size={13.5} strokeWidth={1.6} />
                <span>Khởi động lại &amp; Cài đặt</span>
              </button>
            ) : state.status === 'floor-blocked' ? (
              <button
                type="button"
                onClick={() => void onOpenExternal(releasesUrl)}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#111111] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A]"
              >
                <span>Tải bộ cài mới</span>
                <ExternalLink size={13} strokeWidth={1.6} />
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || state.status === 'checking'}
                onClick={() => void handleCheck()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#111111] px-4 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A] disabled:opacity-60"
              >
                <RefreshCw size={13} strokeWidth={1.6} className={state.status === 'checking' ? 'animate-spin' : ''} />
                <span>
                  {state.status === 'checking'
                    ? 'Đang kiểm tra...'
                    : state.status === 'error'
                      ? 'Thử kiểm tra lại'
                      : 'Kiểm tra cập nhật'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
