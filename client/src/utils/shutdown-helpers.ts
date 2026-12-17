import type { ShutdownStatus } from '../types'

export function dirtyRepoIdsFromStatus(status: ShutdownStatus | null): string[] {
  if (!status) return []
  return status.repos
    .filter((repo) => repo.exists && repo.dirty)
    .map((repo) => repo.id)
}

export function countShutdownWarnings(status: ShutdownStatus | null): number {
  if (!status) return 0
  return (
    (status.dirtyRepoCount > 0 ? 1 : 0) +
    (status.unpushedRepoCount > 0 ? 1 : 0) +
    (status.logwork.complete ? 0 : 1) +
    (status.runningTimers.length > 0 ? 1 : 0) +
    ((status.pendingReminders?.length ?? 0) > 0 ? 1 : 0)
  )
}
