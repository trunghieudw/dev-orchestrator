let activeSubmissionsCount = 0

/**
 * Đếm số thao tác ghi Jira (logwork / sửa / xóa / hoàn tác / bàn giao) đang chạy.
 * Dùng cho /api/health?fast=1 và desktop auto-update để không restart server giữa chừng.
 */
export function getActiveSubmissionsCount(): number {
  return activeSubmissionsCount
}

export async function withActiveSubmission<T>(fn: () => Promise<T>): Promise<T> {
  activeSubmissionsCount += 1
  try {
    return await fn()
  } finally {
    activeSubmissionsCount = Math.max(0, activeSubmissionsCount - 1)
  }
}
