/**
 * Tên nhánh gốc (base ref) mà người dùng nhập, ví dụ `origin/develop` hoặc `origin/release/2026.12`.
 * Chỉ cho phép ký tự an toàn và chặn dạng có thể bị git hiểu thành option (`-x`) hoặc range (`a..b`),
 * vì giá trị này được truyền thẳng vào `git checkout -b <branch> <base>` và `git rev-list`.
 */
export const BASE_REF_MAX_LENGTH = 160

const BASE_REF_RE = /^[A-Za-z0-9._/-]+$/

export function isValidBaseRef(value: string): boolean {
  if (value.length === 0 || value.length > BASE_REF_MAX_LENGTH) return false
  if (!BASE_REF_RE.test(value)) return false
  if (value.startsWith('-') || value.startsWith('/') || value.startsWith('.')) return false
  if (value.endsWith('/') || value.endsWith('.') || value.endsWith('.lock')) return false
  if (value.includes('..') || value.includes('//') || value.includes('/.')) return false
  return true
}

export const BASE_REF_ERROR = 'Nhánh gốc không hợp lệ (vd: origin/develop, origin/staging)'

/** Nhánh gốc của một repo: giá trị riêng của repo nếu có, ngược lại dùng nhánh gốc chung của workspace. */
export function resolveRepoBaseBranch(repo: { baseBranch?: string | null }, defaultBaseBranch: string): string {
  const own = repo.baseBranch?.trim()
  return own || defaultBaseBranch.trim()
}

const COMMON_BASE_NAMES = ['develop', 'development', 'dev', 'staging', 'main', 'master']

/**
 * Chuẩn hoá output `git for-each-ref --format=%(refname:short) refs/remotes/<remote>`:
 * bỏ con trỏ HEAD, bỏ ref không hợp lệ, khử trùng lặp, đưa các nhánh gốc phổ biến lên đầu.
 */
export function parseRemoteBranchList(stdout: string, remote = 'origin', limit = 200): string[] {
  const seen = new Set<string>()
  const refs: string[] = []
  for (const raw of stdout.split(/\r?\n/)) {
    const ref = raw.trim()
    if (!ref || ref === remote || ref === `${remote}/HEAD` || !ref.startsWith(`${remote}/`)) continue
    if (!isValidBaseRef(ref) || seen.has(ref)) continue
    seen.add(ref)
    refs.push(ref)
  }
  const rank = (ref: string) => {
    const index = COMMON_BASE_NAMES.indexOf(ref.slice(remote.length + 1))
    return index === -1 ? COMMON_BASE_NAMES.length : index
  }
  // Array.prototype.sort ổn định: nhánh không phổ biến giữ thứ tự từ git (mới cập nhật trước).
  return refs.sort((a, b) => rank(a) - rank(b)).slice(0, limit)
}
