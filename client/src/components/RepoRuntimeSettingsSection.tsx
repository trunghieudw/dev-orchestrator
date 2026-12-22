import { Check, FolderGit2, Loader2, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { errorText, getSetupStatus, saveReposRuntime } from '../api/client'
import type { RepoRuntimeConfig, SetupRepoConfig } from '../types'
import { cleanRepoRuntimeDraft, repoRuntimeCompleteness } from '../utils/repo-form'
import { RepoRuntimeFields } from './RepoRuntimeFields'
import { StatusBadge } from './StatusBadge'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

export function RepoRuntimeSettingsSection({ reloadKey, onNotify }: Props) {
  const [repos, setRepos] = useState<SetupRepoConfig[]>([])
  const [drafts, setDrafts] = useState<Record<string, RepoRuntimeConfig | undefined>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const status = await getSetupStatus()
      setRepos(status.repos)
      const map: Record<string, RepoRuntimeConfig | undefined> = {}
      for (const repo of status.repos) {
        map[repo.id] = repo.runtime ? { ...repo.runtime } : undefined
      }
      setDrafts(map)
      setDirty(false)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setLoading(false)
    }
  }, [onNotify])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  async function handleSave() {
    if (saving || repos.length === 0) return
    for (const repo of repos) {
      const rt = drafts[repo.id]
      if (rt?.healthUrl?.trim() && !/^https?:\/\/\S+$/i.test(rt.healthUrl.trim())) {
        onNotify(`Health URL của "${repo.name}" chưa hợp lệ (cần http:// hoặc https://).`, 'err')
        return
      }
      if (
        typeof rt?.readyTimeoutSec === 'number' &&
        (!Number.isInteger(rt.readyTimeoutSec) || rt.readyTimeoutSec < 5 || rt.readyTimeoutSec > 180)
      ) {
        onNotify(`Timeout của "${repo.name}" phải từ 5 đến 180 giây.`, 'err')
        return
      }
    }
    setSaving(true)
    try {
      const next = await saveReposRuntime(
        repos.map((repo) => ({
          id: repo.id,
          runtime: cleanRepoRuntimeDraft(drafts[repo.id]) ?? null,
        })),
      )
      setRepos(next.repos)
      const nextDrafts: Record<string, RepoRuntimeConfig | undefined> = {}
      for (const repo of next.repos) {
        nextDrafts[repo.id] = repo.runtime ? { ...repo.runtime } : undefined
      }
      setDrafts(nextDrafts)
      setDirty(false)
      onNotify('Đã lưu cấu hình Runtime cho AI Prompt (áp dụng ngay, không cần restart).', 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setSaving(false)
    }
  }

  if (loading && repos.length === 0) {
    return <p className="text-[13px] text-[#71717A] dark:text-zinc-400">Đang tải danh sách repo...</p>
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-medium text-[#111111] dark:text-zinc-100">
            Hồ sơ Tự Start &amp; Tự Test theo từng Repo
          </h2>
          <p className="mt-0.5 text-[12px] text-[#71717A] dark:text-zinc-400">
            Cấu hình một lần duy nhất để <span className="font-mono">kickoff-prompt.md</span> tự hướng dẫn AI build, chạy test, bật BE→FE và kiểm tra healthcheck.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void load()} disabled={loading || saving} className="btn btn-soft">
            <RefreshCw size={13} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
            <span>Tải lại</span>
          </button>
          <button type="button" onClick={() => void handleSave()} disabled={saving || repos.length === 0} className="btn btn-primary">
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} strokeWidth={1.5} />}
            <span>{dirty ? 'Lưu thay đổi Runtime' : 'Lưu cấu hình Runtime'}</span>
          </button>
        </div>
      </div>

      {repos.length === 0 ? (
        <div className="rounded-[14px] border border-dashed border-[#D4D4D8] px-5 py-6 text-center dark:border-zinc-700">
          <p className="text-[13px] text-[#71717A] dark:text-zinc-400">Chưa có Git repo nào trong workspace.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {repos.map((repo) => {
            const current = drafts[repo.id]
            const status = repoRuntimeCompleteness(current)
            return (
              <section
                key={repo.id}
                className="rounded-[14px] border border-[#EBEBEB] bg-[#F5F5F5] p-4 dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EAEAEA] text-[#111111] dark:bg-zinc-800 dark:text-zinc-100">
                      <FolderGit2 size={16} strokeWidth={1.5} />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-[13.5px] font-medium text-[#111111] dark:text-zinc-100">
                        {repo.name} <span className="font-mono text-[11.5px] font-normal text-[#71717A]">({repo.id})</span>
                      </p>
                      <p className="truncate font-mono text-[11.5px] text-[#71717A] dark:text-zinc-400" title={repo.path}>
                        {repo.path}
                      </p>
                    </div>
                  </div>
                  {status === 'complete' ? (
                    <StatusBadge tone="success">Đủ Build/Test/Start</StatusBadge>
                  ) : status === 'partial' ? (
                    <StatusBadge tone="warning">Cấu hình một phần</StatusBadge>
                  ) : (
                    <StatusBadge tone="neutral">Chưa cấu hình — AI tự dò</StatusBadge>
                  )}
                </div>

                <RepoRuntimeFields
                  idPrefix={`settings-rt-${repo.id}`}
                  repoPath={repo.path}
                  value={current}
                  collapsible
                  defaultOpen={repos.length === 1}
                  onNotify={onNotify}
                  onChange={(next) => {
                    setDrafts((prev) => ({ ...prev, [repo.id]: next }))
                    setDirty(true)
                  }}
                />
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
