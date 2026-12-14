import { useEffect, useState } from 'react'
import { AlertTriangle, ArrowDownToLine, Check, Copy, Download, ExternalLink, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { errorText, getDiagnosticsBundle } from '../api/client'
import { QUICK_CAPTURE_HOTKEY_OPTIONS, type DesktopUpdateChannel, type UseDesktopBridgeResult } from '../hooks/useDesktopBridge'
import type { AppAboutInfo } from '../types'
import { SelectDropdown } from './SelectDropdown'
import {
  resolveAboutUpdateButtonAction,
  resolveAboutUpdateButtonLabel,
  resolveAboutUpdateCheckOutcome,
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
      `Channel: ${about.channel}`,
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

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal !max-w-[460px] !rounded-[18px] !border-[#EBEBEB] !bg-white !p-0 shadow-lg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] border border-[#EBEBEB] bg-[#F5F5F5]">
              <img src="/brand/logo-icon-dark.svg" alt="Dev Orchestrator" className="h-6 w-6 select-none" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 id="about-modal-title" className="text-[15px] font-semibold tracking-tight text-[#111111]">
                  {about.app}
                </h2>
                <span className="inline-flex items-center rounded-full border border-[#E4E4E7] bg-[#F5F5F5] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#18181B]">
                  v{about.version}
                </span>
                {shortCommit ? (
                  <span className="inline-flex items-center rounded-full border border-[#EBEBEB] bg-white px-2 py-0.5 font-mono text-[11px] tabular-nums text-[#71717A]">
                    {shortCommit}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-[12.5px] text-[#71717A]">
                Crafted by <span className="font-medium text-[#27272A]">{about.author}</span>{' '}
                <span className="text-[#9CA3AF]">(@{about.handle})</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            title="Đóng"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#111111]"
          >
            <X size={15} strokeWidth={1.75} />
          </button>
        </div>

        <div className="space-y-3 px-5 pb-4">
          {versionFloor && versionFloor.status !== 'ok' ? (
            <div
              className={`flex items-start gap-2.5 rounded-[14px] border p-3 text-[12px] ${
                versionFloor.status === 'unsupported'
                  ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                  : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
              }`}
            >
              <AlertTriangle size={15} strokeWidth={1.6} className="mt-0.5 shrink-0" />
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
                className="shrink-0 rounded-full border border-current/25 bg-white/80 px-2.5 py-1 text-[11px] font-medium hover:bg-white"
              >
                Tải bản mới
              </a>
            </div>
          ) : null}

          <div className="rounded-[14px] border border-[#EBEBEB] bg-[#F5F5F5] p-3.5">
            <dl className="grid grid-cols-[118px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-[12px] tabular-nums">
              <dt className="text-[#71717A]">Phiên bản</dt>
              <dd className="truncate font-mono font-medium text-[#111111]">
                v{about.version}
                {shortCommit ? <span className="ml-1.5 font-normal text-[#71717A]">({shortCommit})</span> : null}
              </dd>

              <dt className="text-[#71717A]">Ngày build</dt>
              <dd className="truncate text-[#27272A]">{formatBuiltAt(about.builtAt)}</dd>

              <dt className="text-[#71717A]">Kênh phát hành</dt>
              <dd>
                <span className="inline-flex items-center rounded-full border border-[#E4E4E7] bg-white px-2 py-0.5 text-[11px] font-medium text-[#27272A]">
                  {about.channel}
                </span>
              </dd>

              <dt className="text-[#71717A]">Chế độ chạy</dt>
              <dd className="truncate text-[#27272A]">
                {modeLabel}
                <span className="ml-1.5 font-mono text-[11px] text-[#71717A]">· Node {about.nodeVersion}</span>
              </dd>

              <dt className="self-center text-[#71717A]">Thư mục dữ liệu</dt>
              <dd className="flex min-w-0 items-center gap-1.5">
                <span
                  className="min-w-0 flex-1 truncate rounded-md border border-[#E4E4E7] bg-white px-2 py-1 font-mono text-[11px] text-[#3F3F46]"
                  title={about.appHomeDir}
                >
                  {about.appHomeDir}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyPath()}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#27272A] transition-colors hover:bg-[#EAEAEA]"
                  title="Sao chép đường dẫn thư mục dữ liệu"
                >
                  {copiedPath ? (
                    <>
                      <Check size={12} strokeWidth={2} className="text-[#16A34A]" />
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
            <div className="rounded-[14px] border border-[#EBEBEB] bg-[#F5F5F5] p-3.5">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[#111111]">Cài đặt Desktop</span>
                <button
                  type="button"
                  disabled={checkingUpdate || desktop.updateState?.status === 'checking'}
                  onClick={() => {
                    if (resolveAboutUpdateButtonAction(desktop.updateState, desktop.hasBadge) === 'open-modal') {
                      onClose()
                      desktop.setUpdateModalOpen(true)
                      return
                    }
                    setCheckingUpdate(true)
                    void desktop
                      .checkForUpdates()
                      .then((next) => {
                        const outcome = resolveAboutUpdateCheckOutcome(next)
                        if (outcome === 'open-modal') {
                          onClose()
                          desktop.setUpdateModalOpen(true)
                        } else if (outcome === 'notify-latest') {
                          onNotify('Bạn đang dùng phiên bản mới nhất', 'ok')
                        } else if (outcome === 'notify-error-and-open') {
                          onNotify(next?.error || 'Không kiểm tra được cập nhật', 'err')
                          onClose()
                          desktop.setUpdateModalOpen(true)
                        }
                      })
                      .catch((error) => onNotify(errorText(error), 'err'))
                      .finally(() => setCheckingUpdate(false))
                  }}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#111111] transition-colors hover:bg-[#EAEAEA] disabled:opacity-60"
                >
                  {desktop.hasBadge ? (
                    <ArrowDownToLine size={12} strokeWidth={1.7} className="text-[#1D8BF1]" />
                  ) : (
                    <RefreshCw
                      size={12}
                      strokeWidth={1.6}
                      className={checkingUpdate || desktop.updateState?.status === 'checking' ? 'animate-spin' : ''}
                    />
                  )}
                  <span>{resolveAboutUpdateButtonLabel(desktop.updateState, desktop.hasBadge, checkingUpdate)}</span>
                </button>
              </div>

              <div className="space-y-2.5 text-[12px]">
                <label className="flex cursor-pointer items-center justify-between gap-3">
                  <span className="text-[#3F3F46]">Khởi động cùng Windows (chạy ngầm)</span>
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
                      desktop.settings.autoLaunch ? 'bg-[#111111]' : 'bg-[#D4D4D8]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                        desktop.settings.autoLaunch ? 'translate-x-[18px]' : 'translate-x-[3px]'
                      }`}
                    />
                  </button>
                </label>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#3F3F46]">Kênh cập nhật</span>
                  <div className="inline-flex rounded-full border border-[#E4E4E7] bg-white p-0.5">
                    {(
                      [
                        { id: 'stable', label: 'Ổn định (Stable)' },
                        { id: 'beta', label: 'Thử nghiệm (Beta)' },
                      ] as const satisfies Array<{ id: DesktopUpdateChannel; label: string }>
                    ).map((option) => {
                      const active = desktop.settings?.updateChannel === option.id
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => {
                            void desktop.updateSettings({ updateChannel: option.id }).then(() => {
                              onNotify(`Đã chuyển sang kênh cập nhật ${option.id}`, 'ok')
                            })
                          }}
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                            active ? 'bg-[#111111] text-white' : 'text-[#52525B] hover:text-[#111111]'
                          }`}
                        >
                          {option.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="min-w-0">
                    <p className="text-[#3F3F46]">Phím tắt Quick Note toàn cục</p>
                    <p className="text-[11px] text-[#71717A]">Mở nhanh Quick Note nổi ngay cả khi đang code trong IDE</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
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
                        desktop.settings.quickCaptureEnabled !== false ? 'bg-[#111111]' : 'bg-[#D4D4D8]'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                          desktop.settings.quickCaptureEnabled !== false ? 'translate-x-[18px]' : 'translate-x-[3px]'
                        }`}
                      />
                    </button>
                    <div className="w-[170px]">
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
            <div className="rounded-[14px] border border-[#EBEBEB] bg-[#FAFAFA] p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[12px] font-medium text-[#111111]">
                  <ShieldCheck size={14} strokeWidth={1.6} className="text-[#16A34A]" />
                  <span>Gói chẩn đoán sạch (đã ẩn PAT, cookie &amp; email)</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={diagLoading || !diagMarkdown}
                    onClick={() => void handleCopyDiagnostics()}
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] disabled:opacity-50"
                  >
                    {copiedDiag ? <Check size={12} strokeWidth={2} className="text-[#16A34A]" /> : <Copy size={12} strokeWidth={1.5} />}
                    <span>{copiedDiag ? 'Đã copy' : 'Copy Markdown'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={diagLoading || !diagMarkdown}
                    onClick={handleDownloadDiagnostics}
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[11px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] disabled:opacity-50"
                  >
                    <Download size={12} strokeWidth={1.5} />
                    <span>Tải .md</span>
                  </button>
                </div>
              </div>
              <pre className="max-h-44 overflow-auto rounded-[10px] border border-[#E4E4E7] bg-white p-2.5 font-mono text-[11px] leading-relaxed text-[#27272A]">
                {diagLoading ? 'Đang tạo gói chẩn đoán...' : diagMarkdown || 'Không có dữ liệu'}
              </pre>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F4F4F5] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={releasesUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-3.5 text-[12px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5]"
            >
              <span>GitHub Releases</span>
              <ExternalLink size={12.5} strokeWidth={1.6} />
            </a>
            <button
              type="button"
              onClick={() => void handleToggleDiagnostics()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-3.5 text-[12px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5]"
            >
              <ShieldCheck size={13} strokeWidth={1.6} className="text-[#52525B]" />
              <span>{diagOpen ? 'Ẩn chẩn đoán' : 'Gói chẩn đoán lỗi'}</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopySupport()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#111111] px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-[#27272A]"
            >
              {copiedSupport ? <Check size={13} strokeWidth={2} /> : <Copy size={13} strokeWidth={1.6} />}
              <span>{copiedSupport ? 'Đã copy thông tin' : 'Copy thông tin hỗ trợ'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
