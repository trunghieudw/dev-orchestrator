import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  GitBranch,
  GitMerge,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  Tag,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react'
import {
  abortGitOperation,
  approveReleaseManifest,
  auditStagingCommits,
  checkStagingDevelopDependency,
  completeSubtaskAction,
  createConflictBranch,
  createDualGitLabMrs,
  createGitLabMr,
  createGuardedBranch,
  createStagingConflictBranch,
  errorText,
  evaluatePreUndraftAudit,
  handoffStoryToQcAction,
  previewWorkflowAction,
  promoteToStagingAction,
  rebuildCleanBranchV2,
  replaceStagingGitLabMr,
  revertGitLabMr,
  scanGitGuardTags,
  searchAssignableUsers,
  startWorkflowTask,
  syncCherryPickDevBranch,
  undraftGitLabStagingMr,
} from '../api/client'
import type {
  AbortGitOperationResult,
  CherryPickDevResult,
  ConflictBranchResult,
  CreateDualMrsResult,
  CreateGitLabMrResult,
  DependencyCheckResult,
  GitLabRevertResult,
  GuardedBranchResult,
  PreUndraftAuditResult,
  PreflightChipAction,
  RebuildV2Result,
  ReplaceStagingMrResult,
  RepoTagScanResult,
  StagingCommitAuditResult,
  StagingConflictBranchResult,
  TaskWorkflowState,
  UndraftStagingMrResult,
  WorkflowActionDryRunPreview,
  WorkflowActionExecutionResult,
  WorkflowExecutionActionKind,
  WorklogAuthor,
} from '../types'
import { SelectDropdown } from './SelectDropdown'
import { SlidingTabs } from './SlidingTabs'
import type { ActionReviewDrawerTab } from './TaskWorkflowBar'
import {
  EMPTY_DRAWER_TRANSIENT_GIT_STATE,
  reduceDrawerTransientOnClose,
  reduceDrawerTransientOnIssueChange,
  resolvePersistedDrawerMrLinks,
  type DrawerTransientGitState,
} from '../utils/action-review-drawer-state'

type Props = {
  open: boolean
  initialTab: ActionReviewDrawerTab
  focusAction?: PreflightChipAction | null
  state: TaskWorkflowState
  parentKey?: string | null
  onClose: () => void
  onStateUpdated: (next: TaskWorkflowState) => void
  onRefreshState: () => Promise<void>
  onJiraMutated?: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

function toExecutionActionKind(
  focusAction?: PreflightChipAction | null,
  state?: TaskWorkflowState,
): WorkflowExecutionActionKind | undefined {
  if (
    focusAction === 'start_task' ||
    focusAction === 'complete_subtask' ||
    focusAction === 'complete_subtask_and_handoff_us' ||
    focusAction === 'handoff_qc' ||
    focusAction === 'create_dev_mr' ||
    focusAction === 'create_stg_mr' ||
    focusAction === 'promote_staging'
  ) {
    return focusAction
  }
  if (focusAction === 'open_gitlab_mr') {
    return state?.gitlab?.stagingMr ? 'create_stg_mr' : 'create_dev_mr'
  }
  return undefined
}

export function ActionReviewDrawer({
  open,
  initialTab,
  focusAction,
  state,
  parentKey,
  onClose,
  onStateUpdated,
  onRefreshState,
  onJiraMutated,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<ActionReviewDrawerTab>(initialTab)
  const [selectedRepoId, setSelectedRepoId] = useState<string>(() => state.repos[0]?.repoId ?? '')

  // Dry-Run Execute state (DO-070 / DO-071)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [preview, setPreview] = useState<WorkflowActionDryRunPreview | null>(null)
  const [showPassPreflight, setShowPassPreflight] = useState(false)
  const [combineParentHandoff, setCombineParentHandoff] = useState(false)
  const [createBranchOnStart, setCreateBranchOnStart] = useState(true)
  const [commentText, setCommentText] = useState('')
  const [mrUrlDraft, setMrUrlDraft] = useState('')
  const [reviewerQuery, setReviewerQuery] = useState('')
  const [reviewerUsername, setReviewerUsername] = useState('')
  const [assignableCandidates, setAssignableCandidates] = useState<WorklogAuthor[]>([])
  const [searchingReviewer, setSearchingReviewer] = useState(false)
  const [executingAction, setExecutingAction] = useState(false)
  const [execResult, setExecResult] = useState<WorkflowActionExecutionResult | null>(null)
  const [mrTitleOverride, setMrTitleOverride] = useState('')
  const [mrDescriptionOverride, setMrDescriptionOverride] = useState('')
  const [pushBranchBeforeMr, setPushBranchBeforeMr] = useState(true)
  const [createdMrResult, setCreatedMrResult] = useState<CreateGitLabMrResult | null>(null)
  const [revertingMr, setRevertingMr] = useState(false)
  const [revertResult, setRevertResult] = useState<GitLabRevertResult | null>(null)
  const [qcTagDraft, setQcTagDraft] = useState('')

  // Manifest Review state (hydrated 70% Git + 30% AI draft)
  const manifest = state.manifest
  const [localBuildPass, setLocalBuildPass] = useState<boolean>(manifest?.checklist.localBuildPass ?? false)
  const [unitTestsPass, setUnitTestsPass] = useState<boolean>(manifest?.checklist.unitTestsPass ?? false)
  const [selfTestedAc, setSelfTestedAc] = useState<boolean>(manifest?.checklist.selfTestedAc ?? false)
  const [hasMigration, setHasMigration] = useState<boolean>(manifest?.migration.hasMigration ?? false)
  const [migrationScriptsText, setMigrationScriptsText] = useState<string>(
    manifest?.migration.scripts.join('\n') ?? '',
  )
  const [migrationRollback, setMigrationRollback] = useState<string>(manifest?.migration.rollbackSteps ?? '')
  const [hasConfigChange, setHasConfigChange] = useState<boolean>(manifest?.configChange.hasConfigChange ?? false)
  const [configKeysText, setConfigKeysText] = useState<string>(manifest?.configChange.keys.join(', ') ?? '')
  const [configNote, setConfigNote] = useState<string>(manifest?.configChange.note ?? '')
  const [releaseNotesInternal, setReleaseNotesInternal] = useState<string>(manifest?.releaseNotesInternal ?? '')
  const [releaseNotesUser, setReleaseNotesUser] = useState<string>(manifest?.releaseNotesUser ?? '')
  const [rollbackPlan, setRollbackPlan] = useState<string>(manifest?.rollbackPlan ?? '')
  const [approvingManifest, setApprovingManifest] = useState(false)

  // Git Guardrails state
  const [busyGit, setBusyGit] = useState(false)
  const [transientGit, setTransientGit] = useState<DrawerTransientGitState>(EMPTY_DRAWER_TRANSIENT_GIT_STATE)
  const {
    branchResult,
    conflictResult,
    rebuildResult,
    abortResult,
    auditResult,
    tagScanResult,
    depCheckResult,
    syncDevResult,
    stagingConflictResult,
    preUndraftResult,
    dualMrsResult,
    undraftResult,
    replaceStagingResult,
  } = transientGit
  const setBranchResult = (val: GuardedBranchResult | null) =>
    setTransientGit((s) => ({ ...s, branchResult: val }))
  const setConflictResult = (val: ConflictBranchResult | null) =>
    setTransientGit((s) => ({ ...s, conflictResult: val }))
  const setRebuildResult = (val: RebuildV2Result | null) =>
    setTransientGit((s) => ({ ...s, rebuildResult: val }))
  const setAbortResult = (val: AbortGitOperationResult | null) =>
    setTransientGit((s) => ({ ...s, abortResult: val }))
  const setAuditResult = (val: StagingCommitAuditResult | null) =>
    setTransientGit((s) => ({ ...s, auditResult: val }))
  const setTagScanResult = (val: RepoTagScanResult | null) =>
    setTransientGit((s) => ({ ...s, tagScanResult: val }))
  const setDepCheckResult = (val: DependencyCheckResult | null) =>
    setTransientGit((s) => ({ ...s, depCheckResult: val }))
  const setSyncDevResult = (val: CherryPickDevResult | null) =>
    setTransientGit((s) => ({ ...s, syncDevResult: val }))
  const setStagingConflictResult = (val: StagingConflictBranchResult | null) =>
    setTransientGit((s) => ({ ...s, stagingConflictResult: val }))
  const setPreUndraftResult = (val: PreUndraftAuditResult | null) =>
    setTransientGit((s) => ({ ...s, preUndraftResult: val }))
  const setDualMrsResult = (val: CreateDualMrsResult | null) =>
    setTransientGit((s) => ({ ...s, dualMrsResult: val }))
  const setUndraftResult = (val: UndraftStagingMrResult | null) =>
    setTransientGit((s) => ({ ...s, undraftResult: val }))
  const setReplaceStagingResult = (val: ReplaceStagingMrResult | null) =>
    setTransientGit((s) => ({ ...s, replaceStagingResult: val }))
  const [dependsOnIssueKeyInput, setDependsOnIssueKeyInput] = useState<string>(manifest?.dependsOnIssueKey ?? '')
  const prevIssueKeyRef = useRef<string>(state.issueKey)
  const persistedMrLinks = useMemo(() => resolvePersistedDrawerMrLinks(state), [state])

  const loadDryRunPreview = useCallback(
    async (actionKindOverride?: WorkflowExecutionActionKind, mrUrlInput?: string, repoIdOverride?: string) => {
      setPreviewLoading(true)
      try {
        const mrList = (mrUrlInput ?? mrUrlDraft)
          .split(/\r?\n|,/)
          .map((u) => u.trim())
          .filter(Boolean)
        const resolvedKind = actionKindOverride ?? toExecutionActionKind(focusAction, state)
        const nextPreview = await previewWorkflowAction({
          issueKey: state.issueKey,
          actionKind: resolvedKind,
          repoId:
            resolvedKind === 'create_dev_mr' || resolvedKind === 'create_stg_mr'
              ? repoIdOverride ?? (selectedRepoId || state.repos[0]?.repoId)
              : undefined,
          folderKey: state.folderKey,
          mrUrls: mrList.length > 0 ? mrList : undefined,
        })
        setPreview(nextPreview)
        setCombineParentHandoff(nextPreview.defaultCombineParentHandoff)
        setCommentText(nextPreview.commentPreview)
        if (nextPreview.mrPreview) {
          setMrTitleOverride(nextPreview.mrPreview.title)
          setMrDescriptionOverride(nextPreview.mrPreview.description)
        }
        if (nextPreview.suggestedQcTag) {
          setQcTagDraft(nextPreview.suggestedQcTag)
        } else if (state.manifest?.qcTag) {
          setQcTagDraft(state.manifest.qcTag)
        }
      } catch (err) {
        onNotify(errorText(err), 'err')
      } finally {
        setPreviewLoading(false)
      }
    },
    [focusAction, mrUrlDraft, onNotify, selectedRepoId, state],
  )

  useEffect(() => {
    if (!open) {
      setTransientGit((current) => reduceDrawerTransientOnClose(current, false))
      setExecResult(null)
      setCreatedMrResult(null)
      setRevertResult(null)
      return
    }
    setTab(initialTab)
    setExecResult(null)
    setCreatedMrResult(null)
    setRevertResult(null)
    if (initialTab === 'execute') {
      void loadDryRunPreview()
    }
  }, [open, initialTab, loadDryRunPreview])

  useEffect(() => {
    if (!open || tab !== 'execute' || preview) return
    void loadDryRunPreview()
  }, [open, tab, preview, loadDryRunPreview])

  useEffect(() => {
    if (!state.repos.some((r) => r.repoId === selectedRepoId)) {
      setSelectedRepoId(state.repos[0]?.repoId ?? '')
    }
  }, [state.repos, selectedRepoId])

  useEffect(() => {
    if (!open || !state.manifest) return
    const m = state.manifest
    setLocalBuildPass(m.checklist.localBuildPass)
    setUnitTestsPass(m.checklist.unitTestsPass)
    setSelfTestedAc(m.checklist.selfTestedAc)
    setHasMigration(m.migration.hasMigration)
    setMigrationScriptsText(m.migration.scripts.join('\n'))
    setMigrationRollback(m.migration.rollbackSteps)
    setHasConfigChange(m.configChange.hasConfigChange)
    setConfigKeysText(m.configChange.keys.join(', '))
    setConfigNote(m.configChange.note)
    setReleaseNotesInternal(m.releaseNotesInternal)
    setReleaseNotesUser(m.releaseNotesUser)
    setRollbackPlan(m.rollbackPlan)
  }, [open, state.manifest])

  useEffect(() => {
    setTransientGit((current) => {
      const reset = reduceDrawerTransientOnIssueChange(current, prevIssueKeyRef.current, state.issueKey)
      return reset === current ? EMPTY_DRAWER_TRANSIENT_GIT_STATE : reset
    })
    prevIssueKeyRef.current = state.issueKey
    setExecResult(null)
    setCreatedMrResult(null)
    setRevertResult(null)
    setDependsOnIssueKeyInput(state.manifest?.dependsOnIssueKey ?? '')
  }, [state.issueKey, state.manifest?.dependsOnIssueKey])

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const activeRepo = state.repos.find((r) => r.repoId === selectedRepoId) ?? state.repos[0] ?? null

  async function handleSearchReviewer(query: string) {
    setReviewerQuery(query)
    const targetKey = preview?.parentKey && combineParentHandoff ? preview.parentKey : state.issueKey
    setSearchingReviewer(true)
    try {
      const res = await searchAssignableUsers(targetKey, query)
      setAssignableCandidates(res.users ?? [])
    } catch {
      setAssignableCandidates([])
    } finally {
      setSearchingReviewer(false)
    }
  }

  async function handleExecuteAction(retryOnly?: WorkflowActionExecutionResult) {
    if (executingAction || !preview) return
    setExecutingAction(true)
    try {
      const completedStepIds = retryOnly
        ? retryOnly.steps.filter((s) => s.status === 'done' || s.status === 'skipped').map((s) => s.id)
        : []

      if (preview.actionKind === 'create_dev_mr' || preview.actionKind === 'create_stg_mr') {
        const targetRepoId = preview.mrPreview?.repoId || activeRepo?.repoId || state.repos[0]?.repoId || ''
        const mrRes = await createGitLabMr({
          issueKey: state.issueKey,
          repoId: targetRepoId,
          targetKind: preview.actionKind === 'create_stg_mr' ? 'staging' : 'develop',
          sourceBranch: preview.mrPreview?.sourceBranch,
          targetBranch: preview.mrPreview?.targetBranch,
          titleOverride: mrTitleOverride.trim() || undefined,
          descriptionOverride: mrDescriptionOverride.trim() || undefined,
          pushBranch: pushBranchBeforeMr,
          folderKey: state.folderKey,
        })
        setCreatedMrResult(mrRes)
        onNotify(
          `${mrRes.created ? 'Đã tạo' : 'Đã tìm thấy'} MR !${mrRes.mr.iid} (${mrRes.mr.sourceBranch} → ${mrRes.mr.targetBranch})`,
          'ok',
        )
        await onRefreshState()
        return
      }

      let res: WorkflowActionExecutionResult
      if (preview.actionKind === 'promote_staging') {
        const tagToUse = qcTagDraft.trim() || preview.suggestedQcTag || ''
        if (!tagToUse) {
          onNotify('Vui lòng nhập Tag QC (vd: qc-v1.4.3)', 'err')
          return
        }
        res = await promoteToStagingAction({
          issueKey: state.issueKey,
          tagName: tagToUse,
          repoIds: state.repos.filter((r) => r.exists).map((r) => r.repoId),
          mrUrls: state.gitlab?.stagingMr?.webUrl ? [state.gitlab.stagingMr.webUrl] : undefined,
          commentOverride: commentText,
          folderKey: state.folderKey,
          skipStepIds: completedStepIds,
        })
      } else if (preview.actionKind === 'start_task') {
        res = await startWorkflowTask({
          issueKey: state.issueKey,
          createBranches: createBranchOnStart,
          repoIds: state.repos.map((r) => r.repoId),
          isHotfix: state.isHotfix,
        })
      } else if (preview.entityKind === 'subtask') {
        res = await completeSubtaskAction({
          issueKey: state.issueKey,
          folderKey: state.folderKey,
          alsoHandoffParentStory: combineParentHandoff,
          commentOverride: commentText,
          reviewerUsername: reviewerUsername.trim() || undefined,
          skipStepIds: completedStepIds,
        })
      } else {
        res = await handoffStoryToQcAction({
          issueKey: state.issueKey,
          folderKey: state.folderKey,
          commentOverride: commentText,
          reviewerUsername: reviewerUsername.trim() || undefined,
          skipStepIds: completedStepIds,
        })
      }

      setExecResult(res)
      if (res.ok) {
        onNotify(`Đã thực thi hoàn tất quy trình cho ${state.issueKey}`, 'ok')
      } else if (res.partialSuccess) {
        onNotify('Một phần bước đã xong, còn bước lỗi có thể bấm "Thử lại bước lỗi"', 'err')
      } else {
        onNotify('Thực thi chưa thành công — kiểm tra chi tiết bên dưới', 'err')
      }
      if (res.steps.some((s) => s.status === 'done')) {
        onJiraMutated?.()
      }
      await onRefreshState()
      if (res.ok) {
        await loadDryRunPreview()
      }
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setExecutingAction(false)
    }
  }

  async function handleApproveManifest() {
    if (approvingManifest) return
    setApprovingManifest(true)
    try {
      const scripts = migrationScriptsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
      const keys = configKeysText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const res = await approveReleaseManifest(state.issueKey, {
        parentKey: parentKey ?? manifest?.parentKey ?? null,
        folderKey: state.folderKey,
        checklist: { localBuildPass, unitTestsPass, selfTestedAc },
        services: manifest?.services ?? [],
        dependencyOrder: manifest?.dependencyOrder ?? state.repos.map((r) => r.repoId),
        migration: {
          hasMigration,
          scripts,
          rollbackSteps: migrationRollback,
        },
        configChange: {
          hasConfigChange,
          keys,
          note: configNote,
        },
        releaseNotesInternal,
        releaseNotesUser,
        rollbackPlan,
        rollbackTag: manifest?.rollbackTag ?? activeRepo?.tagScan.previousStableProdTag ?? null,
        qcTag: manifest?.qcTag ?? activeRepo?.tagScan.latestQcTag ?? null,
      })
      onStateUpdated(res.state)
      onNotify(`Đã xác nhận Manifest và xuất ${res.manifest.exportedPath ?? 'deployment-manifest.json'}`, 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setApprovingManifest(false)
    }
  }

  async function runCreateBranch() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await createGuardedBranch({
        repoId: activeRepo.repoId,
        branchName: activeRepo.expectedBranch,
        isHotfix: activeRepo.isHotfix,
        fetch: true,
      })
      setBranchResult(res)
      await onRefreshState()
      onNotify(res.message, res.status === 'created' || res.status === 'checked_out' ? 'ok' : 'err')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runConflictBranch() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await createConflictBranch({
        repoId: activeRepo.repoId,
        sourceBranch: activeRepo.currentBranch ?? activeRepo.expectedBranch,
        fetch: true,
      })
      setConflictResult(res)
      await onRefreshState()
      onNotify(res.message, res.status === 'error' || res.status === 'dirty' ? 'err' : 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runRebuildV2() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await rebuildCleanBranchV2({
        repoId: activeRepo.repoId,
        sourceBranch: activeRepo.currentBranch ?? activeRepo.expectedBranch,
        fetch: true,
      })
      setRebuildResult(res)
      await onRefreshState()
      onNotify(res.message, res.status === 'rebuilt_clean' ? 'ok' : 'err')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runAbortGit() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await abortGitOperation(activeRepo.repoId)
      setAbortResult(res)
      await onRefreshState()
      onNotify(res.message, res.status === 'error' ? 'err' : 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runAuditStaging() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await auditStagingCommits({
        repoId: activeRepo.repoId,
        branchName: activeRepo.currentBranch ?? activeRepo.expectedBranch,
        expectedIssueKey: state.issueKey,
      })
      setAuditResult(res)
      onNotify(res.clean ? 'Dải commit Staging sạch' : 'Có cảnh báo trong dải commit Staging', res.clean ? 'ok' : 'err')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runCheckDependency() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await checkStagingDevelopDependency({
        repoId: activeRepo.repoId,
        fetch: true,
      })
      setDepCheckResult(res)
      onNotify(
        res.hasDivergence
          ? `Phát hiện ${res.changedFiles.length} file lệch giữa ${res.stagingRef} và ${res.developRef}`
          : 'Không có lệch giữa Staging và Develop',
        res.hasDivergence ? 'err' : 'ok',
      )
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runSyncDevBranch() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await syncCherryPickDevBranch({
        repoId: activeRepo.repoId,
        sourceBranch: activeRepo.currentBranch ?? activeRepo.expectedBranch,
        fetch: true,
      })
      setSyncDevResult(res)
      await onRefreshState()
      onNotify(
        res.status === 'conflict'
          ? `Conflict khi cherry-pick sang ${res.devBranch}`
          : res.status === 'up_to_date'
            ? `Nhánh ${res.devBranch} đã đồng bộ mới nhất`
            : `Đã cherry-pick ${res.appliedCommits.length} commit sang ${res.devBranch}`,
        res.status === 'conflict' || res.status === 'error' || res.status === 'dirty' ? 'err' : 'ok',
      )
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runCreateStagingConflictBranch() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await createStagingConflictBranch({
        repoId: activeRepo.repoId,
        sourceBranch: activeRepo.currentBranch ?? activeRepo.expectedBranch,
        fetch: true,
      })
      setStagingConflictResult(res)
      await onRefreshState()
      onNotify(
        res.status === 'conflict'
          ? `Nhánh ${res.stagingConflictBranch} đang có conflict — mở IDE xử lý hoặc Abort`
          : `Đã tạo nhánh ${res.stagingConflictBranch}`,
        res.status === 'created' ? 'ok' : 'err',
      )
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runPreUndraftAudit() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await evaluatePreUndraftAudit({
        repoId: activeRepo.repoId,
        branchName: activeRepo.currentBranch ?? activeRepo.expectedBranch,
        expectedIssueKey: state.issueKey,
        fetch: true,
      })
      setPreUndraftResult(res)
      onNotify(
        res.readyToUndraft ? 'Checklist Pre-Undraft Mục 4 đạt!' : 'Checklist Mục 4 có mục cần kiểm tra',
        res.readyToUndraft ? 'ok' : 'err',
      )
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runCreateDualMrs() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await createDualGitLabMrs({
        issueKey: state.issueKey,
        repoId: activeRepo.repoId,
        sourceBranch: activeRepo.currentBranch ?? activeRepo.expectedBranch,
        dependsOnIssueKey: dependsOnIssueKeyInput.trim() || null,
      })
      setDualMrsResult(res)
      await onRefreshState()
      onJiraMutated?.()
      onNotify(`Đã mở MR develop (!${res.devMr.iid}) & Draft MR staging (!${res.stagingMr.iid})`, 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runUndraftStagingMr() {
    const latestStagingMr =
      replaceStagingResult?.newMr ??
      persistedMrLinks.stagingMr ??
      dualMrsResult?.stagingMr
    if (!activeRepo || !latestStagingMr || busyGit) return
    setBusyGit(true)
    try {
      const res = await undraftGitLabStagingMr({
        issueKey: state.issueKey,
        repoId: activeRepo.repoId,
        mrIid: latestStagingMr.iid,
        sourceBranch: latestStagingMr.sourceBranch,
        currentTitle: latestStagingMr.title,
      })
      setUndraftResult(res)
      setPreUndraftResult(res.audit)
      await onRefreshState()
      onNotify(`Đã Bỏ Draft MR !${res.mr.iid} thành công`, 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runReplaceStagingMr() {
    if (!activeRepo || busyGit) return
    const branch =
      stagingConflictResult?.stagingConflictBranch ||
      (activeRepo.currentBranch?.endsWith('-staging')
        ? activeRepo.currentBranch
        : `${activeRepo.expectedBranch}-staging`)
    const oldMrIid = persistedMrLinks.stagingMr?.iid ?? dualMrsResult?.stagingMr.iid
    setBusyGit(true)
    try {
      const res = await replaceStagingGitLabMr({
        issueKey: state.issueKey,
        repoId: activeRepo.repoId,
        stagingConflictBranch: branch,
        oldMrIid,
      })
      setReplaceStagingResult(res)
      await onRefreshState()
      onJiraMutated?.()
      onNotify(`Đã mở Draft MR mới !${res.newMr.iid} từ ${branch}`, 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function runScanTags() {
    if (!activeRepo || busyGit) return
    setBusyGit(true)
    try {
      const res = await scanGitGuardTags({ repoId: activeRepo.repoId, fetch: true })
      setTagScanResult(res as RepoTagScanResult)
      await onRefreshState()
      onNotify(
        `QC tag: ${res.latestQcTag ?? '—'} · Prod tag: ${res.previousStableProdTag ?? '—'}`,
        'ok',
      )
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyGit(false)
    }
  }

  async function handleRevertMr(mrIid: number, targetBranch: string) {
    if (revertingMr || !activeRepo) return
    setRevertingMr(true)
    try {
      const res = await revertGitLabMr({
        repoId: activeRepo.repoId,
        mrIid,
        targetBranch,
      })
      setRevertResult(res)
      onNotify(`Đã tạo Revert MR !${res.mrIid} cho !${mrIid}`, 'ok')
      await onRefreshState()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setRevertingMr(false)
    }
  }

  const passChecks = preview?.preflightChecks.filter((c) => c.severity === 'pass') ?? []
  const alertChecks = preview?.preflightChecks.filter((c) => c.severity !== 'pass') ?? []
  const retryableFailures = execResult?.steps.some((s) => s.status === 'failed' && s.retryable) ?? false
  const isMrAction = preview?.actionKind === 'create_dev_mr' || preview?.actionKind === 'create_stg_mr'
  const isPromoteAction = preview?.actionKind === 'promote_staging'
  const activeGitLabMr = state.gitlab?.stagingMr || state.gitlab?.developMr || createdMrResult?.mr || null
  const showsCommentSection =
    preview &&
    (preview.actionKind === 'handoff_qc' ||
      preview.actionKind === 'promote_staging' ||
      (preview.actionKind === 'complete_subtask_and_handoff_us' && combineParentHandoff) ||
      (preview.actionKind === 'complete_subtask' && combineParentHandoff))

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Action Review Drawer ${state.issueKey}`}
      className="fixed inset-0 z-[135] flex justify-end bg-black/45"
      onClick={onClose}
    >
      <div
        className="panel-enter flex h-full w-full max-w-[740px] flex-col border-l border-[#E4E4E7] bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-[14.5px] font-semibold text-[#111111] dark:text-zinc-100">
                Action Review — {state.issueKey}
              </h3>
              {manifest?.approvedByUser ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                  <CheckCircle2 size={11} />
                  Đã duyệt Manifest
                </span>
              ) : manifest?.aiDraftUsed ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                  AI Draft sẵn sàng
                </span>
              ) : null}
            </div>
            <p className="mt-0.5 truncate text-[11.5px] text-[#71717A] dark:text-zinc-400">
              {state.entityKind === 'subtask' ? 'Sub-task Flow (To Do → In Progress → Done)' : 'User Story Flow (In Progress → In Review → On Staging → Ready for Prod → Done)'}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <SlidingTabs
              variant="pill"
              value={tab}
              ariaLabel="Chuyển tab Action Review Drawer"
              onChange={(next) => {
                const nextTab = next as ActionReviewDrawerTab
                setTab(nextTab)
                if (nextTab === 'execute' && !preview) {
                  void loadDryRunPreview()
                }
              }}
              options={[
                { id: 'execute', label: 'Thực thi (Dry-Run)' },
                { id: 'manifest', label: 'Manifest Draft' },
                { id: 'git', label: 'Git Guardrails' },
              ]}
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng Drawer"
              className="icon-btn icon-btn-sm"
            >
              <X size={16} strokeWidth={1.6} />
            </button>
          </div>
        </header>

        {/* Body */}
        <div className="scroll-stable min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {tab === 'execute' ? (
            <div className="space-y-4">
              {state.gitlab && !state.gitlab.configured ? (
                <div className="rounded-[10px] border border-amber-200 bg-amber-50/80 px-3 py-2 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                  Kết nối GitLab PAT trong <strong>Cài đặt → Quy trình Enterprise</strong> để tạo MR 5.6, đọc CI Pipeline và gắn Tag QC tự động.
                </div>
              ) : activeGitLabMr ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-2 text-[12px] dark:border-zinc-800 dark:bg-zinc-900/60">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-[#111111] dark:text-zinc-100">
                      <GitMerge size={13.5} />
                      <span>
                        MR !{activeGitLabMr.iid} ({activeGitLabMr.state})
                      </span>
                      <span className="font-mono text-[11px] text-[#52525B] dark:text-zinc-400">
                        {activeGitLabMr.sourceBranch} → {activeGitLabMr.targetBranch}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#71717A] dark:text-zinc-400">
                      Pipeline: {activeGitLabMr.pipeline?.status ?? 'none'} · Approvals: {activeGitLabMr.approvalsCount}/{activeGitLabMr.approvalsRequired} · Discussions: {activeGitLabMr.unresolvedDiscussionsCount}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <a
                      href={activeGitLabMr.webUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-xs btn-soft"
                    >
                      Mở trên GitLab
                    </a>
                    {activeGitLabMr.state === 'merged' && activeRepo ? (
                      <button
                        type="button"
                        disabled={revertingMr}
                        onClick={() => void handleRevertMr(activeGitLabMr.iid, activeGitLabMr.targetBranch)}
                        className="btn btn-xs border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
                      >
                        {revertingMr ? 'Đang tạo Revert...' : 'Revert MR'}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {revertResult ? (
                <div className="rounded-[10px] border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-[12px] text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
                  Đã tạo Revert MR !{revertResult.mrIid} ({revertResult.branchName}):{' '}
                  <a href={revertResult.webUrl} target="_blank" rel="noreferrer" className="font-mono underline">
                    {revertResult.webUrl}
                  </a>
                </div>
              ) : null}

              {previewLoading && !preview ? (
                <div className="flex items-center gap-2 rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] p-4 text-[12.5px] text-[#52525B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                  <Loader2 size={15} className="animate-spin" />
                  <span>Đang dựng Preflight Checks &amp; Dry-Run Preview...</span>
                </div>
              ) : null}

              {preview ? (
                <>
                  {/* Tầng 1: Preflight Checks (Silent Guardrails) */}
                  <section className="space-y-2 rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] p-3 dark:border-zinc-800 dark:bg-zinc-900/60">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                        1. Preflight Checks (Silent Guardrails)
                      </span>
                      <button
                        type="button"
                        onClick={() => void loadDryRunPreview(preview.actionKind)}
                        disabled={previewLoading}
                        className="btn btn-xs btn-ghost inline-flex items-center gap-1"
                      >
                        <RefreshCw size={11.5} className={previewLoading ? 'animate-spin' : ''} />
                        <span>Kiểm tra lại</span>
                      </button>
                    </div>

                    {alertChecks.length === 0 ? (
                      <button
                        type="button"
                        onClick={() => setShowPassPreflight((v) => !v)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[12px] font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                      >
                        <CheckCircle2 size={13.5} />
                        <span>Tất cả điều kiện đạt ({passChecks.length}/{passChecks.length})</span>
                        {showPassPreflight ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      </button>
                    ) : (
                      <div className="space-y-2">
                        {passChecks.length > 0 ? (
                          <button
                            type="button"
                            onClick={() => setShowPassPreflight((v) => !v)}
                            className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
                          >
                            <Check size={11} />
                            <span>{passChecks.length} chốt đã đạt</span>
                            {showPassPreflight ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                          </button>
                        ) : null}

                        {alertChecks.map((check) => (
                          <div
                            key={check.id}
                            className={
                              check.severity === 'fail'
                                ? 'rounded-[10px] border border-rose-200 bg-rose-50 p-2.5 text-[12px] text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200'
                                : 'rounded-[10px] border border-amber-200 bg-amber-50 p-2.5 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                            }
                          >
                            <div className="flex items-center gap-1.5 font-semibold">
                              <ShieldAlert size={14} />
                              <span>{check.label}</span>
                            </div>
                            <p className="mt-0.5 text-[11.5px] opacity-90">{check.message}</p>
                            {check.id === 'subtask_gate' && preview.subtaskGate && preview.subtaskGate.remainingSubtasks.length > 0 ? (
                              <ul className="mt-1.5 list-disc pl-5 font-mono text-[11px]">
                                {preview.subtaskGate.remainingSubtasks.map((s) => (
                                  <li key={s.key}>
                                    {s.key} ({s.status || 'Open'}) — {s.summary}
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    )}

                    {showPassPreflight && passChecks.length > 0 ? (
                      <ul className="space-y-1 pt-1 text-[11.5px] text-[#52525B] dark:text-zinc-300">
                        {passChecks.map((check) => (
                          <li key={check.id} className="flex items-center gap-1.5">
                            <Check size={12} className="text-emerald-600" />
                            <span>
                              <strong>{check.label}:</strong> {check.message}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </section>

                  {/* Tầng 2: Dry-Run Preview */}
                  <section className="space-y-3 rounded-[12px] border border-[#E4E4E7] p-3 dark:border-zinc-800">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                        2. Dry-Run Preview (Chuỗi cập nhật Jira)
                      </span>
                      {preview.canCombineParentHandoff ? (
                        <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] font-medium text-[#111111] dark:text-zinc-100">
                          <input
                            type="checkbox"
                            checked={combineParentHandoff}
                            onChange={(e) => {
                              const nextVal = e.target.checked
                              setCombineParentHandoff(nextVal)
                              void loadDryRunPreview(
                                nextVal ? 'complete_subtask_and_handoff_us' : 'complete_subtask',
                              )
                            }}
                            className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                          />
                          <span>Gộp luôn bàn giao US cha ({preview.parentKey}) + Comment 6.4</span>
                        </label>
                      ) : null}
                    </div>

                    <div className="space-y-1.5">
                      {preview.jiraTransitions.map((tr) => (
                        <div
                          key={`${tr.issueKey}-${tr.toStatus}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#EBEBEB] bg-[#FAFAFA] px-3 py-2 text-[12px] dark:border-zinc-800 dark:bg-zinc-900"
                        >
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-[#EAEAEA] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#111111] dark:bg-zinc-800 dark:text-zinc-100">
                              {tr.issueKey}
                            </span>
                            <span className="text-[11px] text-[#71717A] dark:text-zinc-400">{tr.entityLabel}</span>
                          </div>
                          <div className="flex items-center gap-1.5 font-mono text-[11.5px]">
                            <span className="text-[#52525B] dark:text-zinc-400">{tr.fromStatus}</span>
                            <ArrowRight size={12} className="text-[#71717A]" />
                            <span className="font-semibold text-[#111111] dark:text-zinc-100">{tr.toStatus}</span>
                            {tr.willSkip ? (
                              <span className="ml-1 rounded bg-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">
                                SKIP
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>

                    {preview.actionKind === 'start_task' ? (
                      <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[#27272A] dark:text-zinc-200">
                        <input
                          type="checkbox"
                          checked={createBranchOnStart}
                          onChange={(e) => setCreateBranchOnStart(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                        />
                        <span>Tạo nhánh Git sạch song song theo Workflow Policy</span>
                      </label>
                    ) : null}

                    {isMrAction && preview.mrPreview ? (
                      <div className="space-y-3 border-t border-[#EBEBEB] pt-3 dark:border-zinc-800">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#111111] dark:text-zinc-100">
                            <GitMerge size={14} />
                            <span>
                              Merge Request chuẩn Mục 5.6 ({preview.mrPreview.sourceBranch} → {preview.mrPreview.targetBranch})
                            </span>
                          </span>
                          {state.repos.length > 1 ? (
                            <div className="w-[210px]">
                              <SelectDropdown
                                value={preview.mrPreview.repoId}
                                ariaLabel="Chọn repo tạo MR"
                                options={state.repos.map((r) => ({ value: r.repoId, label: r.repoName }))}
                                onChange={(nextRepoId) => {
                                  setSelectedRepoId(nextRepoId)
                                  void loadDryRunPreview(preview.actionKind, mrUrlDraft, nextRepoId)
                                }}
                              />
                            </div>
                          ) : null}
                        </div>

                        <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[#27272A] dark:text-zinc-200">
                          <input
                            type="checkbox"
                            checked={pushBranchBeforeMr}
                            onChange={(e) => setPushBranchBeforeMr(e.target.checked)}
                            className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                          />
                          <span>Tự động git push nhánh lên origin trước khi tạo MR</span>
                        </label>

                        <label className="block space-y-1 text-[11.5px]">
                          <span className="font-medium text-[#52525B] dark:text-zinc-400">Tiêu đề MR</span>
                          <input
                            value={mrTitleOverride}
                            onChange={(e) => setMrTitleOverride(e.target.value)}
                            className="field font-mono text-[12px]"
                          />
                        </label>

                        <label className="block space-y-1 text-[11.5px]">
                          <span className="font-medium text-[#52525B] dark:text-zinc-400">
                            Nội dung MR chuẩn Mục 5.6 (Đã lọc Secret Guard)
                          </span>
                          <textarea
                            rows={10}
                            value={mrDescriptionOverride}
                            onChange={(e) => setMrDescriptionOverride(e.target.value)}
                            className="field min-h-[190px] font-mono text-[11.5px] leading-relaxed"
                          />
                        </label>
                      </div>
                    ) : null}

                    {isPromoteAction ? (
                      <div className="space-y-2 border-t border-[#EBEBEB] pt-3 dark:border-zinc-800">
                        <label className="block space-y-1 text-[11.5px]">
                          <span className="inline-flex items-center gap-1 font-medium text-[#52525B] dark:text-zinc-400">
                            <Tag size={12.5} />
                            <span>Tag QC gắn lên Staging (pattern: {state.gitlab?.preStagingGate ? 'qc-vX.Y.Z' : 'qc-v*'})</span>
                          </span>
                          <input
                            value={qcTagDraft}
                            onChange={(e) => setQcTagDraft(e.target.value)}
                            placeholder="qc-v1.4.3"
                            className="field max-w-[260px] font-mono text-[12px]"
                          />
                        </label>
                      </div>
                    ) : null}

                    {showsCommentSection ? (
                      <div className="space-y-3 border-t border-[#EBEBEB] pt-3 dark:border-zinc-800">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#111111] dark:text-zinc-100">
                            <ShieldCheck size={14} className="text-emerald-600" />
                            <span>Comment QC chuẩn Mục 6.4 (Đã lọc Secret Guard)</span>
                          </span>
                          {preview.commentRedactedCount > 0 ? (
                            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                              Đã che {preview.commentRedactedCount} chuỗi nhạy cảm
                            </span>
                          ) : null}
                        </div>

                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <label className="space-y-1 text-[11.5px]">
                            <span className="font-medium text-[#52525B] dark:text-zinc-400">
                              Link MR tham chiếu (tùy chọn — Phase 3 tự điền)
                            </span>
                            <div className="flex gap-1.5">
                              <input
                                value={mrUrlDraft}
                                onChange={(e) => setMrUrlDraft(e.target.value)}
                                placeholder="https://gitlab.example.com/group/repo/-/merge_requests/12"
                                className="field h-8 font-mono text-[11px]"
                              />
                              <button
                                type="button"
                                onClick={() => void loadDryRunPreview(preview.actionKind, mrUrlDraft)}
                                className="btn btn-xs btn-soft shrink-0"
                              >
                                Chèn MR
                              </button>
                            </div>
                          </label>

                          <div className="space-y-1 text-[11.5px]">
                            <span className="flex items-center gap-1 font-medium text-[#52525B] dark:text-zinc-400">
                              <UserCheck size={12.5} />
                              <span>Người kiểm (Reviewer / QA — tùy chọn)</span>
                            </span>
                            <div className="flex gap-1.5">
                              <input
                                value={reviewerUsername}
                                onChange={(e) => setReviewerUsername(e.target.value)}
                                placeholder="username (vd: qa.minh)"
                                className="field h-8 font-mono text-[11.5px]"
                              />
                              <button
                                type="button"
                                onClick={() => void handleSearchReviewer(reviewerQuery || reviewerUsername)}
                                disabled={searchingReviewer}
                                className="btn btn-xs btn-soft shrink-0"
                              >
                                {searchingReviewer ? '...' : 'Tìm QA'}
                              </button>
                            </div>
                            {assignableCandidates.length > 0 ? (
                              <div className="flex flex-wrap gap-1 pt-1">
                                {assignableCandidates.slice(0, 6).map((u) => {
                                  const id = u.name || u.key || u.displayName || ''
                                  return (
                                    <button
                                      key={id}
                                      type="button"
                                      onClick={() => {
                                        setReviewerUsername(id)
                                        setAssignableCandidates([])
                                      }}
                                      className="rounded-full border border-[#E4E4E7] bg-[#FAFAFA] px-2 py-0.5 text-[10.5px] text-[#27272A] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                                    >
                                      {u.displayName} ({u.name || u.key})
                                    </button>
                                  )
                                })}
                              </div>
                            ) : null}
                          </div>
                        </div>

                        <textarea
                          rows={10}
                          value={commentText}
                          onChange={(e) => setCommentText(e.target.value)}
                          className="field min-h-[190px] font-mono text-[11.5px] leading-relaxed"
                        />
                      </div>
                    ) : null}
                  </section>

                  {/* Tầng 3: Kết quả thực thi & Partial Success */}
                  {createdMrResult ? (
                    <section className="space-y-1.5 rounded-[12px] border border-emerald-200 bg-emerald-50/70 p-3 text-[12px] dark:border-emerald-900/60 dark:bg-emerald-950/30">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#111111] dark:text-zinc-100">
                          {createdMrResult.created ? 'Đã tạo' : 'Đã tìm thấy'} Merge Request !{createdMrResult.mr.iid}
                        </span>
                        <a
                          href={createdMrResult.mr.webUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-[11.5px] font-medium text-emerald-700 underline dark:text-emerald-300"
                        >
                          {createdMrResult.mr.webUrl}
                        </a>
                      </div>
                      <div className="font-mono text-[11px] text-[#52525B] dark:text-zinc-300">
                        {createdMrResult.mr.sourceBranch} → {createdMrResult.mr.targetBranch} · State: {createdMrResult.mr.state} · Pipeline: {createdMrResult.mr.pipeline?.status ?? 'none'}
                      </div>
                      {createdMrResult.warnings.length > 0 ? (
                        <ul className="list-disc pl-5 text-[11px] text-amber-800 dark:text-amber-300">
                          {createdMrResult.warnings.map((w) => (
                            <li key={w}>{w}</li>
                          ))}
                        </ul>
                      ) : null}
                    </section>
                  ) : null}

                  {execResult ? (
                    <section
                      className={`space-y-2 rounded-[12px] border p-3 text-[12px] ${
                        execResult.ok
                          ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/30'
                          : execResult.partialSuccess
                            ? 'border-amber-200 bg-amber-50/80 dark:border-amber-900/60 dark:bg-amber-950/30'
                            : 'border-rose-200 bg-rose-50/80 dark:border-rose-900/60 dark:bg-rose-950/30'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#111111] dark:text-zinc-100">
                          3. Kết quả thực thi{' '}
                          {execResult.ok
                            ? '(Hoàn tất)'
                            : execResult.partialSuccess
                              ? '(Partial Success — giữ bước đã xong)'
                              : '(Thất bại)'}
                        </span>
                        {retryableFailures ? (
                          <button
                            type="button"
                            disabled={executingAction}
                            onClick={() => void handleExecuteAction(execResult)}
                            className="btn btn-xs bg-amber-600 text-white hover:bg-amber-700"
                          >
                            Thử lại bước lỗi
                          </button>
                        ) : null}
                      </div>

                      <ul className="space-y-1.5">
                        {execResult.steps.map((step) => (
                          <li
                            key={step.id}
                            className="flex items-start justify-between gap-2 rounded-[8px] border border-black/5 bg-white/80 px-2.5 py-1.5 dark:border-white/10 dark:bg-zinc-900/80"
                          >
                            <div className="flex items-start gap-2">
                              {step.status === 'done' ? (
                                <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-600" />
                              ) : step.status === 'skipped' ? (
                                <SkipForward size={14} className="mt-0.5 shrink-0 text-zinc-500" />
                              ) : (
                                <XCircle size={14} className="mt-0.5 shrink-0 text-rose-600" />
                              )}
                              <div>
                                <div className="font-medium text-[#111111] dark:text-zinc-100">{step.label}</div>
                                {step.detail ? (
                                  <div className="text-[11px] text-[#52525B] dark:text-zinc-400">{step.detail}</div>
                                ) : null}
                                {step.error ? (
                                  <div className="text-[11px] text-rose-700 dark:text-rose-300">{step.error}</div>
                                ) : null}
                              </div>
                            </div>
                            <span className="shrink-0 font-mono text-[10.5px] uppercase text-[#71717A]">
                              {step.status}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : tab === 'manifest' ? (
            <div className="space-y-4">
              {manifest?.aiDraftWarnings && manifest.aiDraftWarnings.length > 0 ? (
                <div className="rounded-[10px] border border-amber-200 bg-amber-50 p-3 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  {manifest.aiDraftWarnings.map((w) => (
                    <p key={w}>{w}</p>
                  ))}
                </div>
              ) : null}

              {/* Auto-detected Git Services */}
              <section className="space-y-2 rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] p-3 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-semibold text-[#111111] dark:text-zinc-100">
                    Service ảnh hưởng (70% tự đọc từ Git thực tế)
                  </span>
                  <span className="font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                    QC: {manifest?.qcTag ?? '—'} · Rollback: {manifest?.rollbackTag ?? '—'}
                  </span>
                </div>
                {manifest?.services && manifest.services.length > 0 ? (
                  <div className="space-y-1.5">
                    {manifest.services.map((svc) => (
                      <div
                        key={svc.repoId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#EBEBEB] bg-white px-2.5 py-1.5 text-[11.5px] dark:border-zinc-800 dark:bg-zinc-950"
                      >
                        <div>
                          <span className="font-semibold text-[#111111] dark:text-zinc-100">
                            {svc.repoName || svc.repoId}
                          </span>
                          <span className="ml-2 font-mono text-[#71717A] dark:text-zinc-400">
                            {svc.branch ?? '—'}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-[#52525B] dark:text-zinc-400">
                          {svc.headCommitSha ? svc.headCommitSha.slice(0, 7) : 'no-sha'} · {svc.changedFilesCount ?? 0} files
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[12px] text-[#71717A] dark:text-zinc-400">
                    Chưa phát hiện commit/nhánh thay đổi trên repo cục bộ.
                  </p>
                )}
              </section>

              {/* Checklist */}
              <section className="space-y-2 rounded-[12px] border border-[#E4E4E7] p-3 dark:border-zinc-800">
                <h4 className="text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                  Checklist trước khi đẩy Develop / Staging
                </h4>
                <div className="flex flex-wrap gap-4 text-[12px] text-[#27272A] dark:text-zinc-200">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={localBuildPass}
                      onChange={(e) => setLocalBuildPass(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                    />
                    <span>Build local PASS</span>
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={unitTestsPass}
                      onChange={(e) => setUnitTestsPass(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                    />
                    <span>Unit tests PASS</span>
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={selfTestedAc}
                      onChange={(e) => setSelfTestedAc(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                    />
                    <span>Đã tự test AC &amp; edge cases</span>
                  </label>
                </div>
              </section>

              {/* Migration & Config */}
              <section className="space-y-3 rounded-[12px] border border-[#E4E4E7] p-3 dark:border-zinc-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                    <input
                      type="checkbox"
                      checked={hasMigration}
                      onChange={(e) => setHasMigration(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                    />
                    <span>Có thay đổi Database / Migration Script</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-[12px] text-[#3F3F46] dark:text-zinc-300">
                    <input
                      type="checkbox"
                      checked={hasConfigChange}
                      onChange={(e) => setHasConfigChange(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                    />
                    <span>Có đổi Env / Feature Flag</span>
                  </label>
                </div>

                {hasMigration ? (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <label className="space-y-1 text-[12px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Đường dẫn Migration (mỗi dòng 1 file)</span>
                      <textarea
                        rows={2}
                        value={migrationScriptsText}
                        onChange={(e) => setMigrationScriptsText(e.target.value)}
                        className="field min-h-[58px] font-mono text-[11.5px]"
                      />
                    </label>
                    <label className="space-y-1 text-[12px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Bước Rollback DB</span>
                      <textarea
                        rows={2}
                        value={migrationRollback}
                        onChange={(e) => setMigrationRollback(e.target.value)}
                        placeholder="SQL hoặc quy trình hoàn tác DB..."
                        className="field min-h-[58px] font-mono text-[11.5px]"
                      />
                    </label>
                  </div>
                ) : null}

                {hasConfigChange ? (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <label className="space-y-1 text-[12px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Danh sách Key Env (không điền mật khẩu)</span>
                      <input
                        value={configKeysText}
                        onChange={(e) => setConfigKeysText(e.target.value)}
                        placeholder="FEATURE_NEW_CHECKOUT, TIMEOUT_MS"
                        className="field font-mono text-[11.5px]"
                      />
                    </label>
                    <label className="space-y-1 text-[12px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Ghi chú cho DevOps</span>
                      <input
                        value={configNote}
                        onChange={(e) => setConfigNote(e.target.value)}
                        className="field text-[12px]"
                      />
                    </label>
                  </div>
                ) : null}
              </section>

              {/* Release Notes & Rollback Plan */}
              <section className="space-y-2.5 rounded-[12px] border border-[#E4E4E7] p-3 dark:border-zinc-800">
                <label className="block space-y-1 text-[12px]">
                  <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Release Notes (Nội bộ / DevOps)</span>
                  <textarea
                    rows={2}
                    value={releaseNotesInternal}
                    onChange={(e) => setReleaseNotesInternal(e.target.value)}
                    placeholder="Tóm tắt thay đổi kỹ thuật, endpoint, dependency deploy..."
                    className="field min-h-[60px] text-[12px]"
                  />
                </label>
                <label className="block space-y-1 text-[12px]">
                  <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Release Notes (End-User / PM)</span>
                  <textarea
                    rows={2}
                    value={releaseNotesUser}
                    onChange={(e) => setReleaseNotesUser(e.target.value)}
                    placeholder="Mô tả ngắn gọn giá trị nghiệp vụ (nếu cần)..."
                    className="field min-h-[54px] text-[12px]"
                  />
                </label>
                <label className="block space-y-1 text-[12px]">
                  <span className="font-medium text-[#3F3F46] dark:text-zinc-300">
                    Rollback Plan {hasMigration ? '(Bắt buộc theo Policy)' : ''}
                  </span>
                  <textarea
                    rows={2}
                    value={rollbackPlan}
                    onChange={(e) => setRollbackPlan(e.target.value)}
                    placeholder="Các bước revert/redeploy tag an toàn nếu Production gặp sự cố..."
                    className="field min-h-[60px] text-[12px]"
                  />
                </label>
              </section>
            </div>
          ) : (
            <div className="space-y-4">
              {state.repos.length > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] p-3 dark:border-zinc-800 dark:bg-zinc-900/60">
                  <div className="min-w-[200px] flex-1 space-y-1 text-[12px]">
                    <span className="block font-medium text-[#52525B] dark:text-zinc-400">Repo đang thao tác</span>
                    <SelectDropdown
                      value={activeRepo?.repoId ?? ''}
                      onChange={setSelectedRepoId}
                      options={state.repos.map((r) => ({
                        value: r.repoId,
                        label: `${r.repoName} (${r.currentBranch ?? 'no-branch'})`,
                      }))}
                    />
                  </div>
                  {activeRepo ? (
                    <div className="text-right font-mono text-[11px] text-[#52525B] dark:text-zinc-400">
                      <div>Nhánh chuẩn: {activeRepo.expectedBranch}</div>
                      <div>
                        QC: {activeRepo.tagScan.latestQcTag ?? '—'} · Prod: {activeRepo.tagScan.previousStableProdTag ?? '—'}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="text-[12px] text-[#71717A] dark:text-zinc-400">Chưa có repo nào được chọn cho task này.</p>
              )}

              {activeRepo ? (
                <>
                  {activeRepo.inProgress ? (
                    <div className="space-y-2 rounded-[12px] border border-rose-200 bg-rose-50 p-3 text-[12px] text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                      <div className="flex items-center gap-2 font-semibold">
                        <AlertTriangle size={15} />
                        <span>Đang dừng {activeRepo.inProgress} ({activeRepo.conflictedFiles.length} file conflict)</span>
                      </div>
                      <ul className="list-disc pl-5 font-mono text-[11px]">
                        {activeRepo.conflictedFiles.map((file) => (
                          <li key={file}>{file}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {activeRepo.contamination && !activeRepo.contamination.clean ? (
                    <div className="space-y-1.5 rounded-[12px] border border-amber-200 bg-amber-50 p-3 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                      <div className="flex items-center gap-2 font-semibold">
                        <ShieldAlert size={15} />
                        <span>Nhánh có dấu hiệu nhiễm {state.policySummary.developBranch}</span>
                      </div>
                      <ul className="list-disc pl-5 font-mono text-[11px]">
                        {activeRepo.contamination.suspiciousCommits.map((c) => (
                          <li key={c.sha}>
                            {c.sha.slice(0, 7)} — {c.subject}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {/* Guarded Git Action Cards */}
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <button
                      type="button"
                      disabled={busyGit}
                      onClick={() => void runCreateBranch()}
                      className={`rounded-[12px] border p-3 text-left transition-colors ${
                        focusAction === 'create_guarded_branch'
                          ? 'border-[#111111] bg-[#F4F4F5] dark:border-zinc-400 dark:bg-zinc-900'
                          : 'border-[#E4E4E7] hover:bg-[#FAFAFA] dark:border-zinc-800 dark:hover:bg-zinc-900/60'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                        <GitBranch size={14.5} />
                        <span>Tạo nhánh chuẩn từ {activeRepo.isHotfix ? 'Prod tag' : state.policySummary.stagingBranch}</span>
                      </div>
                      <p className="mt-1 text-[11.5px] text-[#71717A] dark:text-zinc-400">
                        Fetch tags, kiểm tra sạch và tạo <code className="font-mono">{activeRepo.expectedBranch}</code>.
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={busyGit}
                      onClick={() => void runConflictBranch()}
                      className={`rounded-[12px] border p-3 text-left transition-colors ${
                        focusAction === 'create_conflict_branch'
                          ? 'border-[#111111] bg-[#F4F4F5] dark:border-zinc-400 dark:bg-zinc-900'
                          : 'border-[#E4E4E7] hover:bg-[#FAFAFA] dark:border-zinc-800 dark:hover:bg-zinc-900/60'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                        <GitMerge size={14.5} />
                        <span>Xử lý Conflict an toàn (-develop)</span>
                      </div>
                      <p className="mt-1 text-[11.5px] text-[#71717A] dark:text-zinc-400">
                        Tách nhánh phụ hậu tố -develop để merge {state.policySummary.developBranch}, giữ nhánh gốc sạch.
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={busyGit}
                      onClick={() => void runRebuildV2()}
                      className={`rounded-[12px] border p-3 text-left transition-colors ${
                        focusAction === 'rebuild_v2'
                          ? 'border-amber-600 bg-amber-50/70 dark:border-amber-700 dark:bg-amber-950/30'
                          : 'border-[#E4E4E7] hover:bg-[#FAFAFA] dark:border-zinc-800 dark:hover:bg-zinc-900/60'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                        <RefreshCw size={14.5} />
                        <span>Dựng lại nhánh sạch (-v2)</span>
                      </div>
                      <p className="mt-1 text-[11.5px] text-[#71717A] dark:text-zinc-400">
                        Tách -v2 từ {state.policySummary.stagingBranch} và cherry-pick commit riêng, dừng nếu conflict để sửa IDE.
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={busyGit}
                      onClick={() => void runAuditStaging()}
                      className={`rounded-[12px] border p-3 text-left transition-colors ${
                        focusAction === 'audit_staging'
                          ? 'border-[#111111] bg-[#F4F4F5] dark:border-zinc-400 dark:bg-zinc-900'
                          : 'border-[#E4E4E7] hover:bg-[#FAFAFA] dark:border-zinc-800 dark:hover:bg-zinc-900/60'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                        <FileCheck2 size={14.5} />
                        <span>Audit dải commit trước Staging</span>
                      </div>
                      <p className="mt-1 text-[11.5px] text-[#71717A] dark:text-zinc-400">
                        Quét merge commit lạ, prefix commit và tuổi commit so với {state.policySummary.stagingBranch}.
                      </p>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyGit}
                      onClick={() => void runScanTags()}
                      className="btn btn-xs btn-soft inline-flex items-center gap-1"
                    >
                      <Tag size={12.5} />
                      <span>Quét QC / Prod Tags (git fetch --tags)</span>
                    </button>
                    {activeRepo.inProgress ||
                    conflictResult?.status === 'conflict_ready_for_ide' ||
                    rebuildResult?.status === 'conflict_ready_for_ide' ||
                    syncDevResult?.status === 'conflict' ||
                    stagingConflictResult?.status === 'conflict' ? (
                      <button
                        type="button"
                        disabled={busyGit}
                        onClick={() => void runAbortGit()}
                        className="btn btn-xs bg-rose-700 text-white hover:bg-rose-800"
                      >
                        Abort Merge / Cherry-pick
                      </button>
                    ) : null}
                  </div>

                  {/* Diverged Develop Flow: Dependency Check, Cherry-Pick -dev, Dual MR & Pre-Undraft Audit */}
                  <div className="rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] p-3 space-y-2.5 dark:border-zinc-800 dark:bg-zinc-900/70">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold text-[#111111] dark:text-zinc-100">
                        Luồng Cherry-pick (-dev) &amp; Draft Staging MR
                      </span>
                      <input
                        value={dependsOnIssueKeyInput}
                        onChange={(e) => setDependsOnIssueKeyInput(e.target.value.toUpperCase())}
                        placeholder="Phụ thuộc: KEY-123 (nếu có)"
                        className="field !h-7 !w-44 font-mono text-[11px]"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={busyGit}
                        onClick={() => void runCheckDependency()}
                        className={`btn btn-xs ${focusAction === 'check_dependency' ? 'btn-primary' : 'btn-soft'}`}
                      >
                        1. Kiểm phụ thuộc (STG vs DEV)
                      </button>
                      <button
                        type="button"
                        disabled={busyGit}
                        onClick={() => void runSyncDevBranch()}
                        className={`btn btn-xs ${focusAction === 'sync_dev_branch' ? 'btn-primary' : 'btn-soft'}`}
                      >
                        2. Tạo / Sync -dev (Cherry-pick)
                      </button>
                      <button
                        type="button"
                        disabled={busyGit}
                        onClick={() => void runCreateDualMrs()}
                        className={`btn btn-xs ${focusAction === 'create_dual_mrs' ? 'btn-primary ring-2 ring-[#111111]/20 dark:ring-zinc-400/30' : 'btn-primary'}`}
                      >
                        3. Mở 2 MR (-dev + Draft STG)
                      </button>
                      <button
                        type="button"
                        disabled={busyGit}
                        onClick={() => void runPreUndraftAudit()}
                        className="btn btn-xs btn-soft"
                      >
                        4. Kiểm Mục 4 (Pre-Undraft)
                      </button>
                      {(replaceStagingResult?.newMr.draft || state.gitlab?.stagingMr?.draft || manifest?.stagingMr?.isDraft || dualMrsResult?.stagingMr.draft) ? (
                        <button
                          type="button"
                          disabled={busyGit}
                          onClick={() => void runUndraftStagingMr()}
                          className={`btn btn-xs bg-emerald-700 text-white hover:bg-emerald-800 ${focusAction === 'undraft_staging_mr' ? 'ring-2 ring-emerald-500/40' : ''}`}
                        >
                          Bỏ Draft MR Staging
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={busyGit}
                        onClick={() => void runCreateStagingConflictBranch()}
                        className={`btn btn-xs ${focusAction === 'create_staging_conflict_branch' ? 'btn-soft ring-1 ring-[#111111]' : 'btn-ghost'}`}
                      >
                        Gỡ conflict (-staging)
                      </button>
                      {(stagingConflictResult?.status === 'created' || activeRepo.currentBranch?.endsWith('-staging')) ? (
                        <button
                          type="button"
                          disabled={busyGit}
                          onClick={() => void runReplaceStagingMr()}
                          className={`btn btn-xs ${focusAction === 'replace_staging_mr' ? 'btn-primary' : 'btn-soft'}`}
                        >
                          Đổi MR sang -staging
                        </button>
                      ) : null}
                    </div>

                    {depCheckResult ? (
                      <div className="rounded-lg border border-[#E4E4E7] bg-white p-2 text-[11.5px] dark:border-zinc-800 dark:bg-zinc-950">
                        <div className="font-semibold">
                          {depCheckResult.hasDivergence
                            ? `Có ${depCheckResult.changedFiles.length} file khác biệt giữa ${depCheckResult.stagingRef} và ${depCheckResult.developRef}`
                            : `Sạch — ${depCheckResult.stagingRef} khớp ${depCheckResult.developRef}`}
                        </div>
                        {depCheckResult.developOnlyCommits.slice(0, 4).map((c) => (
                          <div key={c.sha} className="font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                            • {c.sha} {c.subject}
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {syncDevResult ? (
                      <div className="rounded-lg border border-[#E4E4E7] bg-white p-2 text-[11.5px] dark:border-zinc-800 dark:bg-zinc-950">
                        <div className="font-semibold">
                          Sync {syncDevResult.devBranch}: {syncDevResult.status} (đã chép {syncDevResult.appliedCommits.length}, bỏ qua {syncDevResult.skippedCommits.length})
                        </div>
                        {syncDevResult.conflictedFiles.length > 0 ? (
                          <div className="text-rose-700 dark:text-rose-300">
                            Conflict: {syncDevResult.conflictedFiles.join(', ')}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {preUndraftResult ? (
                      <div className="rounded-lg border border-[#E4E4E7] bg-white p-2 text-[11.5px] dark:border-zinc-800 dark:bg-zinc-950 space-y-1">
                        <div className="font-semibold">
                          Pre-Undraft ({preUndraftResult.activeBranch}): {preUndraftResult.readyToUndraft ? 'ĐẠT MỤC 4' : 'CHƯA ĐẠT'}
                        </div>
                        <div className="text-[11px] text-[#71717A] dark:text-zinc-400">
                          4a (develop): {preUndraftResult.developCommits.length} · 4b (staging): {preUndraftResult.stagingPendingCommits.length} · 4c (diff vs develop): {preUndraftResult.stagingVsDevelopDiffs.length} file
                        </div>
                        {preUndraftResult.blockingReasons.map((r, i) => (
                          <div key={i} className="text-rose-700 dark:text-rose-300">• {r}</div>
                        ))}
                        {preUndraftResult.stackReminders.map((r, i) => (
                          <div key={i} className="text-amber-700 dark:text-amber-300">• {r}</div>
                        ))}
                      </div>
                    ) : null}

                    {(persistedMrLinks.developMr || persistedMrLinks.stagingMr) && !dualMrsResult && !replaceStagingResult ? (
                      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#E4E4E7] bg-white px-2.5 py-1.5 text-[11.5px] dark:border-zinc-800 dark:bg-zinc-950">
                        {persistedMrLinks.developMr ? (
                          <a
                            href={persistedMrLinks.developMr.webUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-[#111111] underline hover:opacity-80 dark:text-zinc-100"
                          >
                            MR develop !{persistedMrLinks.developMr.iid}
                          </a>
                        ) : null}
                        {persistedMrLinks.stagingMr ? (
                          <a
                            href={persistedMrLinks.stagingMr.webUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-[#111111] underline hover:opacity-80 dark:text-zinc-100"
                          >
                            {persistedMrLinks.stagingMr.draft ? 'Draft ' : ''}MR staging !{persistedMrLinks.stagingMr.iid} ({persistedMrLinks.stagingMr.sourceBranch})
                          </a>
                        ) : null}
                      </div>
                    ) : null}

                    {dualMrsResult ? (
                      <div className="rounded-lg border border-emerald-300 bg-emerald-50/70 p-2 text-[11.5px] dark:border-emerald-800 dark:bg-emerald-950/30">
                        MR develop: !{dualMrsResult.devMr.iid} · Draft MR staging: !{dualMrsResult.stagingMr.iid}
                      </div>
                    ) : null}
                    {undraftResult ? (
                      <div className="rounded-lg border border-emerald-300 bg-emerald-50/70 p-2 text-[11.5px] dark:border-emerald-800 dark:bg-emerald-950/30">
                        Đã bỏ Draft MR !{undraftResult.mr.iid}: {undraftResult.mr.title}
                      </div>
                    ) : null}
                    {replaceStagingResult ? (
                      <div className="rounded-lg border border-emerald-300 bg-emerald-50/70 p-2 text-[11.5px] dark:border-emerald-800 dark:bg-emerald-950/30">
                        MR mới từ -staging: !{replaceStagingResult.newMr.iid}{replaceStagingResult.closedOldMr ? ` (đã đóng !${replaceStagingResult.closedOldMr.iid})` : ''}
                      </div>
                    ) : null}
                  </div>

                  {branchResult ? (
                    <div className="rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] p-2.5 text-[12px] dark:border-zinc-800 dark:bg-zinc-900">
                      <div className="font-semibold text-[#111111] dark:text-zinc-100">{branchResult.message}</div>
                      {branchResult.baseRef ? (
                        <div className="mt-0.5 font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                          Base: {branchResult.baseRef} · Head: {branchResult.headSha?.slice(0, 7) ?? '—'}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {conflictResult ? (
                    <div className="rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] p-2.5 text-[12px] dark:border-zinc-800 dark:bg-zinc-900">
                      <div className="font-semibold text-[#111111] dark:text-zinc-100">{conflictResult.message}</div>
                      {conflictResult.conflictedFiles.length > 0 ? (
                        <ul className="mt-1 list-disc pl-5 font-mono text-[11px] text-rose-700 dark:text-rose-300">
                          {conflictResult.conflictedFiles.map((f) => (
                            <li key={f}>{f}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}

                  {rebuildResult ? (
                    <div className="rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] p-2.5 text-[12px] dark:border-zinc-800 dark:bg-zinc-900">
                      <div className="font-semibold text-[#111111] dark:text-zinc-100">{rebuildResult.message}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                        Applied: {rebuildResult.appliedCommits.length} · Pending: {rebuildResult.pendingCommits.length}
                      </div>
                    </div>
                  ) : null}

                  {abortResult ? (
                    <div className="rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] p-2.5 text-[12px] dark:border-zinc-800 dark:bg-zinc-900">
                      {abortResult.message}
                    </div>
                  ) : null}

                  {tagScanResult ? (
                    <div className="rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] p-2.5 font-mono text-[11.5px] dark:border-zinc-800 dark:bg-zinc-900">
                      Latest QC: {tagScanResult.latestQcTag ?? '—'} · Previous Prod: {tagScanResult.previousStableProdTag ?? '—'}
                    </div>
                  ) : null}

                  {auditResult ? (
                    <div className="space-y-1.5 rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] p-2.5 text-[12px] dark:border-zinc-800 dark:bg-zinc-900">
                      <div className="font-semibold text-[#111111] dark:text-zinc-100">
                        Audit Staging ({auditResult.commits.length} commit): {auditResult.clean ? 'SẠCH' : 'CẦN RÀ LẠI'}
                      </div>
                      {auditResult.warnings.map((w) => (
                        <p key={w} className="text-[11.5px] text-amber-700 dark:text-amber-300">
                          • {w}
                        </p>
                      ))}
                      {auditResult.commits.length > 0 ? (
                        <ul className="space-y-1 font-mono text-[11px]">
                          {auditResult.commits.slice(0, 10).map((c) => (
                            <li key={c.sha} className="flex items-start justify-between gap-2">
                              <span className="truncate">
                                {c.shortSha} {c.subject}
                              </span>
                              <span className={c.warnings.length ? 'text-amber-600' : 'text-emerald-600'}>
                                {c.warnings.length ? c.warnings[0] : 'OK'}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
          <span className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
            {tab === 'execute'
              ? 'Mọi thao tác Jira đều bọc active-submission & đồng bộ Live Sync.'
              : tab === 'manifest'
                ? 'Lưu tại data/release-manifests.json & xuất 1 chiều qua Secret Guard.'
                : 'Lệnh Git chạy shell:false · Conflict dừng an toàn để sửa trên IDE.'}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn btn-sm btn-soft">
              Đóng
            </button>
            {tab === 'execute' ? (
              retryableFailures ? (
                <button
                  type="button"
                  disabled={executingAction}
                  onClick={() => void handleExecuteAction(execResult ?? undefined)}
                  className="btn btn-sm bg-amber-600 text-white hover:bg-amber-700"
                >
                  {executingAction ? 'Đang thử lại...' : 'Thử lại bước lỗi'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={executingAction || previewLoading || !preview || !preview.canExecute}
                  onClick={() => void handleExecuteAction()}
                  className="btn btn-sm btn-primary inline-flex items-center gap-1.5"
                >
                  <Play size={13} />
                  <span>{executingAction ? 'Đang thực thi...' : 'Thực thi ngay'}</span>
                </button>
              )
            ) : tab === 'manifest' ? (
              <button
                type="button"
                disabled={approvingManifest}
                onClick={() => void handleApproveManifest()}
                className="btn btn-sm btn-primary"
              >
                {approvingManifest ? 'Đang duyệt...' : 'Duyệt & Xuất Manifest'}
              </button>
            ) : null}
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
