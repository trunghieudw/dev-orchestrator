import type { LeaderModeSetting } from '../config'

export const LEADER_QUERY_PERMISSIONS = [
  'MANAGE_SPRINTS_PERMISSION',
  'START_STOP_SPRINTS_PERMISSION',
  'ADMINISTER_PROJECTS',
  'ASSIGN_ISSUES',
  'EDIT_ALL_WORKLOGS',
] as const

export const LEADER_ADMIN_DETECTION_PERMISSIONS = [
  'MANAGE_SPRINTS_PERMISSION',
  'START_STOP_SPRINTS_PERMISSION',
  'ADMINISTER_PROJECTS',
] as const

export type RawJiraPermissionItem = {
  id?: string
  key?: string
  name?: string
  type?: string
  havePermission?: boolean
}

export type LeaderPermissionFlags = {
  manageSprints: boolean
  startStopSprints: boolean
  administerProjects: boolean
  assignIssues: boolean
  editAllWorklogs: boolean
  transitionIssues: boolean
}

export type LeaderCapabilitiesSource = 'jira' | 'cache' | 'unconfigured' | 'error'

export type LeaderCapabilities = {
  mode: LeaderModeSetting
  projectKey: string
  autoDetected: boolean
  effectiveEnabled: boolean
  permissions: LeaderPermissionFlags
  actions: {
    canDispatch: boolean
    canReassign: boolean
    canTransition: boolean
    canEditAllWorklogs: boolean
  }
  source: LeaderCapabilitiesSource
  checkedAt: string
  reason: string
  error: string | null
}

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,39}$/

export function normalizeProjectKey(raw: string | null | undefined): string {
  const clean = (raw ?? '').trim().toUpperCase()
  if (!clean) return ''
  if (!PROJECT_KEY_RE.test(clean)) {
    throw new Error('Mã project Jira không hợp lệ (ví dụ: ERP)')
  }
  return clean
}

export function extractProjectKeyFromIssueKey(issueKey: string | null | undefined): string {
  const clean = (issueKey ?? '').trim().toUpperCase()
  const idx = clean.indexOf('-')
  if (idx <= 0) return ''
  const candidate = clean.slice(0, idx)
  return PROJECT_KEY_RE.test(candidate) ? candidate : ''
}

export function buildMyPermissionsParams(projectKey: string): {
  projectKey: string
  permissions: string
} {
  const normalized = normalizeProjectKey(projectKey)
  if (!normalized) {
    throw new Error('Bắt buộc truyền projectKey khi kiểm tra /rest/api/2/mypermissions')
  }
  return {
    projectKey: normalized,
    permissions: LEADER_QUERY_PERMISSIONS.join(','),
  }
}

export function evaluateLeaderCapabilities(input: {
  mode: LeaderModeSetting
  projectKey: string
  rawPermissions: Record<string, RawJiraPermissionItem | undefined> | null | undefined
  source: LeaderCapabilitiesSource
  checkedAt?: string
  error?: string | null
}): LeaderCapabilities {
  const perms = input.rawPermissions ?? {}
  const manageSprints = Boolean(perms.MANAGE_SPRINTS_PERMISSION?.havePermission)
  const startStopSprints = Boolean(perms.START_STOP_SPRINTS_PERMISSION?.havePermission)
  const administerProjects = Boolean(perms.ADMINISTER_PROJECTS?.havePermission)
  const assignIssues = Boolean(perms.ASSIGN_ISSUES?.havePermission)
  const editAllWorklogs = Boolean(perms.EDIT_ALL_WORKLOGS?.havePermission)
  const transitionIssues =
    perms.TRANSITION_ISSUES !== undefined ? Boolean(perms.TRANSITION_ISSUES?.havePermission) : true

  // R-02 guard: NEVER treat ASSIGN_ISSUES or BULK_CHANGE as leader/admin capability.
  const autoDetected = manageSprints || startStopSprints || administerProjects
  const effectiveEnabled = input.mode === 'on' ? true : input.mode === 'off' ? false : autoDetected

  const grantedAdminNames = [
    manageSprints ? 'MANAGE_SPRINTS_PERMISSION' : null,
    startStopSprints ? 'START_STOP_SPRINTS_PERMISSION' : null,
    administerProjects ? 'ADMINISTER_PROJECTS' : null,
  ].filter(Boolean)

  let reason: string
  if (input.mode === 'off') {
    reason = 'Leader Mode đang tắt theo cấu hình.'
  } else if (input.mode === 'on') {
    reason =
      grantedAdminNames.length > 0
        ? `Đang bật thủ công (${grantedAdminNames.join(', ')}).`
        : 'Đang bật thủ công (override quyền Jira).'
  } else if (!input.projectKey) {
    reason = 'Chưa thiết lập Project Key để dò quyền trên Jira.'
  } else if (input.error) {
    reason = `Không dò được quyền Jira (${input.error}).`
  } else if (autoDetected) {
    reason = `Phát hiện quyền quản lý (${grantedAdminNames.join(', ')}) tại project ${input.projectKey}.`
  } else if (assignIssues) {
    reason = `Tài khoản có ASSIGN_ISSUES nhưng không có quyền Sprint/Admin tại ${input.projectKey} — giữ chế độ Dev cá nhân.`
  } else {
    reason = `Tài khoản không có quyền Sprint/Admin tại project ${input.projectKey}.`
  }

  return {
    mode: input.mode,
    projectKey: input.projectKey,
    autoDetected,
    effectiveEnabled,
    permissions: {
      manageSprints,
      startStopSprints,
      administerProjects,
      assignIssues,
      editAllWorklogs,
      transitionIssues,
    },
    actions: {
      canDispatch: assignIssues,
      canReassign: assignIssues,
      canTransition: transitionIssues,
      canEditAllWorklogs: editAllWorklogs,
    },
    source: input.source,
    checkedAt: input.checkedAt ?? new Date().toISOString(),
    reason,
    error: input.error ?? null,
  }
}
