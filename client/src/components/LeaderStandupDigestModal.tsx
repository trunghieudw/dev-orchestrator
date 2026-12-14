import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ClipboardCopy, FileText, Loader2, RefreshCw, RotateCcw, X } from 'lucide-react'
import { errorText, getLeaderStandupDigest } from '../api/client'
import type { LeaderStandupDigestMode, LeaderStandupDigestResponse } from '../types'
import { todayIso } from './DailyLogworkPage'
import { DatePicker } from './DatePicker'
import { SlidingTabs } from './SlidingTabs'

type Props = {
  open: boolean
  projectKey?: string
  mode: LeaderStandupDigestMode
  onModeChange: (mode: LeaderStandupDigestMode) => void
  onClose: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

export function LeaderStandupDigestModal({
  open,
  projectKey,
  mode,
  onModeChange,
  onClose,
  onNotify,
}: Props) {
  const [date, setDate] = useState<string>(() => todayIso())
  const [digest, setDigest] = useState<LeaderStandupDigestResponse | null>(null)
  const [draft, setDraft] = useState('')
  const [edited, setEdited] = useState(false)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onNotifyRef = useRef(onNotify)
  onNotifyRef.current = onNotify

  const loadDigest = useCallback(
    async (opts: { targetDate: string; targetMode: LeaderStandupDigestMode; forceRefresh?: boolean }) => {
      if (opts.forceRefresh) setRefreshing(true)
      else setLoading(true)
      setError(null)
      try {
        const res = await getLeaderStandupDigest({
          projectKey: projectKey || undefined,
          date: opts.targetDate,
          mode: opts.targetMode,
          refresh: opts.forceRefresh,
        })
        setDigest(res)
        setDraft(res.markdown)
        setEdited(false)
      } catch (err) {
        const msg = errorText(err)
        setError(msg)
        onNotifyRef.current(msg, 'err')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [projectKey],
  )

  useEffect(() => {
    if (!open) return
    void loadDigest({ targetDate: date, targetMode: mode, forceRefresh: false })
  }, [open, date, mode, loadDigest])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  async function handleCopy() {
    const text = draft.trim()
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      onNotify(
        mode === 'eod' ? 'Đã copy báo cáo EOD cuối ngày' : 'Đã copy Standup sáng',
        'ok',
      )
      window.setTimeout(() => setCopied(false), 1800)
    } catch (err) {
      onNotify(errorText(err), 'err')
    }
  }

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Xem trước Standup & EOD Digest"
        className="panel-enter flex max-h-[88vh] w-full max-w-[760px] flex-col overflow-hidden rounded-[16px] border border-[#E4E4E7] bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950"
      >
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EBEBEB] px-5 py-3.5 sm:flex-nowrap dark:border-zinc-800">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#F5F5F5] text-[#111111] dark:bg-zinc-900 dark:text-zinc-100">
              <FileText size={16} strokeWidth={1.5} />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-[15px] font-semibold leading-tight text-[#111111] dark:text-zinc-100">
                Báo cáo Standup / EOD · {digest?.projectKey || projectKey || 'Team Hub'}
              </h2>
              <p className="mt-0.5 truncate text-[12px] text-[#71717A] dark:text-zinc-400">
                Tổng hợp từ dữ liệu Sprint &amp; Logwork 9h cục bộ — chỉnh nhanh rồi copy dán Slack/Teams/Email.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#71717A] hover:bg-[#F5F5F5] hover:text-[#111111] dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
          >
            <X size={16} strokeWidth={1.5} />
          </button>
        </header>

        {/* Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EBEBEB] bg-[#FAFAFA] px-5 py-2.5 sm:flex-nowrap dark:border-zinc-800 dark:bg-zinc-900/60">
          <div className="flex flex-wrap items-center gap-2.5">
            <SlidingTabs
              variant="pill"
              value={mode}
              onChange={onModeChange}
              ariaLabel="Chọn mẫu báo cáo Standup hoặc EOD"
              className="shrink-0"
              options={[
                { id: 'standup', label: 'Standup sáng' },
                { id: 'eod', label: 'EOD cuối ngày' },
              ]}
            />
            <div className="w-[152px]">
              <DatePicker
                value={date}
                onChange={(next) => next && setDate(next)}
                variant="field"
                ariaLabel="Chọn ngày báo cáo"
              />
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {edited ? (
              <button
                type="button"
                onClick={() => {
                  if (digest) {
                    setDraft(digest.markdown)
                    setEdited(false)
                  }
                }}
                className="btn btn-white !h-8 !px-2.5 !text-[12px]"
                title="Khôi phục nội dung tự động tổng hợp"
              >
                <RotateCcw size={13} strokeWidth={1.5} />
                Khôi phục
              </button>
            ) : null}
            <button
              type="button"
              disabled={loading || refreshing}
              onClick={() => void loadDigest({ targetDate: date, targetMode: mode, forceRefresh: true })}
              className="btn btn-white !h-8 !px-2.5 !text-[12px]"
            >
              <RefreshCw size={13} strokeWidth={1.5} className={refreshing ? 'animate-spin' : ''} />
              {refreshing ? 'Đang tạo...' : 'Làm mới'}
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="scroll-stable min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {digest ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {[
                { label: 'Đã xong', value: String(digest.stats.doneCount) },
                { label: 'Bàn giao QA', value: String(digest.stats.handedOffCount) },
                { label: 'Đang làm', value: String(digest.stats.inProgressCount) },
                { label: 'Cảnh báo', value: String(digest.stats.blockerCount) },
                {
                  label: 'Đã log 9h',
                  value: `${digest.stats.loggedMembersCount}/${digest.stats.totalMembersCount}`,
                },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-[10px] bg-[#F5F5F5] px-3 py-2 dark:bg-zinc-900"
                >
                  <p className="text-[11px] text-[#71717A] dark:text-zinc-400">{stat.label}</p>
                  <p className="mt-0.5 text-[15px] font-semibold tabular-nums text-[#111111] dark:text-zinc-100">
                    {stat.value}
                  </p>
                </div>
              ))}
            </div>
          ) : null}

          {error ? (
            <div className="rounded-[10px] border border-[var(--badge-danger-border)] bg-[var(--badge-danger-bg)] px-3 py-2.5 text-[12.5px] text-[var(--badge-danger-text)]">
              {error}
            </div>
          ) : null}

          {loading && !digest ? (
            <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-[#71717A]">
              <Loader2 size={16} className="animate-spin" />
              <span>Đang tổng hợp báo cáo từ Jira &amp; Logwork 9h...</span>
            </div>
          ) : (
            <div key={mode} className="panel-enter space-y-1.5">
              <textarea
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value)
                  setEdited(true)
                }}
                rows={15}
                spellCheck={false}
                aria-label="Nội dung Markdown báo cáo Standup / EOD"
                className="scroll-stable w-full rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] p-3.5 font-mono text-[12px] leading-[1.55] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              />
              {digest?.warnings.length ? (
                <p className="text-[11.5px] text-[#B45309] dark:text-amber-300">
                  Lưu ý: {digest.warnings.join(' · ')}
                </p>
              ) : null}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EBEBEB] px-5 py-3 dark:border-zinc-800">
          <span className="text-[11.5px] tabular-nums text-[#71717A] dark:text-zinc-400">
            {digest ? `Hôm trước làm việc: ${digest.previousWorkDate}` : 'Markdown sạch · không chứa PAT/URL nội bộ'}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn btn-white">
              Đóng
            </button>
            <button
              type="button"
              disabled={!draft.trim() || loading}
              onClick={() => void handleCopy()}
              className="btn btn-black"
            >
              {copied ? <Check size={14} strokeWidth={1.75} /> : <ClipboardCopy size={14} strokeWidth={1.5} />}
              <span>{copied ? 'Đã copy!' : 'Copy Markdown'}</span>
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
