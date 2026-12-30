import { ApiError } from '../utils/http'

export type WorkspaceProviderKind = 'atlassian' | 'google_workspace'

export type OriginKind = 'atlassian' | 'jira' | 'confluence' | 'google_workspace' | 'local'

export type WorkspaceProviderBinding = {
  workspaceRootHash: string
  provider: WorkspaceProviderKind
  updatedAt: string
}

export type BacklogTaskItem = {
  taskId: string
  title: string
  status: string
  priorityScore: number | null
  branchPrTag: string
  acNotes: string
  docSectionRef: string
  originKind: OriginKind
}

export interface TaskBacklogProvider {
  readonly kind: WorkspaceProviderKind
  listBacklogTasks(options?: { refresh?: boolean }): Promise<BacklogTaskItem[]>
}

export interface SpecDocProvider {
  readonly kind: WorkspaceProviderKind
  fetchTaskSpecMarkdown(taskId: string, sectionRef?: string): Promise<{ title: string; markdown: string }>
}

export class CrossProviderSyncBlockedError extends ApiError {
  readonly code = 'CROSS_PROVIDER_SYNC_BLOCKED'

  constructor(detail: string) {
    super(403, 'CROSS_PROVIDER_SYNC_BLOCKED: Chặn đồng bộ chéo dữ liệu giữa Atlassian và Google Workspace.', {
      code: 'CROSS_PROVIDER_SYNC_BLOCKED',
      reason: detail,
    })
    this.name = 'CrossProviderSyncBlockedError'
  }
}

const ATLASSIAN_ORIGINS = new Set<OriginKind>(['atlassian', 'jira', 'confluence'])

/**
 * Rào chặn cứng ADR-007:
 * Tuyệt đối cấm đẩy dữ liệu từ workspace bind `atlassian` hoặc dữ liệu mang nguồn `jira` / `confluence` / `atlassian`
 * lên Google Sheets / Google Docs cá nhân.
 */
export function assertCloudSyncAllowed(
  binding: Pick<WorkspaceProviderBinding, 'provider'> | null | undefined,
  originKind?: OriginKind | null,
): void {
  const provider = binding?.provider ?? 'atlassian'
  if (provider !== 'google_workspace') {
    throw new CrossProviderSyncBlockedError(
      `Workspace hiện tại đang gắn với provider "${provider}" (chỉ cho phép khi workspace gắn rõ "google_workspace").`,
    )
  }
  if (originKind && ATLASSIAN_ORIGINS.has(originKind)) {
    throw new CrossProviderSyncBlockedError(
      `Nguồn dữ liệu mang originKind="${originKind}" thuộc Atlassian nội bộ, bị chặn đồng bộ lên Google Cloud.`,
    )
  }
}
