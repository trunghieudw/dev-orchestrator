import type { BranchType, TaskContext } from '../types'
import { mergeRepoForms, toRepoForm, type RepoForm } from './repo-form'

/**
 * Bản nháp Task Pack theo issueKey, chỉ giữ trong bộ nhớ phiên (Map cấp module).
 * Không dùng sessionStorage vì ảnh dán là data URL, rất nặng.
 */

export type TaskPackDoc = { url: string; title: string; markdown: string; selected: boolean; error: string | null }

export type TaskPackPastedImage = {
  localId: string
  filename: string
  caption: string
  dataUrl: string
  sizeBytes: number
}

export type TaskPackDraft = {
  descriptionDraft: string
  /** Mô tả Jira lúc bắt đầu soạn; bằng `descriptionDraft` nghĩa là user chưa sửa mô tả. */
  descriptionBase: string
  /** `null` = user chưa tự sửa spec, để preview tiếp tục tự sinh. */
  specDraft: string | null
  notes: string
  folderKey: string
  figmaUrls: string[]
  docs: TaskPackDoc[]
  /** Chọn/bỏ ảnh Jira theo attachment id. */
  jiraAttachmentSelection: Record<string, boolean>
  pastedImages: TaskPackPastedImage[]
  repos: RepoForm[]
}

export const MAX_TASKPACK_DRAFTS = 20
/** Tổng dung lượng ảnh dán giữ trong mọi bản nháp. Vượt thì bỏ bản nháp cũ nhất (trừ bản đang lưu). */
export const MAX_TASKPACK_DRAFT_IMAGE_BYTES = 64 * 1024 * 1024

// Map giữ thứ tự chèn: key cuối là key dùng gần nhất.
const store = new Map<string, TaskPackDraft>()

function imageBytes(draft: TaskPackDraft): number {
  return draft.pastedImages.reduce((sum, img) => sum + Math.max(0, img.sizeBytes || 0), 0)
}

function touch(key: string, draft: TaskPackDraft) {
  store.delete(key)
  store.set(key, draft)
  while (store.size > MAX_TASKPACK_DRAFTS) {
    const oldest = store.keys().next().value
    if (oldest === undefined) break
    store.delete(oldest)
  }
  let total = 0
  for (const value of store.values()) total += imageBytes(value)
  while (total > MAX_TASKPACK_DRAFT_IMAGE_BYTES && store.size > 1) {
    const oldest = store.keys().next().value
    if (oldest === undefined || oldest === key) break
    total -= imageBytes(store.get(oldest)!)
    store.delete(oldest)
  }
}

export function docsFromContext(context: TaskContext): TaskPackDoc[] {
  return context.confluencePages.map((page) => ({
    url: page.url,
    title: page.title || page.url,
    markdown: page.markdown || '',
    selected: !page.error && Boolean(page.markdown),
    error: page.error,
  }))
}

/** Ảnh Jira của issue + parent, không trùng id. Mặc định chọn hết. */
export function attachmentIdsFromContext(context: TaskContext): string[] {
  const seen = new Set<string>()
  for (const att of [...(context.issue.attachments ?? []), ...(context.parent?.attachments ?? [])]) {
    seen.add(att.id)
  }
  return [...seen]
}

/** Trạng thái gốc từ server, chưa có chỉnh sửa nào của user. */
export function pristineDraft(context: TaskContext, suggestedBranchType: BranchType | null): TaskPackDraft {
  const description = context.issue.descriptionMarkdown || ''
  return {
    descriptionDraft: description,
    descriptionBase: description,
    specDraft: null,
    notes: '',
    folderKey: context.folderKey,
    figmaUrls: [...context.figmaUrls],
    docs: docsFromContext(context),
    jiraAttachmentSelection: Object.fromEntries(attachmentIdsFromContext(context).map((id) => [id, true])),
    pastedImages: [],
    repos: context.suggestedRepos.map((repo) => toRepoForm(repo, context.branchType, suggestedBranchType)),
  }
}

function sameList<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean): boolean {
  return a.length === b.length && a.every((item, index) => eq(item, b[index]))
}

function sameRepoEdits(a: RepoForm, b: RepoForm): boolean {
  return (
    a.id === b.id &&
    a.selected === b.selected &&
    a.branchType === b.branchType &&
    a.branchName === b.branchName &&
    a.commitPrefix === b.commitPrefix &&
    a.allowDirty === b.allowDirty &&
    a.baseBranch.trim() === b.baseBranch.trim()
  )
}

function sameSelection(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if ((a[key] ?? true) !== (b[key] ?? true)) return false
  }
  return true
}

/**
 * So sánh chỉ các trường user sửa được; bằng nhau nghĩa là không có gì đáng lưu.
 * Mô tả so với `descriptionBase` của chính bản nháp, để Jira đổi mô tả không tạo ra bản nháp ma.
 */
export function isPristineDraft(draft: TaskPackDraft, pristine: TaskPackDraft): boolean {
  return (
    draft.descriptionDraft === draft.descriptionBase &&
    draft.specDraft === null &&
    draft.notes === pristine.notes &&
    draft.folderKey === pristine.folderKey &&
    draft.pastedImages.length === 0 &&
    sameList(draft.figmaUrls, pristine.figmaUrls, (x, y) => x === y) &&
    sameList(draft.docs, pristine.docs, (x, y) => x.url === y.url && x.selected === y.selected) &&
    sameSelection(draft.jiraAttachmentSelection, pristine.jiraAttachmentSelection) &&
    sameList(draft.repos, pristine.repos, sameRepoEdits)
  )
}

/**
 * Lưu bản nháp cho `key`. Nếu bản nháp trùng trạng thái gốc thì xoá bản nháp cũ (tránh "bản nháp ma").
 * Trả về `true` khi thực sự lưu.
 */
export function saveDraft(key: string, draft: TaskPackDraft, pristine: TaskPackDraft): boolean {
  if (!key) return false
  if (isPristineDraft(draft, pristine)) {
    store.delete(key)
    return false
  }
  touch(key, draft)
  return true
}

/** Đọc bản nháp và đánh dấu key là dùng gần nhất. */
export function loadDraft(key: string): TaskPackDraft | null {
  const draft = store.get(key)
  if (!draft) return null
  touch(key, draft)
  return draft
}

export function hasDraft(key: string): boolean {
  return store.has(key)
}

export function clearDraft(key: string): void {
  store.delete(key)
}

/** Chỉ dùng trong test. */
export function resetDraftStoreForTests(): void {
  store.clear()
}

/** Chỉ dùng trong test: các key theo thứ tự cũ → mới. */
export function draftKeysForTests(): string[] {
  return [...store.keys()]
}

/**
 * Ghép bản nháp đã lưu lên context mới từ server:
 * - Các trường user sửa (spec, ghi chú, folderKey, Figma, ảnh dán) giữ theo bản nháp.
 * - Mô tả: user đã sửa thì giữ bản sửa; chưa sửa thì lấy mô tả mới từ Jira.
 * - Tài liệu Confluence giữ danh sách/lựa chọn của user, nội dung trang trùng URL lấy bản mới.
 * - Ảnh Jira theo danh sách mới, giữ lựa chọn của user theo id; ảnh mới mặc định được chọn.
 * - Repo dùng `mergeRepoForms`: repo thêm/xoá theo cấu hình, nhánh gốc mặc định & nhánh remote lấy bản mới.
 */
export function mergeDraftOntoContext(
  draft: TaskPackDraft,
  context: TaskContext,
  suggestedBranchType: BranchType | null,
): TaskPackDraft {
  const freshDocs = new Map(docsFromContext(context).map((doc) => [doc.url, doc]))
  const docs = draft.docs.map((doc) => {
    const fresh = freshDocs.get(doc.url)
    if (!fresh || (!fresh.markdown && doc.markdown)) return doc
    return { ...fresh, selected: doc.selected }
  })
  const jiraAttachmentSelection = Object.fromEntries(
    attachmentIdsFromContext(context).map((id) => [id, draft.jiraAttachmentSelection[id] ?? true]),
  )
  const freshDescription = context.issue.descriptionMarkdown || ''
  const descriptionEdited = draft.descriptionDraft !== draft.descriptionBase
  return {
    ...draft,
    descriptionDraft: descriptionEdited ? draft.descriptionDraft : freshDescription,
    descriptionBase: descriptionEdited ? draft.descriptionBase : freshDescription,
    figmaUrls: [...draft.figmaUrls],
    docs,
    jiraAttachmentSelection,
    pastedImages: [...draft.pastedImages],
    repos: mergeRepoForms(draft.repos, context.suggestedRepos, context.branchType, suggestedBranchType),
  }
}

/** Số thứ tự tiếp theo cho tên ảnh dán `paste-NN.ext`, để ảnh mới không trùng tên ảnh đã khôi phục. */
export function nextPasteSeq(images: Pick<TaskPackPastedImage, 'filename'>[]): number {
  let max = images.length
  for (const img of images) {
    const match = /^paste-(\d+)\./.exec(img.filename)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return max
}
