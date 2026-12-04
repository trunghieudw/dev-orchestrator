import type { BranchType, SuggestedRepo } from '../types'

export type RepoForm = {
  id: string
  name: string
  path: string
  selected: boolean
  branchType: BranchType
  branchName: string
  commitPrefix: string
  allowDirty: boolean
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
  return {
    id: repo.id,
    name: repo.name,
    path: repo.path,
    selected: repo.selected,
    branchType: suggestedBranchType ?? branchTypeOf(repo.branchName, fallbackType),
    branchName: suggestedBranchType ? withBranchType(repo.branchName, suggestedBranchType) : repo.branchName,
    commitPrefix: repo.commitPrefix,
    allowDirty: false,
  }
}

/**
 * Đồng bộ form repo với danh sách repo mới nhất từ server.
 * Ghép theo `id` (không theo name/path) để đổi tên hoặc đường dẫn repo trong wizard
 * vẫn giữ các trường user đã sửa: selected, branchType, branchName, commitPrefix, allowDirty.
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
    return existing ? { ...existing, name: repo.name, path: repo.path } : toRepoForm(repo, fallbackType, suggestedBranchType)
  })
}
