import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  FolderGit2,
  GitBranch,
  Loader2,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { errorText, saveSetup, testConfluenceSetup, testJiraSetup, validateSetupRepo } from '../api/client'
import {
  areAllRepoDraftsCollapsed,
  cleanRepoRuntimeDraft,
  findDuplicateRepoIds,
  isValidBaseRef,
  nextUniqueRepoId,
  pruneCollapsedRepoDrafts,
  setAllRepoDraftsCollapsed,
  toggleRepoDraftCollapsed,
} from '../utils/repo-form'
import type { RepoRuntimeConfig, SetupRepoConfig, SetupRepoValidation, SetupStatus } from '../types'
import { toSafeHttpUrl } from '../utils/safe-url'
import { RepoRuntimeFields } from './RepoRuntimeFields'

type Props = {
  status: SetupStatus
  onBackToIntro: () => void
  onCancelToApp?: () => void
  onCompleted: (nextStatus: SetupStatus, message: string) => Promise<void> | void
}

type RepoDraft = {
  clientKey: string
  id: string
  name: string
  path: string
  keywordsText: string
  /** Nhánh gốc riêng của repo; để trống thì dùng nhánh gốc chung. */
  baseBranch: string
  /** Hồ sơ build/test/start/healthUrl tùy chọn cho AI Prompt. */
  runtime?: RepoRuntimeConfig
}

let repoDraftSeq = 0
function nextRepoDraftKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  repoDraftSeq += 1
  return `repo-draft-${Date.now()}-${repoDraftSeq}`
}

const STEPS = [
  { id: 1 as const, label: '1. Jira' },
  { id: 2 as const, label: '2. Confluence' },
  { id: 3 as const, label: '3. Workspace' },
]

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'DO'
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase()
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase()
}

function PatGuideBox({
  title,
  profileUrl,
  steps,
}: {
  title: string
  profileUrl: string
  steps: string[]
}) {
  const [open, setOpen] = useState(false)
  const safeProfileUrl = toSafeHttpUrl(profileUrl)
  return (
    <div className="rounded-[12px] border border-[#EBEBEB] bg-white px-3.5 py-2.5 text-[12.5px]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-2 text-left font-medium text-[#3F3F46]"
      >
        <span>{title}</span>
        {open ? <ChevronDown size={15} strokeWidth={1.5} /> : <ChevronRight size={15} strokeWidth={1.5} />}
      </button>
      {open ? (
        <div className="mt-2.5 space-y-2 border-t border-[#F4F4F5] pt-2.5 text-[#52525B]">
          <ol className="list-decimal space-y-1 pl-4">
            {steps.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
          {safeProfileUrl ? (
            <a
              href={safeProfileUrl}
              target="_blank"
              rel="noreferrer"
              className="btn btn-xs btn-soft inline-flex items-center gap-1"
            >
              <span>Mở trang tạo Token</span>
              <ExternalLink size={12} strokeWidth={1.5} />
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function ConnectedUserCard({ name, subtitle }: { name: string; subtitle: string }) {
  return (
    <div className="flex items-center gap-3 rounded-[12px] border border-[#BBF7D0] bg-white p-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#F0FDF4] text-[12px] font-semibold text-[#166534]">
        {initials(name)}
      </div>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 truncate text-[13.5px] font-medium text-[#111111]">
          <span>Xin chào, {name}</span>
          <Sparkles size={13} strokeWidth={1.5} className="shrink-0 text-[#1D8BF1]" />
        </p>
        <p className="truncate text-[12px] text-[#166534]">{subtitle}</p>
      </div>
      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#22C55E] text-white">
        <Check size={14} strokeWidth={2} />
      </span>
    </div>
  )
}

function toRepoDrafts(repos: SetupRepoConfig[]): RepoDraft[] {
  return repos.map((repo) => ({
    clientKey: nextRepoDraftKey(),
    id: repo.id,
    name: repo.name,
    path: repo.path,
    keywordsText: repo.matchKeywords.join(', '),
    baseBranch: repo.baseBranch ?? '',
    runtime: repo.runtime ? { ...repo.runtime } : undefined,
  }))
}

export function ConnectWizard({ status, onBackToIntro, onCancelToApp, onCompleted }: Props) {
  const [step, setStep] = useState<1 | 2 | 3>(1)

  const [jiraBaseUrl, setJiraBaseUrl] = useState(status.jiraBaseUrl)
  const [jiraPat, setJiraPat] = useState('')
  const [showJiraPat, setShowJiraPat] = useState(false)
  const [jiraTesting, setJiraTesting] = useState(false)
  const [jiraUser, setJiraUser] = useState<{ displayName: string; name: string | null; emailAddress: string | null } | null>(null)
  const [jiraError, setJiraError] = useState<string | null>(null)

  const [confluenceBaseUrl, setConfluenceBaseUrl] = useState(status.confluenceBaseUrl)
  const [confluencePat, setConfluencePat] = useState('')
  const [showConfluencePat, setShowConfluencePat] = useState(false)
  const [allowSelfSignedSsl, setAllowSelfSignedSsl] = useState(status.allowSelfSignedSsl)
  const [confluenceTesting, setConfluenceTesting] = useState(false)
  const [confluenceUser, setConfluenceUser] = useState<{ displayName: string; username: string | null } | null>(null)
  const [confluenceError, setConfluenceError] = useState<string | null>(null)

  const [aiTasksRoot, setAiTasksRoot] = useState(status.aiTasksRoot)
  const [defaultBaseBranch, setDefaultBaseBranch] = useState(status.defaultBaseBranch)
  const [repos, setRepos] = useState<RepoDraft[]>(() => toRepoDrafts(status.repos))
  const [collapsedRepos, setCollapsedRepos] = useState<Record<string, boolean>>({})
  const [repoChecks, setRepoChecks] = useState<Record<string, SetupRepoValidation>>({})
  const [checkingIndex, setCheckingIndex] = useState<number | null>(null)

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const repoCardRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const pendingScrollKeyRef = useRef<string | null>(null)

  useEffect(() => {
    const container = scrollContainerRef.current
    if (container) container.scrollTop = 0
  }, [step])

  useEffect(() => {
    const pendingKey = pendingScrollKeyRef.current
    if (!pendingKey) return
    const targetCard = repoCardRefs.current[pendingKey]
    if (!targetCard) return
    pendingScrollKeyRef.current = null
    if (typeof targetCard.scrollIntoView === 'function') {
      targetCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [repos])

  async function runJiraTest() {
    setJiraTesting(true)
    setJiraError(null)
    try {
      const res = await testJiraSetup({
        baseUrl: jiraBaseUrl.trim(),
        pat: jiraPat.trim(),
        allowSelfSignedSsl,
      })
      if (res.ok) {
        setJiraUser(res.user)
      } else {
        setJiraUser(null)
        setJiraError(res.error)
      }
    } catch (error) {
      setJiraUser(null)
      setJiraError(errorText(error))
    } finally {
      setJiraTesting(false)
    }
  }

  async function runConfluenceTest() {
    setConfluenceTesting(true)
    setConfluenceError(null)
    try {
      const res = await testConfluenceSetup({
        baseUrl: confluenceBaseUrl.trim(),
        pat: confluencePat.trim(),
        allowSelfSignedSsl,
      })
      if (res.ok) {
        setConfluenceUser(res.user)
      } else {
        setConfluenceUser(null)
        setConfluenceError(res.error)
      }
    } catch (error) {
      setConfluenceUser(null)
      setConfluenceError(errorText(error))
    } finally {
      setConfluenceTesting(false)
    }
  }

  async function checkRepo(index: number) {
    const repo = repos[index]
    if (!repo) return
    setCheckingIndex(index)
    try {
      const result = await validateSetupRepo(repo.path)
      setRepoChecks((prev) => ({ ...prev, [repo.clientKey]: result }))
    } catch (error) {
      setRepoChecks((prev) => ({
        ...prev,
        [repo.clientKey]: {
          path: repo.path,
          exists: false,
          isGitRepo: false,
          currentBranch: null,
          remoteBranches: [],
          message: errorText(error),
        },
      }))
    } finally {
      setCheckingIndex(null)
    }
  }

  function updateRepo(index: number, patch: Partial<Omit<RepoDraft, 'clientKey'>>) {
    setRepos((current) => current.map((item, idx) => (idx === index ? { ...item, ...patch } : item)))
  }

  function addRepo() {
    const clientKey = nextRepoDraftKey()
    pendingScrollKeyRef.current = clientKey
    const next = [
      ...repos,
      { clientKey, id: nextUniqueRepoId(repos), name: '', path: '', keywordsText: '[BE]', baseBranch: '' },
    ]
    setRepos(next)
    setCollapsedRepos((prev) =>
      pruneCollapsedRepoDrafts(
        prev,
        next.map((item) => item.clientKey),
        clientKey,
      ),
    )
  }

  function removeRepo(index: number) {
    if (repos.length <= 1) return
    const next = repos.filter((_, idx) => idx !== index)
    setRepos(next)
    setCollapsedRepos((prev) =>
      pruneCollapsedRepoDrafts(
        prev,
        next.map((item) => item.clientKey),
      ),
    )
  }

  async function finishSetup(skipWorkspaceEdits = false) {
    setSaving(true)
    setSaveError(null)
    try {
      let nextRepos: SetupRepoConfig[] | undefined
      if (!skipWorkspaceEdits) {
        nextRepos = repos
          .map((item) => {
            const keywords = item.keywordsText
              .split(',')
              .map((kw) => kw.trim())
              .filter(Boolean)
            return {
              id: item.id.trim() || item.name.trim(),
              name: item.name.trim() || item.id.trim(),
              path: item.path.trim(),
              matchKeywords: keywords.length > 0 ? keywords : ['[BE]'],
              baseBranch: item.baseBranch.trim() || undefined,
              runtime: cleanRepoRuntimeDraft(item.runtime),
            }
          })
          .filter((item) => item.id && item.path)
        if (nextRepos.length === 0) {
          setSaveError('Cần ít nhất 1 repo có ID và đường dẫn hợp lệ, hoặc bấm "Cấu hình sau".')
          setSaving(false)
          return
        }
        const dupIds = findDuplicateRepoIds(nextRepos)
        if (dupIds.size > 0) {
          const dupDisplay = nextRepos.find((item) => dupIds.has(item.id.trim().toLowerCase()))?.id ?? ''
          setCollapsedRepos((prev) => {
            const next = { ...prev }
            for (const draft of repos) {
              const norm = (draft.id.trim() || draft.name.trim()).toLowerCase()
              if (dupIds.has(norm)) delete next[draft.clientKey]
            }
            return next
          })
          setSaveError(`Mã Repo ID "${dupDisplay}" đang bị trùng — mỗi repo cần một ID duy nhất (vd: be, fe, admin).`)
          setSaving(false)
          return
        }
        const badBase = nextRepos.find((item) => item.baseBranch && !isValidBaseRef(item.baseBranch))
        if (badBase) {
          setSaveError(`Nhánh gốc của repo "${badBase.name}" không hợp lệ (vd: origin/develop, origin/staging).`)
          setSaving(false)
          return
        }
      }
      const sharedBase = defaultBaseBranch.trim()
      if (!skipWorkspaceEdits && sharedBase && !isValidBaseRef(sharedBase)) {
        setSaveError('Nhánh gốc chung không hợp lệ (vd: origin/develop, origin/staging).')
        setSaving(false)
        return
      }

      const saved = await saveSetup({
        jiraBaseUrl: jiraBaseUrl.trim(),
        jiraPat: jiraPat.trim() || undefined,
        confluenceBaseUrl: confluenceBaseUrl.trim(),
        confluencePat: confluencePat.trim() || undefined,
        allowSelfSignedSsl,
        aiTasksRoot: skipWorkspaceEdits ? status.aiTasksRoot : aiTasksRoot.trim() || status.aiTasksRoot,
        defaultBaseBranch: skipWorkspaceEdits ? status.defaultBaseBranch : defaultBaseBranch.trim() || status.defaultBaseBranch,
        repos: nextRepos,
      })

      await onCompleted(saved, 'Đã lưu kết nối và nạp cấu hình nóng thành công')
    } catch (error) {
      setSaveError(errorText(error))
    } finally {
      setSaving(false)
    }
  }

  const jiraReady = jiraUser !== null || (status.hasJiraPat && !jiraPat.trim())
  const confluenceReady = confluenceUser !== null || (status.hasConfluencePat && !confluencePat.trim())
  const jiraProfileUrl = `${jiraBaseUrl.trim().replace(/\/+$/, '') || 'https://jira.example.com'}/secure/ViewProfile.jspa`
  const confluenceProfileUrl = `${confluenceBaseUrl.trim().replace(/\/+$/, '') || 'https://confluence.example.com'}/users/viewmyprofile.action`

  return (
    <div
      ref={scrollContainerRef}
      className="scroll-stable flex h-full w-full flex-col items-center overflow-y-auto bg-white px-4 py-8 text-[#111111]"
    >
      <div className="my-auto w-full max-w-[560px] pb-4">
        <div className="mb-5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackToIntro}
            className="inline-flex items-center gap-2 text-[13px] font-medium text-[#52525B] hover:text-[#111111]"
          >
            <img src="/brand/logo-icon-dark.svg" alt="" className="h-6 w-6" />
            <span>Dev Orchestrator</span>
          </button>
          {status.hasJiraPat && onCancelToApp ? (
            <button type="button" onClick={onCancelToApp} className="btn btn-xs btn-ghost">
              Quay lại Workspace
            </button>
          ) : null}
        </div>

        <nav className="mb-5 flex items-center gap-2" aria-label="Tiến trình thiết lập">
          {STEPS.map((item, idx) => {
            const done = item.id < step || (item.id === 1 && jiraUser !== null) || (item.id === 2 && confluenceUser !== null)
            const active = item.id === step
            return (
              <div key={item.id} className="flex flex-1 items-center gap-2">
                <button
                  type="button"
                  disabled={item.id > step && !(item.id === 2 && jiraReady)}
                  onClick={() => setStep(item.id)}
                  className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-medium transition-colors ${
                    active
                      ? 'border-[#18181B] bg-[#18181B] text-white'
                      : done
                        ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]'
                        : 'border-[#EBEBEB] bg-[#F5F5F5] text-[#71717A]'
                  } disabled:opacity-60`}
                >
                  {done && !active ? <Check size={12} strokeWidth={2} /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
                  <span>{item.label}</span>
                </button>
                {idx < STEPS.length - 1 ? <div className="h-px flex-1 bg-[#EBEBEB]" /> : null}
              </div>
            )
          })}
        </nav>

        <section className="rounded-[16px] border border-[#EBEBEB] bg-[#F5F5F5] p-6">
          {step === 1 ? (
            <div key="step-1" className="panel-enter space-y-4">
              <div>
                <h2 className="text-[18px] font-medium tracking-tight text-[#111111]">Bước 1: Kết nối Jira Data Center</h2>
                <p className="mt-1 text-[13px] text-[#71717A]">
                  Dùng để lấy Task Inbox, crawl issue và ghi Daily Logwork 9h trực tiếp lên Jira.
                </p>
              </div>

              <label className="block text-[12.5px] font-medium text-[#3F3F46]">
                Jira Base URL
                <input
                  type="url"
                  value={jiraBaseUrl}
                  onChange={(event) => {
                    setJiraBaseUrl(event.target.value)
                    setJiraUser(null)
                    setJiraError(null)
                  }}
                  placeholder="https://jira.example.com"
                  className="field mt-1 bg-white"
                />
              </label>

              <label className="block text-[12.5px] font-medium text-[#3F3F46]">
                Personal Access Token (`JIRA_PAT`)
                <div className="relative mt-1">
                  <input
                    type={showJiraPat ? 'text' : 'password'}
                    value={jiraPat}
                    onChange={(event) => {
                      setJiraPat(event.target.value)
                      setJiraUser(null)
                      setJiraError(null)
                    }}
                    placeholder={
                      status.hasJiraPat && status.maskedJiraPat
                        ? `Đang lưu (${status.maskedJiraPat}) — để trống để giữ nguyên hoặc dán mới`
                        : 'Dán Jira Data Center Personal Access Token'
                    }
                    className="field bg-white pr-9"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    aria-label={showJiraPat ? 'Ẩn PAT' : 'Hiện PAT'}
                    onClick={() => setShowJiraPat((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#71717A] hover:text-[#111111]"
                  >
                    {showJiraPat ? <EyeOff size={15} strokeWidth={1.5} /> : <Eye size={15} strokeWidth={1.5} />}
                  </button>
                </div>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-[#3F3F46]">
                <input
                  type="checkbox"
                  checked={allowSelfSignedSsl}
                  onChange={(event) => setAllowSelfSignedSsl(event.target.checked)}
                />
                <span>Cho phép SSL nội bộ (Self-signed certificate)</span>
              </label>

              <PatGuideBox
                title="Cách lấy Jira Personal Access Token (3 bước)"
                profileUrl={jiraProfileUrl}
                steps={[
                  'Mở Jira Data Center → bấm avatar góc trên phải → chọn Profile.',
                  'Chọn mục Personal Access Tokens ở thanh bên trái → bấm Create token.',
                  'Đặt tên token, copy ngay chuỗi token vừa sinh và dán vào ô trên.',
                ]}
              />

              {jiraUser ? (
                <ConnectedUserCard
                  name={jiraUser.displayName}
                  subtitle={`${jiraUser.name ? `@${jiraUser.name} · ` : ''}Jira đã sẵn sàng`}
                />
              ) : null}

              {jiraError ? (
                <div className="rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-[12.5px] text-[#B91C1C]">
                  {jiraError}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button type="button" onClick={onBackToIntro} className="btn btn-ghost">
                  <ArrowLeft size={15} strokeWidth={1.5} />
                  <span>Chào đón</span>
                </button>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => void runJiraTest()} disabled={jiraTesting} className="btn">
                    {jiraTesting ? <Loader2 size={14} className="animate-spin" /> : null}
                    <span>Kiểm tra kết nối</span>
                  </button>
                  <button
                    type="button"
                    disabled={!jiraReady}
                    onClick={() => setStep(2)}
                    className="btn btn-primary"
                  >
                    <span>Tiếp tục</span>
                    <ArrowRight size={15} strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            <div key="step-2" className="panel-enter space-y-4">
              <div>
                <h2 className="text-[18px] font-medium tracking-tight text-[#111111]">Bước 2: Kết nối Confluence Data Center</h2>
                <p className="mt-1 text-[13px] text-[#71717A]">
                  Dùng để crawl spec HTML (`export_view`) sang Markdown khi tạo Task Pack. Có thể bỏ qua tạm nếu chưa cần ngay.
                </p>
              </div>

              <label className="block text-[12.5px] font-medium text-[#3F3F46]">
                Confluence Base URL
                <input
                  type="url"
                  value={confluenceBaseUrl}
                  onChange={(event) => {
                    setConfluenceBaseUrl(event.target.value)
                    setConfluenceUser(null)
                    setConfluenceError(null)
                  }}
                  placeholder="https://confluence.example.com"
                  className="field mt-1 bg-white"
                />
              </label>

              <label className="block text-[12.5px] font-medium text-[#3F3F46]">
                Personal Access Token (`CONFLUENCE_PAT`)
                <div className="relative mt-1">
                  <input
                    type={showConfluencePat ? 'text' : 'password'}
                    value={confluencePat}
                    onChange={(event) => {
                      setConfluencePat(event.target.value)
                      setConfluenceUser(null)
                      setConfluenceError(null)
                    }}
                    placeholder={
                      status.hasConfluencePat && status.maskedConfluencePat
                        ? `Đang lưu (${status.maskedConfluencePat}) — để trống để giữ nguyên hoặc dán mới`
                        : 'Dán Confluence Personal Access Token'
                    }
                    className="field bg-white pr-9"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    aria-label={showConfluencePat ? 'Ẩn PAT' : 'Hiện PAT'}
                    onClick={() => setShowConfluencePat((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#71717A] hover:text-[#111111]"
                  >
                    {showConfluencePat ? <EyeOff size={15} strokeWidth={1.5} /> : <Eye size={15} strokeWidth={1.5} />}
                  </button>
                </div>
              </label>

              <label className="flex cursor-pointer items-center gap-2 rounded-[12px] border border-[#EBEBEB] bg-white px-3.5 py-2.5 text-[12.5px] text-[#3F3F46]">
                <input
                  type="checkbox"
                  checked={allowSelfSignedSsl}
                  onChange={(event) => setAllowSelfSignedSsl(event.target.checked)}
                />
                <ShieldCheck size={15} strokeWidth={1.5} className="shrink-0 text-[#1D8BF1]" />
                <span>Bật `ALLOW_SELF_SIGNED_SSL` cho chứng chỉ nội bộ</span>
              </label>

              <PatGuideBox
                title="Cách lấy Confluence Personal Access Token"
                profileUrl={confluenceProfileUrl}
                steps={[
                  'Mở Confluence Data Center → avatar góc trên phải → Profile → Personal Access Tokens.',
                  'Bấm Create token, đặt tên gợi nhớ rồi copy dán vào ô trên.',
                ]}
              />

              {confluenceUser ? (
                <ConnectedUserCard
                  name={confluenceUser.displayName}
                  subtitle={`${confluenceUser.username ? `@${confluenceUser.username} · ` : ''}Confluence đã sẵn sàng`}
                />
              ) : null}

              {confluenceError ? (
                <div className="rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-[12.5px] text-[#B91C1C]">
                  {confluenceError}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button type="button" onClick={() => setStep(1)} className="btn btn-ghost">
                  <ArrowLeft size={15} strokeWidth={1.5} />
                  <span>Quay lại</span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => setStep(3)} className="btn btn-ghost">
                    Bỏ qua tạm
                  </button>
                  <button type="button" onClick={() => void runConfluenceTest()} disabled={confluenceTesting} className="btn">
                    {confluenceTesting ? <Loader2 size={14} className="animate-spin" /> : null}
                    <span>Kiểm tra kết nối</span>
                  </button>
                  <button
                    type="button"
                    disabled={!confluenceReady}
                    onClick={() => setStep(3)}
                    className="btn btn-primary"
                  >
                    <span>Tiếp tục</span>
                    <ArrowRight size={15} strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {step === 3 ? (
            <div key="step-3" className="panel-enter space-y-4">
              <div>
                <h2 className="text-[18px] font-medium tracking-tight text-[#111111]">Bước 3: Đường dẫn Workspace &amp; Git Repos</h2>
                <p className="mt-1 text-[13px] text-[#71717A]">
                  Lưu xuống `.env` / `workspace.config.json` và nạp nóng vào RAM ngay lập tức — không cần restart server.
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-[12.5px] font-medium text-[#3F3F46]">
                  Thư mục lưu Task Pack (`aiTasksRoot`)
                  <input
                    value={aiTasksRoot}
                    onChange={(event) => setAiTasksRoot(event.target.value)}
                    placeholder="C:/workspace/.ai/tasks"
                    className="field mt-1 bg-white font-mono text-[12px]"
                  />
                </label>
                <label className="block text-[12.5px] font-medium text-[#3F3F46]">
                  Nhánh gốc chung
                  <input
                    value={defaultBaseBranch}
                    onChange={(event) => setDefaultBaseBranch(event.target.value)}
                    placeholder="origin/staging"
                    spellCheck={false}
                    className="field mt-1 bg-white font-mono text-[12px]"
                  />
                  <span className="mt-1 block text-[11px] font-normal text-[#71717A]">
                    Dùng cho repo không đặt nhánh gốc riêng bên dưới.
                  </span>
                </label>
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium text-[#3F3F46]">
                    Danh sách Git Repos ({repos.length})
                  </span>
                  <div className="flex items-center gap-1.5">
                    {repos.length >= 2 ? (
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedRepos(
                            setAllRepoDraftsCollapsed(
                              repos,
                              !areAllRepoDraftsCollapsed(repos, collapsedRepos),
                            ),
                          )
                        }
                        className="btn btn-xs btn-ghost"
                      >
                        {areAllRepoDraftsCollapsed(repos, collapsedRepos) ? 'Mở rộng tất cả' : 'Thu gọn tất cả'}
                      </button>
                    ) : null}
                    <button type="button" onClick={addRepo} className="btn btn-xs btn-soft">
                      <Plus size={13} strokeWidth={1.5} />
                      <span>Thêm repo</span>
                    </button>
                  </div>
                </div>

                {(() => {
                  const duplicateIds = findDuplicateRepoIds(repos)
                  return repos.map((repo, index) => {
                    const check = repoChecks[repo.clientKey]
                    const collapsed = Boolean(collapsedRepos[repo.clientKey])
                    const displayTitle = repo.name.trim() || repo.id.trim() || `Repo #${index + 1}`
                    const isDupId = repo.id.trim() !== '' && duplicateIds.has(repo.id.trim().toLowerCase())
                    return (
                      <div
                        key={repo.clientKey}
                        ref={(el) => {
                          if (el) repoCardRefs.current[repo.clientKey] = el
                          else delete repoCardRefs.current[repo.clientKey]
                        }}
                        className="rounded-[12px] border border-[#EBEBEB] bg-white p-3"
                      >
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setCollapsedRepos((prev) => toggleRepoDraftCollapsed(prev, repo.clientKey))}
                            aria-expanded={!collapsed}
                            title={collapsed ? `Mở rộng ${displayTitle}` : `Thu gọn ${displayTitle}`}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            <ChevronDown
                              size={14}
                              strokeWidth={1.5}
                              className={`shrink-0 text-[#71717A] transition-transform ${collapsed ? '-rotate-90' : ''}`}
                            />
                            <span className="truncate text-[12.5px] font-medium text-[#18181B]">
                              {displayTitle}
                            </span>
                            {isDupId ? (
                              <span className="shrink-0 rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2 py-0.5 text-[10.5px] font-medium text-[#B91C1C]">
                                Trùng ID
                              </span>
                            ) : null}
                            {collapsed ? (
                              <span className="min-w-0 truncate font-mono text-[11px] text-[#71717A]">
                                {repo.path.trim() || 'Chưa nhập đường dẫn'}
                              </span>
                            ) : null}
                            {collapsed && check ? (
                              <span
                                className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                  check.isGitRepo
                                    ? 'border border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]'
                                    : 'border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]'
                                }`}
                              >
                                {check.isGitRepo ? check.currentBranch ?? 'OK' : 'Lỗi'}
                              </span>
                            ) : null}
                          </button>
                          <button
                            type="button"
                            disabled={repos.length <= 1}
                            onClick={() => removeRepo(index)}
                            title="Xóa repo"
                            aria-label={`Xóa repo ${repo.name || repo.id || index + 1}`}
                            className="icon-btn icon-btn-sm shrink-0 text-[#71717A] hover:text-[#B91C1C]"
                          >
                            <Trash2 size={14} strokeWidth={1.5} />
                          </button>
                        </div>

                        {!collapsed ? (
                          <div className="mt-2.5 space-y-2">
                            <div className="grid gap-2 sm:grid-cols-2">
                              <div>
                                <input
                                  value={repo.id}
                                  onChange={(event) => updateRepo(index, { id: event.target.value })}
                                  placeholder="ID (vd: be)"
                                  aria-label="Repo ID"
                                  className={`field text-[12px] ${isDupId ? 'field-bad' : ''}`}
                                />
                                {isDupId ? (
                                  <p className="mt-1 text-[11px] text-[#B91C1C]">ID bị trùng — hãy đặt ID riêng cho repo này.</p>
                                ) : null}
                              </div>
                              <input
                                value={repo.name}
                                onChange={(event) => updateRepo(index, { name: event.target.value })}
                                placeholder="Tên repo"
                                aria-label="Tên repo"
                                className="field text-[12px]"
                              />
                            </div>

                          <div className="flex items-center gap-2">
                            <input
                              value={repo.path}
                              onChange={(event) => updateRepo(index, { path: event.target.value })}
                              placeholder="C:/workspace/your-repo"
                              className="field flex-1 font-mono text-[12px]"
                            />
                            <button
                              type="button"
                              disabled={checkingIndex === index}
                              onClick={() => void checkRepo(index)}
                              className="btn btn-xs shrink-0"
                            >
                              {checkingIndex === index ? <Loader2 size={12} className="animate-spin" /> : <FolderGit2 size={13} strokeWidth={1.5} />}
                              <span>Kiểm tra</span>
                            </button>
                          </div>

                          <input
                            value={repo.keywordsText}
                            onChange={(event) => updateRepo(index, { keywordsText: event.target.value })}
                            placeholder="Từ khóa tự chọn: [BE], [DEV][BE], [FS]"
                            className="field text-[11.5px] text-[#52525B]"
                          />

                          <label className="flex items-center gap-2 text-[11.5px] text-[#52525B]">
                            <span className="shrink-0">Nhánh gốc</span>
                            <input
                              value={repo.baseBranch}
                              onChange={(event) => updateRepo(index, { baseBranch: event.target.value })}
                              list={`wizard-base-options-${repo.clientKey}`}
                              placeholder={`${defaultBaseBranch.trim() || 'origin/staging'} (nhánh gốc chung)`}
                              aria-label={`Nhánh gốc của repo ${repo.name || repo.id || index + 1}`}
                              spellCheck={false}
                              autoComplete="off"
                              className={`field flex-1 font-mono text-[12px] ${
                                repo.baseBranch.trim() && !isValidBaseRef(repo.baseBranch.trim()) ? 'field-bad' : ''
                              }`}
                            />
                            <datalist id={`wizard-base-options-${repo.clientKey}`}>
                              {(check?.remoteBranches ?? []).map((ref) => (
                                <option key={ref} value={ref} />
                              ))}
                            </datalist>
                          </label>

                          <RepoRuntimeFields
                            idPrefix={`wizard-rt-${repo.clientKey}`}
                            repoPath={repo.path}
                            value={repo.runtime}
                            collapsible
                            defaultOpen={false}
                            onChange={(next) => updateRepo(index, { runtime: next })}
                          />

                          {check ? (
                            check.isGitRepo ? (
                              <p className="inline-flex items-center gap-1.5 rounded-full border border-[#BBF7D0] bg-[#F0FDF4] px-2.5 py-0.5 text-[11.5px] font-medium text-[#166534]">
                                <GitBranch size={12} strokeWidth={1.5} />
                                <span>
                                  Hợp lệ · nhánh {check.currentBranch ?? 'HEAD'}
                                  {check.remoteBranches && check.remoteBranches.length > 0
                                    ? ` · ${check.remoteBranches.length} nhánh origin để chọn làm nhánh gốc`
                                    : ''}
                                </span>
                              </p>
                            ) : (
                              <p className="inline-flex items-center gap-1.5 rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-0.5 text-[11.5px] font-medium text-[#B91C1C]">
                                <span>{check.message || 'Đường dẫn không phải Git repo'}</span>
                              </p>
                            )
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  )
                })
                })()}
              </div>

              {saveError ? (
                <div className="rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-[12.5px] text-[#B91C1C]">
                  {saveError}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button type="button" onClick={() => setStep(2)} className="btn btn-ghost">
                  <ArrowLeft size={15} strokeWidth={1.5} />
                  <span>Quay lại</span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void finishSetup(true)}
                    className="btn btn-ghost"
                  >
                    Cấu hình sau
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void finishSetup(false)}
                    className="btn btn-primary"
                  >
                    {saving ? <Loader2 size={14} className="animate-spin" /> : null}
                    <span>Hoàn tất &amp; Mở Dev Orchestrator</span>
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  )
}
