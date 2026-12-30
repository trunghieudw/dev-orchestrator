import type {
  AbortGitOperationResult,
  CherryPickDevResult,
  ConflictBranchResult,
  CreateDualMrsResult,
  DependencyCheckResult,
  GuardedBranchResult,
  PreUndraftAuditResult,
  RebuildV2Result,
  ReplaceStagingMrResult,
  RepoTagScanResult,
  StagingCommitAuditResult,
  StagingConflictBranchResult,
  UndraftStagingMrResult,
} from '../types'

export type DrawerTransientGitState = {
  branchResult: GuardedBranchResult | null
  conflictResult: ConflictBranchResult | null
  rebuildResult: RebuildV2Result | null
  abortResult: AbortGitOperationResult | null
  auditResult: StagingCommitAuditResult | null
  tagScanResult: RepoTagScanResult | null
  depCheckResult: DependencyCheckResult | null
  syncDevResult: CherryPickDevResult | null
  stagingConflictResult: StagingConflictBranchResult | null
  preUndraftResult: PreUndraftAuditResult | null
  dualMrsResult: CreateDualMrsResult | null
  undraftResult: UndraftStagingMrResult | null
  replaceStagingResult: ReplaceStagingMrResult | null
}

export const EMPTY_DRAWER_TRANSIENT_GIT_STATE: DrawerTransientGitState = {
  branchResult: null,
  conflictResult: null,
  rebuildResult: null,
  abortResult: null,
  auditResult: null,
  tagScanResult: null,
  depCheckResult: null,
  syncDevResult: null,
  stagingConflictResult: null,
  preUndraftResult: null,
  dualMrsResult: null,
  undraftResult: null,
  replaceStagingResult: null,
}

export function reduceDrawerTransientOnClose(
  _current: DrawerTransientGitState,
  open: boolean,
): DrawerTransientGitState {
  if (!open) return EMPTY_DRAWER_TRANSIENT_GIT_STATE
  return _current
}

export function reduceDrawerTransientOnIssueChange(
  current: DrawerTransientGitState,
  prevIssueKey: string,
  nextIssueKey: string,
): DrawerTransientGitState {
  if (prevIssueKey.trim().toUpperCase() !== nextIssueKey.trim().toUpperCase()) {
    return EMPTY_DRAWER_TRANSIENT_GIT_STATE
  }
  return current
}

export type PersistedDrawerMrLink = {
  iid: number
  webUrl: string
  sourceBranch: string
  targetBranch: string
  draft: boolean
  title?: string
  state?: string
}

export type PersistedMrLookupSource = {
  gitlab?: {
    developMr?: {
      iid: number
      webUrl: string
      sourceBranch: string
      targetBranch: string
      draft?: boolean
      title?: string
      state?: string
    } | null
    stagingMr?: {
      iid: number
      webUrl: string
      sourceBranch: string
      targetBranch: string
      draft?: boolean
      title?: string
      state?: string
    } | null
  } | null
  manifest?: {
    devMr?: {
      iid: number
      webUrl: string
      sourceBranch: string
      targetBranch: string
    } | null
    stagingMr?: {
      iid: number
      webUrl: string
      sourceBranch: string
      targetBranch: string
      isDraft: boolean
    } | null
  } | null
}

export function resolvePersistedDrawerMrLinks(
  state: PersistedMrLookupSource,
): {
  developMr: PersistedDrawerMrLink | null
  stagingMr: PersistedDrawerMrLink | null
} {
  const liveDev = state.gitlab?.developMr
  const manifestDev = state.manifest?.devMr
  const developMr: PersistedDrawerMrLink | null = liveDev
    ? {
        iid: liveDev.iid,
        webUrl: liveDev.webUrl,
        sourceBranch: liveDev.sourceBranch,
        targetBranch: liveDev.targetBranch,
        draft: Boolean(liveDev.draft),
        title: liveDev.title,
        state: liveDev.state,
      }
    : manifestDev
      ? {
          iid: manifestDev.iid,
          webUrl: manifestDev.webUrl,
          sourceBranch: manifestDev.sourceBranch,
          targetBranch: manifestDev.targetBranch,
          draft: false,
        }
      : null

  const liveStg = state.gitlab?.stagingMr
  const manifestStg = state.manifest?.stagingMr
  const stagingMr: PersistedDrawerMrLink | null = liveStg
    ? {
        iid: liveStg.iid,
        webUrl: liveStg.webUrl,
        sourceBranch: liveStg.sourceBranch,
        targetBranch: liveStg.targetBranch,
        draft: Boolean(liveStg.draft),
        title: liveStg.title,
        state: liveStg.state,
      }
    : manifestStg
      ? {
          iid: manifestStg.iid,
          webUrl: manifestStg.webUrl,
          sourceBranch: manifestStg.sourceBranch,
          targetBranch: manifestStg.targetBranch,
          draft: Boolean(manifestStg.isDraft),
        }
      : null

  return { developMr, stagingMr }
}
