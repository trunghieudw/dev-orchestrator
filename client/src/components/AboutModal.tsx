import { useEffect, useState } from 'react'
import { Check, Copy, ExternalLink, X } from 'lucide-react'
import type { AppAboutInfo } from '../types'

type Props = {
  open: boolean
  info: AppAboutInfo | null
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

export function AboutModal({ open, info, onClose, onNotify }: Props) {
  const [copiedPath, setCopiedPath] = useState(false)
  const [copiedSupport, setCopiedSupport] = useState(false)

  useEffect(() => {
    if (!open) return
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

        <div className="px-5 pb-4">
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
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F4F4F5] px-5 py-3.5">
          <a
            href={releasesUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-3.5 text-[12px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5]"
          >
            <span>GitHub Releases</span>
            <ExternalLink size={12.5} strokeWidth={1.6} />
          </a>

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
