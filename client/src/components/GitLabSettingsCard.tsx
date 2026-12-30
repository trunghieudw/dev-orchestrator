import { useEffect, useState } from 'react'
import { CheckCircle2, GitMerge, KeyRound, Loader2, PlugZap, Save } from 'lucide-react'
import { errorText, getSetupStatus, saveGitLabSetup, testGitLabSetup } from '../api/client'
import type { SetupStatus } from '../types'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onSaved?: () => void
}

export function GitLabSettingsCard({ reloadKey, onNotify, onSaved }: Props) {
  const [status, setStatus] = useState<SetupStatus | null>(null)
  const [gitlabBaseUrl, setGitlabBaseUrl] = useState('')
  const [gitlabPat, setGitlabPat] = useState('')
  const [loading, setLoading] = useState(true)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testUserLabel, setTestUserLabel] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    void getSetupStatus()
      .then((res) => {
        if (!active) return
        setStatus(res)
        setGitlabBaseUrl(res.gitlabBaseUrl ?? '')
      })
      .catch((err) => {
        if (active) onNotify(errorText(err), 'err')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [reloadKey, onNotify])

  async function handleTest() {
    if (testing) return
    setTesting(true)
    setTestUserLabel(null)
    try {
      const res = await testGitLabSetup({
        baseUrl: gitlabBaseUrl.trim(),
        pat: gitlabPat.trim() || undefined,
        allowSelfSignedSsl: status?.allowSelfSignedSsl ?? true,
      })
      if (res.ok) {
        const label = `@${res.user.username} (${res.user.name})`
        setTestUserLabel(label)
        onNotify(`Kết nối GitLab thành công: ${label}`, 'ok')
      } else {
        onNotify(res.error, 'err')
      }
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setTesting(false)
    }
  }

  async function handleSave() {
    if (saving) return
    setSaving(true)
    try {
      const nextStatus = await saveGitLabSetup({
        gitlabBaseUrl: gitlabBaseUrl.trim(),
        gitlabPat: gitlabPat.trim() || undefined,
      })
      setStatus(nextStatus)
      setGitlabBaseUrl(nextStatus.gitlabBaseUrl ?? gitlabBaseUrl.trim())
      setGitlabPat('')
      onNotify('Đã lưu cấu hình GitLab PAT vào .env cục bộ', 'ok')
      onSaved?.()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="panel space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EAEAEA] text-[#111111] dark:bg-zinc-800 dark:text-zinc-100">
            <GitMerge size={16} strokeWidth={1.6} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                GitLab Connector (Tùy chọn)
              </h3>
              {status?.hasGitlabPat ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
                  <CheckCircle2 size={11} />
                  Đã lưu PAT ({status.maskedGitlabPat || '••••'})
                </span>
              ) : (
                <span className="rounded-full border border-[#E4E4E7] bg-[#F4F4F5] px-2 py-0.5 text-[11px] text-[#52525B] dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
                  Chưa cấu hình — Phase 1 &amp; 2 vẫn chạy đầy đủ
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[12px] text-[#71717A] dark:text-zinc-400">
              PAT chỉ lưu trong <code className="text-[11px]">.env</code> cục bộ (masked khi hiển thị), hỗ trợ tạo MR chuẩn 5.6, đọc CI Pipeline &amp; gắn tag <code className="text-[11px]">qc-v*</code>.
            </p>
          </div>
        </div>
      </div>

      {loading && !status ? (
        <p className="text-[12px] text-[#71717A] dark:text-zinc-400">Đang kiểm tra trạng thái GitLab...</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-[12px]">
            <span className="font-medium text-[#3F3F46] dark:text-zinc-300">GitLab Base URL</span>
            <input
              value={gitlabBaseUrl}
              onChange={(e) => {
                setGitlabBaseUrl(e.target.value)
                setTestUserLabel(null)
              }}
              placeholder="https://gitlab.example.com"
              className="field font-mono"
            />
          </label>
          <label className="space-y-1 text-[12px]">
            <span className="inline-flex items-center gap-1 font-medium text-[#3F3F46] dark:text-zinc-300">
              <KeyRound size={12} />
              <span>GitLab Personal Access Token (PAT)</span>
            </span>
            <input
              type="password"
              value={gitlabPat}
              onChange={(e) => setGitlabPat(e.target.value)}
              placeholder={status?.hasGitlabPat ? `Để trống để giữ PAT hiện tại (${status.maskedGitlabPat || '••••'})` : 'Nhập GitLab PAT (scope: api)'}
              className="field font-mono"
            />
          </label>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="text-[11.5px] text-[#52525B] dark:text-zinc-400">
          {testUserLabel ? (
            <span className="font-medium text-emerald-700 dark:text-emerald-300">
              Đã xác thực: {testUserLabel}
            </span>
          ) : (
            <span>Thay đổi URL sang host khác bắt buộc nhập PAT mới (Host-Origin Guard).</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={testing || saving || !gitlabBaseUrl.trim()}
            onClick={() => void handleTest()}
            className="btn btn-xs btn-soft inline-flex items-center gap-1.5"
          >
            {testing ? <Loader2 size={12} className="animate-spin" /> : <PlugZap size={12} strokeWidth={1.6} />}
            <span>{testing ? 'Đang test...' : 'Test kết nối'}</span>
          </button>
          <button
            type="button"
            disabled={testing || saving || !gitlabBaseUrl.trim()}
            onClick={() => void handleSave()}
            className="btn btn-xs btn-primary inline-flex items-center gap-1.5"
          >
            <Save size={12} strokeWidth={1.6} />
            <span>{saving ? 'Đang lưu...' : 'Lưu GitLab PAT'}</span>
          </button>
        </div>
      </div>
    </section>
  )
}
