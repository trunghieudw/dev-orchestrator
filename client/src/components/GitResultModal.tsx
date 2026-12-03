import { useEffect } from 'react'
import { Copy, Logs, X } from 'lucide-react'
import { gitBranchStatusTone } from '../semantic'
import type { BranchResult } from '../types'
import { StatusBadge } from './StatusBadge'

type Props = {
  open: boolean
  specPath: string | null
  kickoffPath: string | null
  kickoff: string
  results: BranchResult[]
  onClose: () => void
  onCopy: (text: string, successMessage?: string) => void
}

const STATUS_LABEL: Record<BranchResult['status'], string> = {
  created: 'Đã tạo nhánh',
  switched_existing: 'Đã chuyển sang nhánh có sẵn',
  blocked_dirty: 'Working tree bẩn — đã chặn',
  invalid_branch: 'Tên nhánh không hợp lệ',
  error: 'Lỗi',
}

function tone(status: BranchResult['status']): string {
  if (status === 'created' || status === 'switched_existing') return 'tone-ok'
  if (status === 'blocked_dirty' || status === 'invalid_branch') return 'tone-warn'
  return 'tone-bad'
}

export function GitResultModal({ open, specPath, kickoffPath, kickoff, results, onClose, onCopy }: Props) {
  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Kết quả Git"
        className="modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-2">
          <h2 className="section-title flex items-center gap-2">
            <Logs size={18} strokeWidth={1.5} className="text-[#52525B]" />
            Kết quả Git
          </h2>
          <button type="button" onClick={onClose} className="icon-btn icon-btn-sm" title="Đóng" aria-label="Đóng">
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-auto px-4 py-3">
          {specPath ? (
            <div className="meta break-all">
              <div title={specPath}>spec: {specPath}</div>
              <div title={kickoffPath ?? undefined}>kickoff: {kickoffPath}</div>
            </div>
          ) : null}
          {results.length === 0 ? <div className="meta">Không có repo nào được chọn.</div> : null}
          {results.map((result) => (
            <article key={`${result.repoId}-${result.branchName}`} className={`inset p-3 text-[13px] ${tone(result.status)}`}>
              <div className="flex flex-wrap items-center gap-2 font-medium">
                <span>{result.repoName}</span>
                <StatusBadge tone={gitBranchStatusTone(result.status)} surface="white">
                  {STATUS_LABEL[result.status]}
                </StatusBadge>
              </div>
              <div className="mt-1 font-mono text-xs" title={result.branchName}>
                {result.branchName}
              </div>
              <p className="meta mt-1">{result.message}</p>
              {result.dirtyFiles.length > 0 ? <pre className="pre mt-2 max-h-28">{result.dirtyFiles.join('\n')}</pre> : null}
              {result.log.length > 0 ? (
                <details className="mt-2">
                  <summary className="cursor-pointer meta">Log lệnh</summary>
                  <pre className="pre mt-1 max-h-40">{result.log.map((line) => `$ ${line.cmd}\n${line.stdout}${line.stderr}`).join('\n')}</pre>
                </details>
              ) : null}
            </article>
          ))}
        </div>
        <div className="action-bar flex justify-end px-4 py-2">
          <button type="button" onClick={() => onCopy(kickoff, 'Đã copy kickoff prompt')} className="btn btn-primary">
            <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
            Copy Kickoff Prompt
          </button>
        </div>
      </div>
    </div>
  )
}
