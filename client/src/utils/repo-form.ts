import { buildBranchSlug } from '../../../server/src/utils/slugify'
import type { BranchType, RepoRuntimeConfig, SuggestedRepo, TaskContext } from '../types'

export type RepoForm = {
  id: string
  name: string
  path: string
  selected: boolean
  branchType: BranchType
  branchName: string
  commitPrefix: string
  allowDirty: boolean
  /** Nhánh gốc sẽ dùng cho `git checkout -b`; người dùng có thể đổi cho từng task. */
  baseBranch: string
  /** Nhánh gốc mặc định của repo từ server, để biết người dùng đã tự đổi hay chưa. */
  defaultBaseBranch: string
  /** Nhánh `origin/*` đã có trên máy để gợi ý. */
  remoteBranches: string[]
  /** Cấu hình Runtime (build/test/start/healthUrl) của repo. */
  runtime?: RepoRuntimeConfig
}

const BRANCH_PREFIX_RE = /^(feature|bugfix|hotfix)\//

export function branchTypeOf(name: string, fallback: BranchType): BranchType {
  const match = name.match(BRANCH_PREFIX_RE)
  return (match?.[1] as BranchType | undefined) ?? fallback
}

export function withBranchType(name: string, type: BranchType): string {
  if (BRANCH_PREFIX_RE.test(name)) return name.replace(BRANCH_PREFIX_RE, `${type}/`)
  return `${type}/${name}`
}

export function toRepoForm(repo: SuggestedRepo, fallbackType: BranchType, suggestedBranchType: BranchType | null): RepoForm {
  const defaultBaseBranch = repo.baseBranch?.trim() ?? ''
  return {
    id: repo.id,
    name: repo.name,
    path: repo.path,
    selected: repo.selected,
    branchType: suggestedBranchType ?? branchTypeOf(repo.branchName, fallbackType),
    branchName: suggestedBranchType ? withBranchType(repo.branchName, suggestedBranchType) : repo.branchName,
    commitPrefix: repo.commitPrefix,
    allowDirty: false,
    baseBranch: defaultBaseBranch,
    defaultBaseBranch,
    remoteBranches: repo.remoteBranches ?? [],
    runtime: repo.runtime,
  }
}

/**
 * Đồng bộ form repo với danh sách repo mới nhất từ server.
 * Ghép theo `id` (không theo name/path) để đổi tên hoặc đường dẫn repo trong wizard
 * vẫn giữ các trường user đã sửa: selected, branchType, branchName, commitPrefix, allowDirty.
 * Nhánh gốc: nếu user chưa tự đổi thì theo nhánh gốc mới của repo; đã đổi thì giữ lựa chọn của user.
 * Repo mới dùng giá trị gợi ý; repo không còn trong cấu hình bị loại bỏ; thứ tự theo server.
 */
export function mergeRepoForms(
  current: RepoForm[],
  suggested: SuggestedRepo[],
  fallbackType: BranchType,
  suggestedBranchType: BranchType | null,
): RepoForm[] {
  const byId = new Map(current.map((repo) => [repo.id, repo]))
  return suggested.map((repo) => {
    const existing = byId.get(repo.id)
    if (!existing) return toRepoForm(repo, fallbackType, suggestedBranchType)
    const nextDefault = repo.baseBranch?.trim() ?? ''
    const untouched = existing.baseBranch.trim() === existing.defaultBaseBranch.trim()
    return {
      ...existing,
      name: repo.name,
      path: repo.path,
      baseBranch: untouched ? nextDefault : existing.baseBranch,
      defaultBaseBranch: nextDefault,
      remoteBranches: repo.remoteBranches ?? existing.remoteBranches,
      runtime: repo.runtime ?? existing.runtime,
    }
  })
}

/** Giữ khớp với `isValidBaseRef` phía server (`server/src/utils/git-ref.ts`). */
export function isValidBaseRef(value: string): boolean {
  if (value.length === 0 || value.length > 160) return false
  if (!/^[A-Za-z0-9._/-]+$/.test(value)) return false
  if (value.startsWith('-') || value.startsWith('/') || value.startsWith('.')) return false
  if (value.endsWith('/') || value.endsWith('.') || value.endsWith('.lock')) return false
  if (value.includes('..') || value.includes('//') || value.includes('/.')) return false
  return true
}

/** Danh sách gợi ý cho ô nhánh gốc: nhánh mặc định của repo đứng đầu, sau đó là nhánh remote, không trùng. */
export function baseBranchOptions(repo: Pick<RepoForm, 'defaultBaseBranch' | 'remoteBranches'>): string[] {
  const seen = new Set<string>()
  const list: string[] = []
  for (const ref of [repo.defaultBaseBranch, ...repo.remoteBranches]) {
    const value = ref.trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    list.push(value)
  }
  return list
}

const TASK_BRANCH_RE = /^(feature|bugfix|hotfix)\/[A-Z0-9]+-\d+-[a-z0-9-]+$/

/** Tên nhánh task đúng dạng feature|bugfix|hotfix/KEY-123-slug. */
export function isValidTaskBranchName(value: string): boolean {
  return TASK_BRANCH_RE.test(value.trim())
}

export type BranchPresetOption = {
  id: 'short' | 'compact' | 'parent'
  label: string
  branchName: string
  title: string
}

/**
 * Tạo danh sách gợi ý tên nhánh Git ngắn gọn, tường minh cho TaskPackBuilder:
 * - `Ngắn`: tối đa 3–4 từ khóa chính (<= 22 ký tự slug)
 * - `Gọn`: mặc định chuẩn (<= 36 ký tự slug)
 * - `Nhánh US cha`: xuất hiện khi đang mở Sub-task thuộc US/Story (tránh phình nhánh Git khi nhiều Sub-task dùng chung 1 repo)
 */
export function buildBranchPresets(
  context: Pick<TaskContext, 'issue' | 'parent'>,
  branchType: BranchType,
): BranchPresetOption[] {
  const issueKey = context.issue.key
  const shortSlug =
    buildBranchSlug(context.issue.summary, { issueKey, maxLength: 22, maxWords: 4 }) || 'task'
  const compactSlug =
    buildBranchSlug(context.issue.summary, { issueKey, maxLength: 36, maxWords: 6 }) || 'task'

  const options: BranchPresetOption[] = []
  const seen = new Set<string>()
  const push = (opt: BranchPresetOption) => {
    if (seen.has(opt.branchName)) return
    seen.add(opt.branchName)
    options.push(opt)
  }

  push({
    id: 'short',
    label: 'Siêu ngắn',
    branchName: `${branchType}/${issueKey}-${shortSlug}`,
    title: `Đặt tên nhánh siêu ngắn: ${branchType}/${issueKey}-${shortSlug}`,
  })
  push({
    id: 'compact',
    label: 'Gọn (mặc định)',
    branchName: `${branchType}/${issueKey}-${compactSlug}`,
    title: `Đặt tên nhánh gọn mặc định: ${branchType}/${issueKey}-${compactSlug}`,
  })

  if (
    context.parent &&
    context.parent.key !== issueKey &&
    !/epic/i.test(context.parent.issueType ?? '')
  ) {
    const parentSlug =
      buildBranchSlug(context.parent.summary, {
        issueKey: context.parent.key,
        maxLength: 28,
        maxWords: 5,
      }) || 'story'
    const isParentStory =
      /^(?:story|user\s*story|us)$/i.test(context.parent.issueType ?? '') ||
      /\buser\s*story\b/i.test(context.parent.issueType ?? '')
    const parentBranch = `${branchType}/${context.parent.key}-${parentSlug}`
    push({
      id: 'parent',
      label: isParentStory ? `Chung US ${context.parent.key}` : `Chung ${context.parent.key}`,
      branchName: parentBranch,
      title: `Dùng chung 1 nhánh theo issue cha ${context.parent.key} để tránh phình nhánh Git khi nhiều Sub-task chung repo: ${parentBranch}`,
    })
  }

  return options
}

/** Áp preset tên nhánh lên 1 repo mà vẫn giữ nguyên `commitPrefix` của Sub-task hiện tại. */
export function applyBranchPreset(repo: RepoForm, preset: Pick<BranchPresetOption, 'branchName'>): RepoForm {
  return {
    ...repo,
    branchName: preset.branchName,
    branchType: branchTypeOf(preset.branchName, repo.branchType),
  }
}

export type RepoRowStatus = {
  /** Nhánh gốc hiển thị trên dòng thu gọn (ô trống thì server dùng nhánh mặc định). */
  baseLabel: string
  /** User đã tự đổi nhánh gốc khác nhánh mặc định của repo. */
  baseChanged: boolean
  invalidBranch: boolean
  invalidBase: boolean
  dirty: boolean
  /** Bắt buộc mở rộng: lỗi nhập liệu, hoặc working tree bẩn trên repo đang chọn mà chưa xác nhận (đang chặn checkout). */
  forceExpand: boolean
}

/** Trạng thái tóm tắt cho một dòng repo trong mục "Cấu hình Task Pack & Git". Lỗi chỉ tính khi repo được chọn. */
export function repoRowStatus(
  repo: Pick<RepoForm, 'selected' | 'branchName' | 'baseBranch' | 'defaultBaseBranch' | 'allowDirty'>,
  dirty: boolean,
): RepoRowStatus {
  const base = repo.baseBranch.trim()
  const defaultBase = repo.defaultBaseBranch.trim()
  const invalidBranch = repo.selected && !isValidTaskBranchName(repo.branchName)
  const invalidBase = repo.selected && base !== '' && !isValidBaseRef(base)
  return {
    baseLabel: base || defaultBase || 'nhánh gốc chung',
    baseChanged: base !== '' && base !== defaultBase,
    invalidBranch,
    invalidBase,
    dirty,
    forceExpand: invalidBranch || invalidBase || (repo.selected && dirty && !repo.allowDirty),
  }
}

/** Mở (và giữ mở) các dòng repo bị buộc mở rộng, để dòng không tự thu lại khi user vừa sửa xong lỗi. Không đổi thì trả về object cũ. */
export function latchExpandedRepos(current: Record<string, boolean>, forcedIds: string[]): Record<string, boolean> {
  const missing = forcedIds.filter((id) => !current[id])
  if (missing.length === 0) return current
  const next = { ...current }
  for (const id of missing) next[id] = true
  return next
}

/** Bật/tắt trạng thái thu gọn cho 1 repo draft trong ConnectWizard theo `clientKey`. */
export function toggleRepoDraftCollapsed(
  current: Record<string, boolean>,
  clientKey: string,
): Record<string, boolean> {
  if (current[clientKey]) {
    const { [clientKey]: _removed, ...rest } = current
    return rest
  }
  return { ...current, [clientKey]: true }
}

/** Thu gọn hoặc mở rộng toàn bộ danh sách repo draft trong ConnectWizard. */
export function setAllRepoDraftsCollapsed(
  repos: ReadonlyArray<{ clientKey: string }>,
  collapsed: boolean,
): Record<string, boolean> {
  if (!collapsed) return {}
  const next: Record<string, boolean> = {}
  for (const repo of repos) next[repo.clientKey] = true
  return next
}

/** Kiểm tra xem toàn bộ repo draft hiện tại có đang được thu gọn hay không (chỉ true khi có ít nhất 1 repo). */
export function areAllRepoDraftsCollapsed(
  repos: ReadonlyArray<{ clientKey: string }>,
  collapsedMap: Record<string, boolean>,
): boolean {
  return repos.length > 0 && repos.every((repo) => Boolean(collapsedMap[repo.clientKey]))
}

/** Loại bỏ các key repo đã bị xóa và đảm bảo repo mới (`expandKey`) luôn ở trạng thái mở rộng. */
export function pruneCollapsedRepoDrafts(
  current: Record<string, boolean>,
  remainingKeys: ReadonlyArray<string>,
  expandKey?: string,
): Record<string, boolean> {
  const valid = new Set(remainingKeys)
  const next: Record<string, boolean> = {}
  for (const [key, isCollapsed] of Object.entries(current)) {
    if (!isCollapsed) continue
    if (key === expandKey) continue
    if (valid.has(key)) next[key] = true
  }
  return next
}

/** Sinh mã repo ID mặc định (`repo-1`, `repo-2`, ...) không bao giờ trùng với các repo đang có. */
export function nextUniqueRepoId(repos: ReadonlyArray<{ id: string }>): string {
  const used = new Set(
    repos.map((repo) => repo.id.trim().toLowerCase()).filter(Boolean),
  )
  let seq = repos.length + 1
  while (used.has(`repo-${seq}`)) seq += 1
  return `repo-${seq}`
}

/** Trả về tập hợp mã `id` (chuẩn hóa lowercase) đang xuất hiện từ 2 lần trở lên. */
export function findDuplicateRepoIds(repos: ReadonlyArray<{ id: string }>): Set<string> {
  const counts = new Map<string, number>()
  for (const repo of repos) {
    const key = repo.id.trim().toLowerCase()
    if (!key) continue
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const duplicates = new Set<string>()
  for (const [key, count] of counts.entries()) {
    if (count > 1) duplicates.add(key)
  }
  return duplicates
}

/** Tạo key render/state duy nhất cho mỗi dòng repo trong TaskPackBuilder (an toàn kể cả khi draft cũ bị trùng `id`). */
export function repoRowKey(repo: Pick<RepoForm, 'id'>, index: number): string {
  return `${repo.id}::${index}`
}

/** Cập nhật đúng 1 dòng repo theo vị trí `index`, không làm ảnh hưởng dòng khác nếu trùng `id`. */
export function updateRepoFormAt(
  current: RepoForm[],
  index: number,
  updater: (repo: RepoForm) => RepoForm,
): RepoForm[] {
  return current.map((item, idx) => (idx === index ? updater(item) : item))
}

/** Đánh giá độ đầy đủ hồ sơ Runtime của một repo để hiển thị badge trong TaskPackBuilder. */
export function repoRuntimeCompleteness(runtime?: RepoRuntimeConfig): 'complete' | 'partial' | 'missing' {
  if (!runtime) return 'missing'
  const hasBuild = Boolean(runtime.buildCmd?.trim())
  const hasTest = Boolean(runtime.testCmd?.trim())
  const hasStart = Boolean(runtime.startCmd?.trim())
  if (hasBuild && hasTest && hasStart) return 'complete'
  if (hasBuild || hasTest || hasStart || runtime.healthUrl?.trim() || runtime.role) return 'partial'
  return 'missing'
}

/** Nhận diện task dạng Bug / Re-open để tự đề xuất chế độ Prompt Nghiêm ngặt (khớp logic server). */
export function isBugLikeIssueClient(issue: { issueType?: string; status?: string; summary?: string }): boolean {
  const haystack = `${issue.issueType ?? ''} ${issue.status ?? ''} ${issue.summary ?? ''}`
  return /\b(?:bug|defect|hotfix|re-?open(?:ed)?)\b|\[bug\]|\[re-?open\]|lỗi/i.test(haystack)
}

/** Trích xuất nhanh danh sách tiêu chí checklist từ mô tả Jira / Ghi chú task. */
export function extractAcceptanceCriteriaFromText(sources: ReadonlyArray<string>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const source of sources) {
    for (const rawLine of source.split(/\r?\n/)) {
      const match = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(rawLine)
      if (!match) continue
      const clean = (match[1] ?? '').replace(/^\*\*([^*]+?)\s*:?\*\*:?\s*/, '$1: ').trim()
      if (clean.length < 4 || clean.length > 350) continue
      const key = clean.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(clean)
      if (out.length >= 20) return out
    }
  }
  return out
}

/** Loại bỏ trường rỗng khỏi RepoRuntimeConfig trước khi lưu. */
export function cleanRepoRuntimeDraft(runtime?: RepoRuntimeConfig): RepoRuntimeConfig | undefined {
  if (!runtime) return undefined
  const out: RepoRuntimeConfig = {}
  if (runtime.role) out.role = runtime.role
  if (runtime.stack) out.stack = runtime.stack
  if (runtime.packageManager) out.packageManager = runtime.packageManager
  if (runtime.startupProjectPath?.trim()) out.startupProjectPath = runtime.startupProjectPath.trim()
  if (runtime.launchProfile?.trim()) out.launchProfile = runtime.launchProfile.trim()
  if (runtime.proxyConfigPath?.trim()) out.proxyConfigPath = runtime.proxyConfigPath.trim()
  if (typeof runtime.hasUnitTests === 'boolean') out.hasUnitTests = runtime.hasUnitTests
  if (runtime.buildCmd?.trim()) out.buildCmd = runtime.buildCmd.trim()
  if (runtime.testCmd?.trim()) out.testCmd = runtime.testCmd.trim()
  if (runtime.startCmd?.trim()) out.startCmd = runtime.startCmd.trim()
  if (runtime.healthUrl?.trim()) out.healthUrl = runtime.healthUrl.trim()
  if (typeof runtime.readyTimeoutSec === 'number' && Number.isFinite(runtime.readyTimeoutSec)) {
    out.readyTimeoutSec = runtime.readyTimeoutSec
  }
  if (runtime.notes?.trim()) out.notes = runtime.notes.trim()
  if (runtime.mobile) {
    const mobile: NonNullable<RepoRuntimeConfig['mobile']> = {}
    if (runtime.mobile.platform) mobile.platform = runtime.mobile.platform
    if (runtime.mobile.avdName?.trim()) mobile.avdName = runtime.mobile.avdName.trim()
    if (runtime.mobile.appId?.trim()) mobile.appId = runtime.mobile.appId.trim()
    if (runtime.mobile.uiTestTool) mobile.uiTestTool = runtime.mobile.uiTestTool
    const ports = (runtime.mobile.reversePorts ?? [])
      .filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535)
    if (ports.length > 0) mobile.reversePorts = [...new Set(ports)]
    if (Object.keys(mobile).length > 0) out.mobile = mobile
  }
  return Object.keys(out).length > 0 ? out : undefined
}
