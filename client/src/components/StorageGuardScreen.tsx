import { useState } from 'react'
import { Check, Copy, ExternalLink, ShieldAlert } from 'lucide-react'
import { errorText, getDiagnosticsBundle } from '../api/client'
import type { AppAboutInfo, StorageGuardStatus } from '../types'

type Props = {
  guard: StorageGuardStatus
  about: AppAboutInfo | null
  onNotify?: (message: string, tone: 'ok' | 'err') => void
}

export function StorageGuardScreen({ guard, about, onNotify }: Props) {
  const [copying, setCopying] = useState(false)
  const [copied, setCopied] = useState(false)

  const releasesUrl =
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

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#FFFFFF] px-6 py-10 text-[#111111]">
      <div className="w-full max-w-[560px] rounded-[18px] border border-[#EBEBEB] bg-white p-6 shadow-sm">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] text-[#EF4444]">
            <ShieldAlert size={22} strokeWidth={1.6} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[16px] font-semibold tracking-tight text-[#111111]">
                Phát hiện dữ liệu từ phiên bản mới hơn
              </h1>
              <span className="inline-flex items-center rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#B91C1C]">
                Read-Only Guard
              </span>
            </div>
            <p className="mt-1.5 text-[13px] leading-5 text-[#52525B]">
              Bản Dev Orchestrator hiện tại ({about ? `v${about.version}` : 'hiện hành'}) chỉ hỗ trợ tối đa{' '}
              <span className="font-mono font-medium text-[#111111]">schemaVersion v{guard.supportedVersion}</span>. Để tránh
              ghi đè hoặc đánh dấu nhầm dữ liệu thành <span className="font-mono text-[#111111]">.corrupt.bak</span>, mọi
              thao tác ghi đã được khóa an toàn.
            </p>
          </div>
        </div>

        <div className="mt-5 rounded-[14px] border border-[#EBEBEB] bg-[#F5F5F5] p-3.5">
          <div className="flex items-center justify-between gap-2 pb-2 text-[12px] font-medium text-[#27272A]">
            <span>Tệp có schema mới hơn ({guard.conflicts.length})</span>
            {about?.appHomeDir ? (
              <span className="max-w-[260px] truncate font-mono text-[11px] text-[#71717A]" title={about.appHomeDir}>
                {about.appHomeDir}
              </span>
            ) : null}
          </div>
          <ul className="space-y-1.5">
            {guard.conflicts.map((conflict) => (
              <li
                key={conflict.relativePath}
                className="flex items-center justify-between gap-3 rounded-[10px] border border-[#E4E4E7] bg-white px-3 py-2 text-[12px] tabular-nums"
              >
                <span className="truncate font-mono text-[#18181B]">{conflict.relativePath}</span>
                <span className="shrink-0 font-mono text-[11px] text-[#B91C1C]">
                  v{conflict.foundVersion} &gt; v{conflict.supportedVersion}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2.5 border-t border-[#F4F4F5] pt-4">
          <button
            type="button"
            onClick={() => void handleCopyDiagnostics()}
            disabled={copying}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#E4E4E7] bg-white px-4 text-[12.5px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] disabled:opacity-60"
          >
            {copied ? <Check size={14} strokeWidth={1.8} className="text-[#16A34A]" /> : <Copy size={14} strokeWidth={1.6} />}
            <span>{copying ? 'Đang gom log...' : copied ? 'Đã copy gói chẩn đoán' : 'Copy gói chẩn đoán'}</span>
          </button>

          <a
            href={releasesUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#111111] px-4 text-[12.5px] font-medium text-white transition-colors hover:bg-[#27272A]"
          >
            <span>Tải phiên bản mới nhất trên GitHub</span>
            <ExternalLink size={13.5} strokeWidth={1.6} />
          </a>
        </div>
      </div>
    </div>
  )
}
