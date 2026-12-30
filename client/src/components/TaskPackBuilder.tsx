import { DevNotesIcon } from './DevNotesIcon'
import {
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  ExternalLink,
  FileText,
  GitFork,
  ImagePlus,
  ListChecks,
  ListTree,
  Loader2,
  Maximize2,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
  ZoomIn,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  abortGitOperation,
  appendNoteToTaskPack,
  createBranches,
  createGuardedBranch,
  errorText,
  generateBatchTaskPacks,
  generateTaskPack,
  getRelatedAiTasks,
  getTaskHandover,
  getTaskPackVerificationReport,
  getTaskWorkflowState,
  previewConfluence,
  rebuildTaskGraph,
  type GenerateBody,
} from '../api/client'
import { ActionReviewDrawer } from './ActionReviewDrawer'
import { TaskWorkflowBar, type ActionReviewDrawerTab } from './TaskWorkflowBar'
import { useNotesContext } from '../contexts/NotesContext'
import type {
  BatchPackResult,
  BranchResult,
  BranchType,
  HandoverFileResponse,
  HealthRepo,
  PreflightChipAction,
  PromptProfile,
  RelatedTasksResponse,
  TaskAttachment,
  TaskContext,
  TaskWorkflowState,
  VerificationReportSummary,
} from '../types'
import { jiraStatusTone } from '../semantic'
import { SelectDropdown } from './SelectDropdown'
import { SlidingTabs } from './SlidingTabs'
import { toSafeHttpUrl, toSafeImageSrc } from '../utils/safe-url'
import {
  applyBranchPreset,
  baseBranchOptions,
  branchTypeOf,
  buildBranchPresets,
  extractAcceptanceCriteriaFromText,
  isBugLikeIssueClient,
  isValidBaseRef,
  latchExpandedRepos,
  mergeRepoForms,
  repoRowKey,
  repoRowStatus,
  repoRuntimeCompleteness,
  updateRepoFormAt,
  withBranchType,
  type RepoForm,
} from '../utils/repo-form'

const PROMPT_PROFILE_STORAGE_KEY = 'orchestrator-taskpack-prompt-profile'

function readStoredPromptProfile(): PromptProfile {
  try {
    const raw = localStorage.getItem(PROMPT_PROFILE_STORAGE_KEY)
    if (raw === 'light' || raw === 'standard' || raw === 'strict') return raw
    return 'standard'
  } catch {
    return 'standard'
  }
}

function storePromptProfile(profile: PromptProfile) {
  try {
    localStorage.setItem(PROMPT_PROFILE_STORAGE_KEY, profile)
  } catch {
    // Bỏ qua nếu storage bị chặn
  }
}
import {
  clearDraft,
  isPristineDraft,
  loadDraft,
  mergeDraftOntoContext,
  nextPasteSeq,
  pristineDraft,
  saveDraft,
  type TaskPackDoc,
  type TaskPackDraft,
  type TaskPackPastedImage,
} from '../utils/taskpack-draft'
import { ConfirmModal } from './ConfirmModal'
import { StatusBadge } from './StatusBadge'

type Doc = TaskPackDoc

type PastedImageItem = TaskPackPastedImage

type SelectableJiraAttachment = TaskAttachment & {
  selected: boolean
  fromParent?: boolean
}

type LightboxItem = {
  id: string
  title: string
  subtitle: string
  src: string
}

type Props = {
  context: TaskContext
  loading: boolean
  healthRepos: HealthRepo[]
  tasksRoot: string
  suggestedBranchType?: BranchType | null
  exportToken: number
  consumeExport: (token: number) => boolean
  onExportSettled: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onGitResult: (payload: { specPath: string | null; kickoffPath: string | null; kickoff: string; results: BranchResult[] }) => void
  onCopy: (text: string, successMessage?: string) => void
  onJiraMutated?: () => void
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function extFromMime(mimeType: string): string {
  const clean = mimeType.toLowerCase()
  if (clean.includes('jpeg') || clean.includes('jpg')) return 'jpg'
  if (clean.includes('webp')) return 'webp'
  if (clean.includes('gif')) return 'gif'
  if (clean.includes('bmp')) return 'bmp'
  if (clean.includes('svg')) return 'svg'
  return 'png'
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Không đọc được dữ liệu ảnh'))
    }
    reader.onerror = () => reject(new Error('Lỗi đọc file hình ảnh'))
    reader.readAsDataURL(file)
  })
}

function buildInitialAttachments(context: TaskContext, selection?: Record<string, boolean>): SelectableJiraAttachment[] {
  const seen = new Set<string>()
  const list: SelectableJiraAttachment[] = []
  for (const att of context.issue.attachments ?? []) {
    if (seen.has(att.id)) continue
    seen.add(att.id)
    list.push({ ...att, selected: selection?.[att.id] ?? true, fromParent: false })
  }
  for (const att of context.parent?.attachments ?? []) {
    if (seen.has(att.id)) continue
    seen.add(att.id)
    list.push({ ...att, selected: selection?.[att.id] ?? true, fromParent: true })
  }
  return list
}

/** Lightweight readable preview for Jira Description markdown with clickable inline images & links. */
function DescriptionReadableView({
  markdown,
  onZoomImage,
}: {
  markdown: string
  onZoomImage: (src: string, alt: string) => void
}) {
  const trimmed = markdown.trim()
  if (!trimmed) {
    return (
      <p className="text-[12.5px] italic text-[#71717A]">
        Issue này chưa có mô tả trên Jira — bấm “Chỉnh sửa” để bổ sung hoặc dán hình ảnh ở mục Ghi chú bổ sung bên dưới.
      </p>
    )
  }

  const blocks = trimmed.split(/\n{2,}/)
  return (
    <div className="space-y-2.5 text-[13px] leading-relaxed text-[#111111]">
      {blocks.map((block, idx) => {
        const clean = block.trim()
        if (!clean) return null

        if (clean.startsWith('```') && clean.endsWith('```')) {
          const inner = clean.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, '')
          return (
            <pre
              key={idx}
              className="overflow-x-auto rounded-[8px] border border-[#EBEBEB] bg-[#FAFAFA] p-2.5 font-mono text-[11.5px] leading-5 text-[#27272A]"
            >
              {inner}
            </pre>
          )
        }

        const headingMatch = /^(#{1,4})\s+(.+)$/.exec(clean)
        if (headingMatch && !clean.includes('\n')) {
          return (
            <h3 key={idx} className="pt-1 text-[13.5px] font-semibold text-[#111111]">
              {headingMatch[2]}
            </h3>
          )
        }

        // Check for standalone markdown image `![alt](url)`
        const imgMatches = [...clean.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)]
        if (imgMatches.length > 0) {
          const textWithoutImgs = clean.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '').trim()
          const safeImgs = imgMatches
            .map((m) => ({ alt: m[1] || 'Jira image', src: toSafeImageSrc(m[2]) }))
            .filter((img): img is { alt: string; src: string } => Boolean(img.src))
          if (safeImgs.length === 0 && !textWithoutImgs) return null
          return (
            <div key={idx} className="space-y-2">
              {textWithoutImgs ? <p className="whitespace-pre-wrap break-words text-[#27272A]">{textWithoutImgs}</p> : null}
              {safeImgs.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {safeImgs.map((img, mIdx) => (
                    <button
                      key={`${img.src}-${mIdx}`}
                      type="button"
                      onClick={() => onZoomImage(img.src, img.alt)}
                      className="group relative overflow-hidden rounded-[10px] border border-[#EBEBEB] bg-[#FAFAFA]"
                      title="Bấm để phóng to kiểm tra ảnh"
                    >
                      <img src={img.src} alt={img.alt} className="max-h-44 max-w-[260px] object-contain" loading="lazy" />
                      <span className="absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10.5px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100">
                        <Maximize2 size={10} strokeWidth={1.5} />
                        Phóng to
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )
        }

        return (
          <p key={idx} className="whitespace-pre-wrap break-words text-[#27272A]">
            {clean}
          </p>
        )
      })}
    </div>
  )
}

export function TaskPackBuilder({
  context,
  loading,
  healthRepos,
  tasksRoot,
  suggestedBranchType = null,
  exportToken,
  consumeExport,
  onExportSettled,
  onNotify,
  onGitResult,
  onCopy,
  onJiraMutated,
}: Props) {
  const issueKey = context.issue.key
  // Khôi phục bản nháp của task này (nếu có) khi đổi task làm component mount lại.
  const [initial] = useState(() => {
    const saved = loadDraft(context.issue.key)
    return saved
      ? { restored: true, draft: mergeDraftOntoContext(saved, context, suggestedBranchType) }
      : { restored: false, draft: pristineDraft(context, suggestedBranchType) }
  })
  const [draftRestored, setDraftRestored] = useState(initial.restored)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [descriptionDraft, setDescriptionDraft] = useState(initial.draft.descriptionDraft)
  const [descriptionBase, setDescriptionBase] = useState(initial.draft.descriptionBase)
  const [descMode, setDescMode] = useState<'view' | 'edit'>('view')
  const [descCollapsed, setDescCollapsed] = useState(false)
  const [parentDescOpen, setParentDescOpen] = useState(false)

  const [jiraAttachments, setJiraAttachments] = useState<SelectableJiraAttachment[]>(() =>
    buildInitialAttachments(context, initial.draft.jiraAttachmentSelection),
  )
  const [pastedImages, setPastedImages] = useState<PastedImageItem[]>(initial.draft.pastedImages)
  const [dragActive, setDragActive] = useState(false)
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const [lightboxActualSize, setLightboxActualSize] = useState(false)
  const [adHocLightbox, setAdHocLightbox] = useState<LightboxItem | null>(null)

  const [docs, setDocs] = useState<Doc[]>(initial.draft.docs)
  const [figmaUrls, setFigmaUrls] = useState<string[]>(initial.draft.figmaUrls)
  const [figmaDraft, setFigmaDraft] = useState('')
  const [confluenceDraft, setConfluenceDraft] = useState('')
  const [notes, setNotes] = useState(initial.draft.notes)
  const [folderKey, setFolderKey] = useState(initial.draft.folderKey)
  const [repos, setRepos] = useState<RepoForm[]>(initial.draft.repos)
  // Dòng repo đang mở rộng (mặc định thu gọn còn 1 dòng).
  const [expandedRepos, setExpandedRepos] = useState<Record<string, boolean>>({})
  const { activeNotes } = useNotesContext()
  const taskNotes = useMemo(
    () => activeNotes.filter((n) => n.linkedIssueKey === context.issue.key && n.status !== 'done'),
    [activeNotes, context.issue.key],
  )
  const [attachingNoteId, setAttachingNoteId] = useState<string | null>(null)
  const [tab, setTab] = useState<'spec' | 'kickoff'>('spec')
  const [specDraft, setSpecDraft] = useState(initial.draft.specDraft ?? '')
  // Bản sao dạng state của specTouched để bản nháp biết khi nào spec là do user tự sửa.
  const [specEdited, setSpecEdited] = useState(initial.draft.specDraft !== null)
  const [kickoffDraft, setKickoffDraft] = useState('')
  const [previewing, setPreviewing] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewNonce, setPreviewNonce] = useState(0)
  const [busy, setBusy] = useState<'pack' | 'both' | 'page' | null>(null)
  const isBugIssue = useMemo(() => isBugLikeIssueClient(context.issue), [context.issue])
  const [promptProfile, setPromptProfile] = useState<PromptProfile>(() =>
    isBugLikeIssueClient(context.issue) ? 'strict' : readStoredPromptProfile(),
  )
  const [acceptanceCriteriaText, setAcceptanceCriteriaText] = useState('')
  const [verificationReport, setVerificationReport] = useState<VerificationReportSummary | null>(null)
  const [checkingReport, setCheckingReport] = useState(false)
  const [reportModalOpen, setReportModalOpen] = useState(false)
  const [relatedState, setRelatedState] = useState<RelatedTasksResponse | null>(null)
  const [selectedRelatedKeys, setSelectedRelatedKeys] = useState<string[]>([])
  const [includeParentDossier, setIncludeParentDossier] = useState(true)
  const [loadingRelated, setLoadingRelated] = useState(false)
  const [rebuildingGraph, setRebuildingGraph] = useState(false)
  const [handoverPreview, setHandoverPreview] = useState<HandoverFileResponse | null>(null)
  const relatedAutoPickedRef = useRef(false)
  const [selectedSubtaskKeys, setSelectedSubtaskKeys] = useState<string[]>([])
  const [subtaskPackMode, setSubtaskPackMode] = useState<'bundle' | 'separate'>('bundle')
  const [subtaskSectionOpen, setSubtaskSectionOpen] = useState(true)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchResult, setBatchResult] = useState<BatchPackResult | null>(null)
  const [workflowState, setWorkflowState] = useState<TaskWorkflowState | null>(null)
  const [loadingWorkflow, setLoadingWorkflow] = useState(false)
  const [busyWorkflowPrimary, setBusyWorkflowPrimary] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTab, setDrawerTab] = useState<ActionReviewDrawerTab>('manifest')
  const [drawerFocusAction, setDrawerFocusAction] = useState<PreflightChipAction | null>(null)

  const selectedRepoIds = useMemo(
    () => repos.filter((r) => r.selected).map((r) => r.id),
    [repos],
  )

  const refreshWorkflowState = useCallback(async () => {
    setLoadingWorkflow(true)
    try {
      const next = await getTaskWorkflowState(context.issue.key, {
        folderKey: folderKey.trim().toUpperCase() || context.issue.key,
        summary: context.issue.summary,
        issueType: context.issue.issueType,
        repoIds: selectedRepoIds.length > 0 ? selectedRepoIds : undefined,
      })
      setWorkflowState(next)
    } catch {
      // Non-fatal: keep existing state cleanly
    } finally {
      setLoadingWorkflow(false)
    }
  }, [context.issue.issueType, context.issue.key, context.issue.summary, folderKey, selectedRepoIds])

  useEffect(() => {
    void refreshWorkflowState()
  }, [refreshWorkflowState])

  function handleOpenWorkflowDrawer(nextTab: ActionReviewDrawerTab, focusAction?: PreflightChipAction) {
    setDrawerTab(nextTab)
    setDrawerFocusAction(focusAction ?? null)
    setDrawerOpen(true)
  }

  async function handleRunWorkflowPrimary() {
    if (!workflowState?.nextBestAction || busyWorkflowPrimary) return
    const action = workflowState.nextBestAction.kind
    if (action === 'review_manifest') {
      handleOpenWorkflowDrawer('manifest', 'review_manifest')
      return
    }
    if (
      action === 'start_task' ||
      action === 'complete_subtask' ||
      action === 'complete_subtask_and_handoff_us' ||
      action === 'handoff_qc' ||
      action === 'create_dev_mr' ||
      action === 'create_stg_mr' ||
      action === 'promote_staging' ||
      action === 'open_gitlab_mr' ||
      action === 'configure_gitlab'
    ) {
      handleOpenWorkflowDrawer('execute', action)
      return
    }
    if (action === 'copy_kickoff_hint') {
      onCopy(kickoffDraft || specDraft || context.issue.key, 'Đã copy hướng dẫn Kickoff / Verification')
      return
    }
    if (action === 'create_guarded_branch') {
      const targetRepos = workflowState.repos.filter((r) => r.exists && !r.branchExistsForIssue)
      if (targetRepos.length === 0) {
        handleOpenWorkflowDrawer('git', 'create_guarded_branch')
        return
      }
      setBusyWorkflowPrimary(true)
      try {
        for (const repo of targetRepos) {
          const res = await createGuardedBranch({
            repoId: repo.repoId,
            branchName: repo.expectedBranch,
            isHotfix: repo.isHotfix,
            fetch: true,
          })
          onNotify(res.message, res.status === 'created' || res.status === 'checked_out' ? 'ok' : 'err')
        }
        await refreshWorkflowState()
      } catch (err) {
        onNotify(errorText(err), 'err')
      } finally {
        setBusyWorkflowPrimary(false)
      }
      return
    }
    if (action === 'abort_git_op') {
      const conflictRepo = workflowState.repos.find((r) => r.inProgress !== null)
      if (!conflictRepo) return
      setBusyWorkflowPrimary(true)
      try {
        const res = await abortGitOperation(conflictRepo.repoId)
        onNotify(res.message, res.status === 'error' ? 'err' : 'ok')
        await refreshWorkflowState()
      } catch (err) {
        onNotify(errorText(err), 'err')
      } finally {
        setBusyWorkflowPrimary(false)
      }
      return
    }
    handleOpenWorkflowDrawer('git', action)
  }

  const loadRelatedTasks = useCallback(async (targetFolderKey: string, silent = true) => {
    setLoadingRelated(true)
    try {
      const resp = await getRelatedAiTasks({
        issueKey: context.issue.key,
        parentKey: context.parent?.key ?? null,
        folderKey: targetFolderKey.trim().toUpperCase() || undefined,
        summary: context.issue.summary,
        components: context.issue.components,
        labels: context.issue.labels,
      })
      setRelatedState(resp)
      if (!relatedAutoPickedRef.current) {
        relatedAutoPickedRef.current = true
        const autoKeys = resp.matches
          .filter((item) => item.score >= 60)
          .slice(0, 3)
          .map((item) => item.entry.folderKey)
        setSelectedRelatedKeys(autoKeys)
      }
      if (!silent) {
        onNotify(`Đã tìm thấy ${resp.matches.length} task liên quan trong data/task-graph.json`, 'ok')
      }
    } catch (error) {
      if (!silent) onNotify(errorText(error), 'err')
    } finally {
      setLoadingRelated(false)
    }
  }, [context.issue.components, context.issue.key, context.issue.labels, context.issue.summary, context.parent?.key, onNotify])

  useEffect(() => {
    void loadRelatedTasks(folderKey, true)
  }, [folderKey, loadRelatedTasks])

  useEffect(() => {
    if (!handoverPreview) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setHandoverPreview(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handoverPreview])

  async function handleRebuildKnowledge() {
    if (rebuildingGraph) return
    setRebuildingGraph(true)
    try {
      const res = await rebuildTaskGraph()
      onNotify(
        `Đã quét lại .ai/: ${res.totalEntries} task, cập nhật ${res.dossiersUpdated.length} dossier.`,
        'ok',
      )
      await loadRelatedTasks(folderKey, true)
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setRebuildingGraph(false)
    }
  }

  async function handleOpenHandover(targetFolderKey: string) {
    try {
      const res = await getTaskHandover(targetFolderKey)
      if (!res.exists || !res.markdown) {
        onNotify(`Task ${targetFolderKey} chưa có file handover.md`, 'err')
        return
      }
      setHandoverPreview(res)
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  const acceptanceCriteria = useMemo(
    () =>
      acceptanceCriteriaText
        .split(/\r?\n/)
        .map((line) => line.replace(/^[-*+]\s*(?:\[[ xX]\]\s*)?/, '').trim())
        .filter(Boolean)
        .slice(0, 30),
    [acceptanceCriteriaText],
  )

  const loadVerificationReport = useCallback(async (targetFolderKey: string, silent = true) => {
    const normalized = targetFolderKey.trim().toUpperCase()
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(normalized)) {
      setVerificationReport(null)
      return
    }
    setCheckingReport(true)
    try {
      const report = await getTaskPackVerificationReport(normalized)
      setVerificationReport(report)
      if (!silent) {
        onNotify(
          report.exists
            ? `Đã đọc verification-report.md (${report.status ?? 'UNKNOWN'})`
            : `Chưa thấy verification-report.md trong .ai/tasks/${normalized}/`,
          'ok',
        )
      }
    } catch (error) {
      if (!silent) onNotify(errorText(error), 'err')
    } finally {
      setCheckingReport(false)
    }
  }, [onNotify])

  useEffect(() => {
    void loadVerificationReport(folderKey, true)
  }, [folderKey, loadVerificationReport])

  useEffect(() => {
    if (!reportModalOpen) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setReportModalOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [reportModalOpen])

  function handleSelectPromptProfile(next: PromptProfile) {
    setPromptProfile(next)
    storePromptProfile(next)
  }

  function handleExtractCriteria() {
    const sources = [descriptionDraft, notes, ...taskNotes.map((n) => `${n.title}\n${n.body}`)]
    const found = extractAcceptanceCriteriaFromText(sources)
    if (found.length === 0) {
      onNotify('Chưa tìm thấy dòng checklist hoặc gạch đầu dòng nào trong mô tả / ghi chú task.', 'err')
      return
    }
    const existing = new Set(acceptanceCriteria.map((item) => item.toLowerCase()))
    const merged = [...acceptanceCriteria]
    let added = 0
    for (const line of found) {
      if (existing.has(line.toLowerCase())) continue
      existing.add(line.toLowerCase())
      merged.push(line)
      added += 1
      if (merged.length >= 30) break
    }
    setAcceptanceCriteriaText(merged.join('\n'))
    onNotify(
      added > 0
        ? `Đã lấy ${added} tiêu chí test từ mô tả / ghi chú task.`
        : 'Các tiêu chí phát hiện đã có sẵn trong danh sách.',
      'ok',
    )
  }

  const specTouched = useRef(initial.draft.specDraft !== null)
  const pasteSeqRef = useRef(nextPasteSeq(initial.draft.pastedImages))
  const fileInputRef = useRef<HTMLInputElement>(null)
  const exportPackRef = useRef<(withGit: boolean) => void>(() => {})

  // Đồng bộ khi workspace repos thay đổi (thêm/xoá repo trong wizard) mà vẫn giữ chỉnh sửa của user cho repo cũ.
  useEffect(() => {
    setRepos((current) => mergeRepoForms(current, context.suggestedRepos, context.branchType, suggestedBranchType))
  }, [context.suggestedRepos, context.branchType, suggestedBranchType])

  useEffect(() => {
    if (!suggestedBranchType) return
    setRepos((current) =>
      current.map((repo) => ({
        ...repo,
        branchType: suggestedBranchType,
        branchName: withBranchType(repo.branchName, suggestedBranchType),
      })),
    )
  }, [suggestedBranchType])

  const ingestImageFiles = useCallback(
    async (files: File[], sourceLabel: string) => {
      const validFiles = files.filter((file) => file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name))
      if (validFiles.length === 0) return

      const added: PastedImageItem[] = []
      for (const file of validFiles) {
        if (file.size > 15 * 1024 * 1024) {
          onNotify(`Ảnh "${file.name}" vượt quá 15MB`, 'err')
          continue
        }
        try {
          const dataUrl = await readFileAsDataUrl(file)
          pasteSeqRef.current += 1
          const seq = String(pasteSeqRef.current).padStart(2, '0')
          const ext = extFromMime(file.type || file.name)
          const rawBase = file.name && !/^image\./i.test(file.name) ? file.name : `paste-${seq}.${ext}`
          added.push({
            localId: `img-${Date.now()}-${pasteSeqRef.current}`,
            filename: rawBase,
            caption: '',
            dataUrl,
            sizeBytes: file.size,
          })
        } catch (err) {
          onNotify(errorText(err), 'err')
        }
      }

      if (added.length > 0) {
        setPastedImages((prev) => [...prev, ...added])
        onNotify(
          `Đã thêm ${added.length} ảnh (${sourceLabel}) — bấm vào ảnh để phóng to kiểm tra`,
          'ok',
        )
      }
    },
    [onNotify],
  )

  function handleClipboardPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(event.clipboardData?.items ?? [])
    const imageFiles: File[] = []
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) imageFiles.push(file)
      }
    }
    const plainText = event.clipboardData?.getData('text/plain') ?? ''
    if (imageFiles.length > 0 && !plainText.trim()) {
      event.preventDefault()
      void ingestImageFiles(imageFiles, 'Ctrl+V')
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragActive(false)
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length > 0) {
      void ingestImageFiles(files, 'kéo thả')
    }
  }

  const galleryItems = useMemo<LightboxItem[]>(() => {
    const items: LightboxItem[] = []
    for (const att of jiraAttachments) {
      items.push({
        id: `jira-${att.id}`,
        title: att.filename,
        subtitle: `${att.fromParent ? `Đính kèm Parent ${context.parent?.key ?? ''}` : `Đính kèm Jira ${context.issue.key}`} · ${formatBytes(att.size)}`.trim(),
        src: att.contentUrl,
      })
    }
    for (const img of pastedImages) {
      items.push({
        id: img.localId,
        title: img.caption.trim() || img.filename,
        subtitle: `Ảnh dán bổ sung (Ctrl+V) · ${formatBytes(img.sizeBytes)}`.trim(),
        src: img.dataUrl,
      })
    }
    return items
  }, [context.issue.key, context.parent?.key, jiraAttachments, pastedImages])

  function openLightboxById(targetId: string) {
    setAdHocLightbox(null)
    setLightboxActualSize(false)
    const idx = galleryItems.findIndex((item) => item.id === targetId)
    if (idx >= 0) setLightboxIndex(idx)
  }

  function openAdHocZoom(src: string, alt: string) {
    const safeSrc = toSafeImageSrc(src)
    if (!safeSrc) return
    const existingIdx = galleryItems.findIndex((item) => item.src === safeSrc)
    setLightboxActualSize(false)
    if (existingIdx >= 0) {
      setAdHocLightbox(null)
      setLightboxIndex(existingIdx)
      return
    }
    setLightboxIndex(null)
    setAdHocLightbox({ id: 'inline', title: alt, subtitle: 'Ảnh trong mô tả Jira', src: safeSrc })
  }

  useEffect(() => {
    if (lightboxIndex === null && !adHocLightbox) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setLightboxIndex(null)
        setAdHocLightbox(null)
        return
      }
      if (lightboxIndex !== null && galleryItems.length > 1) {
        if (event.key === 'ArrowRight') {
          setLightboxIndex((cur) => (cur == null ? null : (cur + 1) % galleryItems.length))
        } else if (event.key === 'ArrowLeft') {
          setLightboxIndex((cur) => (cur == null ? null : (cur - 1 + galleryItems.length) % galleryItems.length))
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [adHocLightbox, galleryItems.length, lightboxIndex])

  // Dry-run payload omits heavy base64 dataUrl strings to keep typing preview instant.
  const previewPayload = useMemo<GenerateBody>(
    () => ({
      issue: {
        key: context.issue.key,
        summary: context.issue.summary,
        url: context.issue.url,
        issueType: context.issue.issueType,
        status: context.issue.status,
        estimate: context.issue.estimate,
        descriptionMarkdown: descriptionDraft,
        components: context.issue.components,
        labels: context.issue.labels,
        jiraLinks: context.issue.jiraLinks,
      },
      parent: context.parent
        ? {
            key: context.parent.key,
            summary: context.parent.summary,
            url: context.parent.url,
            issueType: context.parent.issueType,
            status: context.parent.status,
            estimate: context.parent.estimate,
            descriptionMarkdown: context.parent.descriptionMarkdown,
          }
        : null,
      includedSubtasks:
        subtaskPackMode === 'bundle' && selectedSubtaskKeys.length > 0
          ? (context.subtasks ?? [])
              .filter((sub) => selectedSubtaskKeys.includes(sub.key))
              .map((sub) => ({
                key: sub.key,
                summary: sub.summary,
                url: sub.url,
                issueType: sub.issueType,
                status: sub.status,
              }))
          : undefined,
      folderKey: folderKey.trim(),
      confluenceDocs: docs.map((doc) => ({
        url: doc.url,
        title: doc.title,
        markdown: doc.markdown,
        selected: doc.selected,
      })),
      figmaUrls,
      selectedRepos: repos
        .filter((repo) => repo.selected)
        .map((repo) => ({
          repoId: repo.id,
          branchName: repo.branchName.trim(),
          commitPrefix: repo.commitPrefix.trim(),
          baseBranch: repo.baseBranch.trim() || undefined,
        })),
      extraNotes: notes,
      pastedImages: pastedImages.map((img) => ({
        filename: img.filename,
        caption: img.caption || undefined,
      })),
      jiraAttachments: jiraAttachments.map((att) => ({
        id: att.id,
        filename: att.filename,
        selected: att.selected,
      })),
      promptProfile,
      acceptanceCriteria,
      relatedFolderKeys: selectedRelatedKeys,
      includeParentDossier,
    }),
    [
      acceptanceCriteria,
      context,
      descriptionDraft,
      docs,
      figmaUrls,
      folderKey,
      includeParentDossier,
      jiraAttachments,
      notes,
      pastedImages,
      promptProfile,
      repos,
      selectedRelatedKeys,
      selectedSubtaskKeys,
      subtaskPackMode,
    ],
  )

  useEffect(() => {
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(previewPayload.folderKey)) {
      setPreviewError('folderKey cần dạng ACME-1042')
      return
    }
    let cancelled = false
    const handle = window.setTimeout(() => {
      void (async () => {
        setPreviewing(true)
        try {
          const pack = await generateTaskPack({ ...previewPayload, dryRun: true })
          if (cancelled) return
          if (!specTouched.current) setSpecDraft(pack.specMarkdown)
          setKickoffDraft(pack.kickoffMarkdown)
          setPreviewError(null)
        } catch (error) {
          if (!cancelled) setPreviewError(errorText(error))
        } finally {
          if (!cancelled) setPreviewing(false)
        }
      })()
    }, 350)
    return () => {
      cancelled = true
      window.clearTimeout(handle)
    }
  }, [previewPayload, previewNonce])

  async function loadConfluence() {
    const url = confluenceDraft.trim()
    if (!url) return
    setBusy('page')
    try {
      const page = await previewConfluence(url)
      setDocs((current) => {
        const next = current.filter((doc) => doc.url !== page.url && doc.url !== url)
        return [...next, { url: page.url, title: page.title, markdown: page.markdown, selected: true, error: null }]
      })
      setConfluenceDraft('')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setBusy(null)
    }
  }

  function addFigma() {
    const url = figmaDraft.trim()
    if (!url) return
    if (!/figma\.com\/(design|file)\//i.test(url)) {
      onNotify('Link Figma cần dạng figma.com/design hoặc figma.com/file', 'err')
      return
    }
    setFigmaUrls((current) => (current.includes(url) ? current : [...current, url]))
    setFigmaDraft('')
  }

  useEffect(() => {
    if (exportToken <= 0) return
    if (!consumeExport(exportToken)) return
    exportPackRef.current(false)
  }, [exportToken, consumeExport])

  async function handleBatchExportSubtasks() {
    const picked = (context.subtasks ?? []).filter((sub) => selectedSubtaskKeys.includes(sub.key))
    if (picked.length === 0) {
      onNotify('Hãy chọn ít nhất 1 Sub-task để xuất rời', 'err')
      return
    }
    const badBase = repos.find((repo) => repo.selected && repo.baseBranch.trim() && !isValidBaseRef(repo.baseBranch.trim()))
    if (badBase) {
      onNotify(`Nhánh gốc của ${badBase.name} không hợp lệ (vd: origin/develop). Sửa trước khi xuất.`, 'err')
      return
    }
    setBatchBusy(true)
    setBatchResult(null)
    try {
      const result = await generateBatchTaskPacks({
        parentIssue: {
          key: context.issue.key,
          summary: context.issue.summary,
          url: context.issue.url,
          issueType: context.issue.issueType,
          status: context.issue.status,
          estimate: context.issue.estimate,
          descriptionMarkdown: descriptionDraft,
          components: context.issue.components,
          labels: context.issue.labels,
          jiraLinks: context.issue.jiraLinks,
        },
        subtasks: picked.map((sub) => ({
          key: sub.key,
          summary: sub.summary,
          url: sub.url,
          issueType: sub.issueType,
          status: sub.status,
        })),
        confluenceDocs: docs.map((doc) => ({
          url: doc.url,
          title: doc.title,
          markdown: doc.markdown,
          selected: doc.selected,
        })),
        figmaUrls,
        selectedRepos: repos
          .filter((repo) => repo.selected)
          .map((repo) => ({
            repoId: repo.id,
            baseBranch: repo.baseBranch.trim() || undefined,
            branchType: repo.branchType,
          })),
        extraNotes: notes,
        promptProfile,
        acceptanceCriteria,
        relatedFolderKeys: selectedRelatedKeys,
        includeParentDossier,
      })
      setBatchResult(result)
      if (result.failedCount === 0) {
        onNotify(`Đã xuất rời ${result.succeededCount}/${result.total} Sub-task vào .ai/tasks/`, 'ok')
      } else {
        onNotify(`Xuất xong ${result.succeededCount}/${result.total} Sub-task (${result.failedCount} lỗi)`, 'err')
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setBatchBusy(false)
    }
  }

  async function exportPack(withGit: boolean) {
    if (!withGit && subtaskPackMode === 'separate' && selectedSubtaskKeys.length > 0) {
      await handleBatchExportSubtasks()
      onExportSettled()
      return
    }
    const badBase = repos.find((repo) => repo.selected && repo.baseBranch.trim() && !isValidBaseRef(repo.baseBranch.trim()))
    if (badBase) {
      onNotify(`Nhánh gốc của ${badBase.name} không hợp lệ (vd: origin/develop). Sửa trước khi xuất.`, 'err')
      if (!withGit) onExportSettled()
      return
    }
    setBusy(withGit ? 'both' : 'pack')
    try {
      const exportPayload: GenerateBody = {
        ...previewPayload,
        pastedImages: pastedImages.map((img) => ({
          filename: img.filename,
          caption: img.caption || undefined,
          dataBase64: img.dataUrl,
        })),
        dryRun: false,
        specMarkdown: specTouched.current ? specDraft : undefined,
      }
      const pack = await generateTaskPack(exportPayload)
      setKickoffDraft(pack.kickoffMarkdown)
      if (!specTouched.current) setSpecDraft(pack.specMarkdown)
      const assetCount = pack.savedAssets?.length ?? 0
      if (pack.warnings && pack.warnings.length > 0) {
        onNotify(pack.warnings.join(' · '), 'err')
      }
      if (!withGit) {
        onNotify(
          assetCount > 0
            ? `Đã ghi ${pack.specPath} (kèm ${assetCount} ảnh vào assets/)`
            : `Đã ghi ${pack.specPath}`,
          'ok',
        )
        return
      }
      const selected = repos.filter((repo) => repo.selected)
      if (selected.length === 0) {
        onGitResult({ specPath: pack.specPath, kickoffPath: pack.kickoffPath, kickoff: pack.kickoffMarkdown, results: [] })
        return
      }
      const git = await createBranches(
        selected.map((repo) => ({
          repoId: repo.id,
          branchName: repo.branchName.trim(),
          allowDirty: repo.allowDirty,
          baseBranch: repo.baseBranch.trim() || undefined,
        })),
      )
      onGitResult({
        specPath: pack.specPath,
        kickoffPath: pack.kickoffPath,
        kickoff: pack.kickoffMarkdown,
        results: git.results,
      })
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setBusy(null)
      if (!withGit) onExportSettled()
    }
  }

  exportPackRef.current = (withGit: boolean) => {
    void exportPack(withGit)
  }

  const pristine = useMemo(() => pristineDraft(context, suggestedBranchType), [context, suggestedBranchType])
  const currentDraft = useMemo<TaskPackDraft>(
    () => ({
      descriptionDraft,
      descriptionBase,
      specDraft: specEdited ? specDraft : null,
      notes,
      folderKey,
      figmaUrls,
      docs,
      jiraAttachmentSelection: Object.fromEntries(jiraAttachments.map((att) => [att.id, att.selected])),
      pastedImages,
      repos,
    }),
    [descriptionBase, descriptionDraft, docs, figmaUrls, folderKey, jiraAttachments, notes, pastedImages, repos, specDraft, specEdited],
  )
  const hasEdits = !isPristineDraft(currentDraft, pristine)

  // Lưu bản nháp theo issueKey: debounce khi gõ, và lưu ngay khi unmount (đổi task từ Inbox
  // hoặc bấm thông báo Windows đều làm component mount lại) để không mất lần sửa cuối.
  const latestDraftRef = useRef({ issueKey, draft: currentDraft, pristine })
  useEffect(() => {
    latestDraftRef.current = { issueKey, draft: currentDraft, pristine }
    const handle = window.setTimeout(() => saveDraft(issueKey, currentDraft, pristine), 400)
    return () => window.clearTimeout(handle)
  }, [issueKey, currentDraft, pristine])
  useEffect(
    () => () => {
      const latest = latestDraftRef.current
      saveDraft(latest.issueKey, latest.draft, latest.pristine)
    },
    [],
  )

  function resetToServer() {
    const fresh = pristineDraft(context, suggestedBranchType)
    clearDraft(issueKey)
    setDescriptionDraft(fresh.descriptionDraft)
    setDescriptionBase(fresh.descriptionBase)
    setNotes(fresh.notes)
    setFolderKey(fresh.folderKey)
    setFigmaUrls(fresh.figmaUrls)
    setFigmaDraft('')
    setConfluenceDraft('')
    setDocs(fresh.docs)
    setJiraAttachments(buildInitialAttachments(context))
    setPastedImages([])
    pasteSeqRef.current = 0
    setRepos(fresh.repos)
    setExpandedRepos({})
    specTouched.current = false
    setSpecEdited(false)
    setPreviewNonce((value) => value + 1)
    setDraftRestored(false)
    setResetConfirmOpen(false)
  }

  function requestReset() {
    if (hasEdits) setResetConfirmOpen(true)
    else resetToServer()
  }

  const repoRows = repos.map((repo, index) => {
    const live =
      healthRepos.find((item) => item.id === repo.id && item.path === repo.path) ??
      healthRepos.find((item) => item.id === repo.id)
    return {
      repo,
      live,
      status: repoRowStatus(repo, live?.dirty ?? false),
      rowKey: repoRowKey(repo, index),
      index,
    }
  })
  // Dòng repo có lỗi, hoặc bẩn mà chưa xác nhận, thì tự mở và giữ mở cho đến khi user tự thu gọn.
  const forcedRepoKey = repoRows
    .filter((row) => row.status.forceExpand)
    .map((row) => row.rowKey)
    .join('\n')
  useEffect(() => {
    if (!forcedRepoKey) return
    setExpandedRepos((current) => latchExpandedRepos(current, forcedRepoKey.split('\n')))
  }, [forcedRepoKey])

  const descriptionModified = descriptionDraft !== (context.issue.descriptionMarkdown || '')
  const selectedJiraAttCount = jiraAttachments.filter((att) => att.selected).length
  const activeLightbox = adHocLightbox ?? (lightboxIndex != null ? galleryItems[lightboxIndex] ?? null : null)
  const safeIssueUrl = toSafeHttpUrl(context.issue.url)
  const safeLightboxImgSrc = activeLightbox ? toSafeImageSrc(activeLightbox.src) : undefined
  const safeLightboxLinkHref = activeLightbox
    ? toSafeHttpUrl(activeLightbox.src) ??
      (/^\/api\/jira\/attachments\/[A-Za-z0-9._-]+\/content(?:\?thumb=(?:1|true))?$/i.test(activeLightbox.src.trim())
        ? activeLightbox.src.trim()
        : undefined)
    : undefined

  return (
    <section className="pane">
      <div className="pane-body space-y-4 p-4 pb-6">
        {/* Issue Header */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-[15px] font-semibold leading-snug" title={context.issue.summary}>
              <span className="min-w-0">{context.issue.summary}</span>
              {loading ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--faint)]" /> : null}
            </h1>
            <div className="meta mt-1">{context.issue.issueType}</div>
            {context.parent ? (
              <div className="meta mt-1 truncate" title={`${context.parent.key} — ${context.parent.summary}`}>
                Parent / Epic {context.parent.key} — {context.parent.summary}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {draftRestored ? (
              <span className="inline-flex items-center gap-1.5">
                <span className="meta" title="Chỉnh sửa trước đó của task này được giữ trong phiên làm việc hiện tại">
                  Đã khôi phục bản nháp
                </span>
                <button
                  type="button"
                  onClick={requestReset}
                  className="btn btn-xs btn-ghost"
                  title="Bỏ bản nháp, lấy lại dữ liệu gốc từ Jira và cấu hình repo"
                >
                  <RotateCcw size={12} strokeWidth={1.5} />
                  <span>Đặt lại</span>
                </button>
              </span>
            ) : null}
            {safeIssueUrl ? (
              <a href={safeIssueUrl} target="_blank" rel="noreferrer" className="link meta inline-flex items-center gap-1">
                Mở Jira <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
              </a>
            ) : null}
          </div>
        </div>

        {context.warnings.length > 0 ? (
          <ul className="callout list-disc flex-col pl-8">
            {context.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        ) : null}

        <TaskWorkflowBar
          state={workflowState}
          loading={loadingWorkflow}
          busyPrimary={busyWorkflowPrimary}
          onRunPrimaryAction={() => void handleRunWorkflowPrimary()}
          onOpenDrawer={handleOpenWorkflowDrawer}
          onRefresh={() => void refreshWorkflowState()}
        />

        {/* Section 1: Jira Description + Jira Attached Screenshots */}
        <section className="panel space-y-3 p-3.5">
          <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
            <button
              type="button"
              onClick={() => setDescCollapsed((cur) => !cur)}
              className="inline-flex min-w-0 items-center gap-2 text-left"
            >
              {descCollapsed ? (
                <ChevronRight size={15} strokeWidth={1.5} className="text-[#52525B]" />
              ) : (
                <ChevronDown size={15} strokeWidth={1.5} className="text-[#52525B]" />
              )}
              <FileText size={16} strokeWidth={1.5} className="text-[#52525B]" />
              <h2 className="section-title">Description (Mô tả Jira)</h2>
              {jiraAttachments.length > 0 ? (
                <StatusBadge tier="neutral" tone="info" dot={false}>
                  {jiraAttachments.length} ảnh Jira
                </StatusBadge>
              ) : null}
              {descriptionModified ? (
                <StatusBadge tone="warning">Đã chỉnh sửa</StatusBadge>
              ) : null}
            </button>

            {!descCollapsed ? (
              <div className="flex shrink-0 items-center gap-1.5">
                {descriptionModified ? (
                  <button
                    type="button"
                    onClick={() => {
                      setDescriptionDraft(context.issue.descriptionMarkdown || '')
                      setDescriptionBase(context.issue.descriptionMarkdown || '')
                    }}
                    className="btn btn-xs btn-ghost"
                    title="Khôi phục nội dung gốc từ Jira"
                  >
                    <RotateCcw size={12} strokeWidth={1.5} />
                    <span>Khôi phục gốc</span>
                  </button>
                ) : null}
                <SlidingTabs
                  variant="underline"
                  inline
                  value={descMode}
                  onChange={setDescMode}
                  ariaLabel="Chế độ xem mô tả Jira"
                  className="border-b border-[var(--tab-underline-border)]"
                  options={[
                    { id: 'view', label: 'Xem' },
                    { id: 'edit', label: 'Chỉnh sửa' },
                  ]}
                />
              </div>
            ) : null}
          </div>

          {!descCollapsed ? (
            <>
              {descMode === 'view' ? (
                <div key="desc-view" className="panel-enter max-h-72 overflow-y-auto rounded-[10px] border border-[#EBEBEB] bg-white p-3">
                  <DescriptionReadableView markdown={descriptionDraft} onZoomImage={openAdHocZoom} />
                </div>
              ) : (
                <div key="desc-edit" className="panel-enter space-y-1.5">
                  <textarea
                    value={descriptionDraft}
                    onChange={(event) => setDescriptionDraft(event.target.value)}
                    onPaste={handleClipboardPaste}
                    rows={6}
                    placeholder="Nội dung Description từ Jira (hỗ trợ Ctrl+V dán ảnh trực tiếp)..."
                    className="field font-mono text-[12px] leading-5"
                  />
                  <p className="text-[11px] text-[#71717A]">
                    Mẹo: Bấm <kbd className="rounded border border-[#E4E4E7] bg-white px-1 font-mono">Ctrl+V</kbd> để dán nhanh ảnh chụp màn hình vào gói công việc.
                  </p>
                </div>
              )}

              {/* Jira Image Attachments Grid */}
              {jiraAttachments.length > 0 ? (
                <div className="space-y-2 border-t border-[#E5E5E5] pt-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <span className="font-medium text-[#3F3F46]">
                      Hình ảnh đính kèm trên Jira ({selectedJiraAttCount}/{jiraAttachments.length} đưa vào Task Pack)
                    </span>
                    <span className="text-[11px] text-[#71717A]">Bấm vào ảnh để phóng to kiểm tra</span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {jiraAttachments.map((att) => {
                      const safeThumbSrc = toSafeImageSrc(att.thumbnailUrl)
                      return (
                      <div
                        key={att.id}
                        className="flex items-center gap-2.5 rounded-[10px] border border-[#EBEBEB] bg-white p-2"
                      >
                        <button
                          type="button"
                          onClick={() => openLightboxById(`jira-${att.id}`)}
                          className="group relative h-14 w-20 shrink-0 overflow-hidden rounded-md border border-[#F4F4F5] bg-[#FAFAFA]"
                          title={`Phóng to ${att.filename}`}
                        >
                          {safeThumbSrc ? (
                            <img
                              src={safeThumbSrc}
                              alt={att.filename}
                              className="h-full w-full object-cover"
                              loading="lazy"
                            />
                          ) : null}
                          <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-white opacity-0 transition-opacity group-hover:opacity-100">
                            <ZoomIn size={15} strokeWidth={1.5} />
                          </span>
                        </button>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[12px] font-medium text-[#111111]" title={att.filename}>
                            {att.filename}
                          </p>
                          <p className="mt-0.5 text-[11px] tabular-nums text-[#71717A]">
                            {att.fromParent ? `Parent · ` : ''}
                            {formatBytes(att.size)}
                          </p>
                          <label className="mt-1 inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#52525B]">
                            <input
                              type="checkbox"
                              checked={att.selected}
                              onChange={(event) =>
                                setJiraAttachments((prev) =>
                                  prev.map((item) =>
                                    item.id === att.id ? { ...item, selected: event.target.checked } : item,
                                  ),
                                )
                              }
                              className="h-3.5 w-3.5 accent-[#18181B]"
                            />
                            <span>Lưu vào assets/</span>
                          </label>
                        </div>
                      </div>
                      )
                    })}
                  </div>
                </div>
              ) : null}

              {/* Collapsible Parent / Epic Description */}
              {context.parent?.descriptionMarkdown?.trim() ? (
                <div className="border-t border-[#E5E5E5] pt-2">
                  <button
                    type="button"
                    onClick={() => setParentDescOpen((cur) => !cur)}
                    className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#52525B] hover:text-[#111111]"
                  >
                    {parentDescOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <span>Mô tả Parent / Epic ({context.parent.key})</span>
                  </button>
                  {parentDescOpen ? (
                    <div className="mt-2 max-h-56 overflow-y-auto rounded-[10px] border border-[#EBEBEB] bg-white p-3">
                      <DescriptionReadableView
                        markdown={context.parent.descriptionMarkdown}
                        onZoomImage={openAdHocZoom}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </section>

        {/* Section 2: Confluence, Figma & Ghi chú bổ sung + Ctrl+V Paste Image */}
        <section className="panel space-y-3 p-3.5">
          <h2 className="section-title">Tài liệu, thiết kế &amp; Ghi chú bổ sung</h2>
          {docs.length === 0 ? <p className="meta">Chưa có trang Confluence.</p> : null}
          <ul className="space-y-2">
            {docs.map((doc) => (
              <li key={doc.url} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={doc.selected}
                  onChange={(event) =>
                    setDocs((current) => current.map((item) => (item.url === doc.url ? { ...item, selected: event.target.checked } : item)))
                  }
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium" title={doc.title}>{doc.title}</div>
                  <div className="meta truncate" title={doc.url}>{doc.url}</div>
                  {doc.error ? <div className="text-[11px] text-bad">{doc.error}</div> : null}
                </div>
                <button
                  type="button"
                  className="icon-btn icon-btn-sm"
                  onClick={() => setDocs((current) => current.filter((item) => item.url !== doc.url))}
                  title="Xóa"
                  aria-label={`Xóa tài liệu ${doc.title}`}
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <input
              value={confluenceDraft}
              onChange={(event) => setConfluenceDraft(event.target.value)}
              placeholder="Dán URL Confluence"
              className="field min-w-0 flex-1"
            />
            <button
              type="button"
              onClick={() => void loadConfluence()}
              disabled={busy === 'page'}
              className="btn"
            >
              {busy === 'page' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Tải trang
            </button>
          </div>

          <div className="space-y-2">
            <div className="label">Figma</div>
            {figmaUrls.map((url) => (
              <div key={url} className="flex items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate font-mono" title={url}>{url}</span>
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => setFigmaUrls((current) => current.filter((item) => item !== url))} title="Xóa" aria-label="Xóa link Figma">
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </div>
            ))}
            <div className="flex gap-2">
              <input
                value={figmaDraft}
                onChange={(event) => setFigmaDraft(event.target.value)}
                placeholder="https://www.figma.com/design/..."
                className="field min-w-0 flex-1"
              />
              <button type="button" onClick={addFigma} className="btn">
                Thêm
              </button>
            </div>
          </div>

          {/* Ghi chú bổ sung + Ctrl+V Image Paste */}
          <div
            onDragOver={(event) => {
              event.preventDefault()
              setDragActive(true)
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            className={`rounded-[12px] border p-3 transition-colors ${
              dragActive ? 'border-[#18181B] bg-[#F0F7FF]' : 'border-[#EBEBEB] bg-white'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[12.5px] font-semibold text-[#111111]">Ghi chú bổ sung &amp; Hình ảnh</span>
                <span className="rounded-full bg-[#F5F5F5] px-2 py-0.5 text-[11px] text-[#52525B]">
                  Ctrl + V để dán ảnh · Kéo thả ảnh
                </span>
              </div>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(event) => {
                    const files = Array.from(event.target.files ?? [])
                    if (files.length > 0) void ingestImageFiles(files, 'chọn file')
                    event.target.value = ''
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="btn btn-xs btn-soft"
                >
                  <ImagePlus size={13} strokeWidth={1.5} />
                  <span>Chọn ảnh</span>
                </button>
              </div>
            </div>

            <textarea
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              onPaste={handleClipboardPaste}
              rows={4}
              placeholder="Nhập lưu ý nghiệp vụ, edge case, tài khoản test... hoặc bấm Ctrl+V dán trực tiếp ảnh chụp màn hình vào đây để kiểm tra và xuất kèm vào .ai/tasks/assets/"
              className="field mt-2 font-normal"
            />

            {pastedImages.length > 0 ? (
              <div className="mt-3 space-y-2 border-t border-[#F4F4F5] pt-2.5">
                <div className="flex items-center justify-between text-[11.5px] text-[#52525B]">
                  <span className="font-medium text-[#111111]">
                    Ảnh đã dán ({pastedImages.length}) — sẽ tự lưu vào <code>.ai/tasks/{folderKey || context.folderKey}/assets/</code>
                  </span>
                  <span className="text-[11px] text-[#71717A]">Bấm vào ảnh để xem rõ</span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {pastedImages.map((img) => (
                    <div
                      key={img.localId}
                      className="flex items-start gap-2.5 rounded-[10px] border border-[#EBEBEB] bg-[#FAFAFA] p-2"
                    >
                      <button
                        type="button"
                        onClick={() => openLightboxById(img.localId)}
                        className="group relative h-16 w-24 shrink-0 overflow-hidden rounded-md border border-[#E4E4E7] bg-white"
                        title="Phóng to kiểm tra hình ảnh"
                      >
                        <img src={img.dataUrl} alt={img.caption || img.filename} className="h-full w-full object-cover" />
                        <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-white opacity-0 transition-opacity group-hover:opacity-100">
                          <ZoomIn size={16} strokeWidth={1.75} />
                        </span>
                      </button>
                      <div className="min-w-0 flex-1 space-y-1">
                        <input
                          value={img.caption}
                          onChange={(event) =>
                            setPastedImages((prev) =>
                              prev.map((item) =>
                                item.localId === img.localId ? { ...item, caption: event.target.value } : item,
                              ),
                            )
                          }
                          placeholder="Ghi chú ảnh (vd: Lỗi lệch số lượng)..."
                          className="field !h-7 text-[12px]"
                        />
                        <div className="flex items-center justify-between gap-2 text-[11px] text-[#71717A]">
                          <span className="truncate font-mono">{img.filename}</span>
                          <span className="shrink-0 tabular-nums">{formatBytes(img.sizeBytes)}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPastedImages((prev) => prev.filter((item) => item.localId !== img.localId))}
                        aria-label="Xóa ảnh"
                        title="Xóa ảnh này"
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#71717A] hover:bg-[#EAEAEA] hover:text-[#B91C1C]"
                      >
                        <Trash2 size={13} strokeWidth={1.5} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </section>

        {/* Section 3: Cấu hình Task Pack & Git */}
        {context.subtasks && context.subtasks.length > 0 ? (
          <section className="panel space-y-2.5 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setSubtaskSectionOpen((v) => !v)}
                className="section-title flex items-center gap-2 text-left"
              >
                {subtaskSectionOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <ListTree size={17} strokeWidth={1.5} className="text-[#52525B]" />
                <span>Xuất kèm Sub-task ({selectedSubtaskKeys.length}/{context.subtasks.length})</span>
              </button>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  className="btn btn-xs btn-soft"
                  onClick={() =>
                    setSelectedSubtaskKeys(
                      context.subtasks!
                        .filter((s) => (s.statusCategory ?? '').toLowerCase() !== 'done')
                        .map((s) => s.key),
                    )
                  }
                >
                  Chọn chưa Done
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-soft"
                  onClick={() => setSelectedSubtaskKeys(context.subtasks!.map((s) => s.key))}
                >
                  Chọn tất cả
                </button>
                {selectedSubtaskKeys.length > 0 ? (
                  <button
                    type="button"
                    className="btn btn-xs btn-soft"
                    onClick={() => {
                      setSelectedSubtaskKeys([])
                      setBatchResult(null)
                    }}
                  >
                    Bỏ chọn
                  </button>
                ) : null}
              </div>
            </div>

            {subtaskSectionOpen ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface-subtle)] px-2.5 py-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSubtaskPackMode('bundle')
                        setBatchResult(null)
                      }}
                      className={`btn btn-xs ${subtaskPackMode === 'bundle' ? 'btn-primary' : 'btn-soft'}`}
                    >
                      Gộp chung 1 Pack
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubtaskPackMode('separate')}
                      className={`btn btn-xs ${subtaskPackMode === 'separate' ? 'btn-primary' : 'btn-soft'}`}
                    >
                      Xuất rời từng Sub-task
                    </button>
                  </div>
                  <span className="meta">
                    {subtaskPackMode === 'bundle'
                      ? `Gộp vào .ai/tasks/${folderKey || context.issue.key}/ (1 nhánh chung, nhắc tách commit theo từng Sub-task)`
                      : 'Tạo từng thư mục .ai/tasks/<SUBTASK-KEY>/ độc lập'}
                  </span>
                </div>

                <ul className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                  {context.subtasks.map((sub) => {
                    const checked = selectedSubtaskKeys.includes(sub.key)
                    return (
                      <li key={sub.key}>
                        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-[12.5px] hover:border-[var(--line-strong)]">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedSubtaskKeys((prev) =>
                                e.target.checked ? [...prev, sub.key] : prev.filter((k) => k !== sub.key),
                              )
                            }}
                          />
                          <span className="key shrink-0">{sub.key}</span>
                          <StatusBadge
                            tone={jiraStatusTone(sub.status, sub.statusCategory)}
                            surface="white"
                            className="shrink-0"
                          >
                            {sub.status || '—'}
                          </StatusBadge>
                          <span className="min-w-0 flex-1 truncate" title={sub.summary}>
                            {sub.summary}
                          </span>
                        </label>
                      </li>
                    )
                  })}
                </ul>

                {subtaskPackMode === 'separate' && selectedSubtaskKeys.length > 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      disabled={batchBusy}
                      onClick={() => void handleBatchExportSubtasks()}
                      className="btn btn-sm btn-primary"
                    >
                      {batchBusy ? <Loader2 size={14} className="animate-spin" /> : <ListTree size={14} />}
                      <span>Xuất rời {selectedSubtaskKeys.length} Sub-task</span>
                    </button>
                    <span className="meta">Sẽ tạo riêng spec.md &amp; kickoff-prompt.md cho từng Sub-task đã chọn.</span>
                  </div>
                ) : null}

                {batchResult ? (
                  <div className="space-y-1 rounded-lg border border-[var(--line)] bg-[var(--surface-subtle)] p-2.5 text-[12px]">
                    <div className="font-medium">
                      Kết quả xuất rời: {batchResult.succeededCount}/{batchResult.total} thành công
                    </div>
                    <ul className="space-y-1">
                      {batchResult.results.map((item) => (
                        <li key={item.issueKey} className="flex items-center gap-2">
                          <span className="key shrink-0">{item.issueKey}</span>
                          {item.ok ? (
                            <>
                              <span className="text-emerald-700 dark:text-emerald-400">OK</span>
                              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--muted)]">
                                {item.kickoffPath}
                              </span>
                              {item.kickoffPath ? (
                                <button
                                  type="button"
                                  className="btn btn-xs btn-soft shrink-0"
                                  onClick={() => onCopy(item.kickoffPath!, `Đã copy ${item.kickoffPath}`)}
                                >
                                  Copy path
                                </button>
                              ) : null}
                            </>
                          ) : (
                            <span className="text-bad">{item.error || 'Lỗi'}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}

        <section className="panel space-y-3 p-3.5">
          <h2 className="section-title flex items-center gap-2">
            <Box size={18} strokeWidth={1.5} className="text-[#52525B]" />
            Cấu hình Task Pack &amp; Git
          </h2>
          <label className="label">
            <span className="inline-flex items-center gap-1">
              <Database size={16} strokeWidth={1.5} className="text-[#52525B]" />
              Thư mục .ai/tasks/
            </span>
            <div className="mt-1 flex items-center gap-2">
              <span className="min-w-0 truncate font-mono text-[11px] text-[var(--faint)]" title={`${tasksRoot}/`}>{tasksRoot}/</span>
              <input
                value={folderKey}
                onChange={(event) => setFolderKey(event.target.value.toUpperCase())}
                className="field w-40 font-mono"
              />
            </div>
          </label>
          <p className="meta">Sub-task thuộc Epic thì folderKey là key Epic. Có thể sửa trước khi xuất.</p>
          <ul className="space-y-2">
            {repoRows.map(({ repo, live, status, rowKey, index }) => {
              const dirty = status.dirty
              const expanded = Boolean(expandedRepos[rowKey]) || status.forceExpand
              const detailId = `repo-detail-${rowKey}`
              const summary = `${status.baseLabel} → ${repo.branchName.trim() || '—'}`
              return (
                <li key={rowKey} className="inset p-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <label className="flex min-w-0 max-w-[35%] shrink-0 items-center gap-2 text-sm font-medium">
                      <input
                        type="checkbox"
                        checked={repo.selected}
                        onChange={(event) =>
                          setRepos((current) =>
                            updateRepoFormAt(current, index, (item) => ({ ...item, selected: event.target.checked })),
                          )
                        }
                      />
                      <GitFork size={16} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
                      <span className="min-w-0 truncate" title={repo.name}>{repo.name}</span>
                    </label>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[#52525B]" title={summary}>
                      {summary}
                    </span>
                    {status.baseChanged ? (
                      <span
                        className="meta shrink-0"
                        title={
                          repo.defaultBaseBranch
                            ? `Đã đổi nhánh gốc, mặc định của repo: ${repo.defaultBaseBranch}`
                            : 'Đã đổi nhánh gốc so với mặc định'
                        }
                      >
                        đã đổi
                      </span>
                    ) : null}
                    {dirty ? (
                      <StatusBadge tone="warning" title={`Working tree đang bẩn (${live?.dirtyFiles.length ?? 0} file)`}>
                        Working tree bẩn
                      </StatusBadge>
                    ) : null}
                    {status.invalidBranch ? <StatusBadge tone="danger">Tên nhánh sai</StatusBadge> : null}
                    {status.invalidBase ? <StatusBadge tone="danger">Nhánh gốc sai</StatusBadge> : null}
                    {(() => {
                      const rtStatus = repoRuntimeCompleteness(repo.runtime)
                      if (rtStatus === 'complete') {
                        return (
                          <StatusBadge
                            tone="success"
                            title={`Build: ${repo.runtime?.buildCmd ?? ''} · Test: ${repo.runtime?.testCmd ?? ''} · Start: ${repo.runtime?.startCmd ?? ''}`}
                          >
                            Runtime: Đủ
                          </StatusBadge>
                        )
                      }
                      if (rtStatus === 'partial') {
                        return (
                          <StatusBadge tone="warning" title="Mới khai báo một phần lệnh build/test/start — vào Cài đặt > Repo & AI Runtime để hoàn thiện">
                            Runtime: Thiếu
                          </StatusBadge>
                        )
                      }
                      return (
                        <StatusBadge tone="neutral" title="Chưa cài lệnh Start — AI sẽ tự dò manifest của repo">
                          AI tự dò
                        </StatusBadge>
                      )
                    })()}
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm shrink-0"
                      aria-expanded={expanded}
                      aria-controls={expanded ? detailId : undefined}
                      aria-label={expanded ? `Thu gọn cấu hình repo ${repo.name}` : `Sửa cấu hình repo ${repo.name}`}
                      title={
                        status.forceExpand
                          ? 'Cần xử lý cảnh báo trước khi thu gọn'
                          : expanded
                            ? 'Thu gọn'
                            : 'Sửa nhánh, commit prefix, nhánh gốc'
                      }
                      disabled={status.forceExpand}
                      onClick={() => setExpandedRepos((current) => ({ ...current, [rowKey]: !expanded }))}
                    >
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
                        strokeWidth={1.5}
                      />
                    </button>
                  </div>
                  {expanded ? (
                    <div id={detailId}>
                      <div className="meta mt-1 truncate font-mono" title={repo.path}>{repo.path}</div>
                      <div className="meta mt-1">Nhánh hiện tại: {live?.branch || '—'}</div>
                      {dirty ? (
                        <label className="callout mt-2 items-start">
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={repo.allowDirty}
                            onChange={(event) =>
                              setRepos((current) =>
                                updateRepoFormAt(current, index, (item) => ({ ...item, allowDirty: event.target.checked })),
                              )
                            }
                          />
                          <span>
                            Working tree đang bẩn ({live?.dirtyFiles.length ?? 0} file). Xác nhận mới được checkout. Không stash, không discard.
                          </span>
                        </label>
                      ) : null}
                      <div className="mt-2 grid gap-2 md:grid-cols-[120px_1fr_140px]">
                        <SelectDropdown
                          value={repo.branchType}
                          onChange={(val) => {
                            const branchType = val as BranchType
                            setRepos((current) =>
                              updateRepoFormAt(current, index, (item) => ({
                                ...item,
                                branchType,
                                branchName: withBranchType(item.branchName, branchType),
                              })),
                            )
                          }}
                          variant="field"
                          ariaLabel={`Loại nhánh ${repo.name}`}
                          options={[
                            { value: 'feature', label: 'feature' },
                            { value: 'bugfix', label: 'bugfix' },
                            { value: 'hotfix', label: 'hotfix' },
                          ]}
                        />
                        <input
                          value={repo.branchName}
                          onChange={(event) =>
                            setRepos((current) =>
                              updateRepoFormAt(current, index, (item) => ({
                                ...item,
                                branchName: event.target.value,
                                branchType: branchTypeOf(event.target.value, item.branchType),
                              })),
                            )
                          }
                          className={`field font-mono text-xs ${status.invalidBranch ? 'field-bad' : ''}`}
                        />
                        <input
                          value={repo.commitPrefix}
                          onChange={(event) =>
                            setRepos((current) =>
                              updateRepoFormAt(current, index, (item) => ({ ...item, commitPrefix: event.target.value })),
                            )
                          }
                          className="field font-mono text-xs"
                          title="Commit prefix"
                        />
                      </div>
                      {status.invalidBranch ? (
                        <p className="mt-1 text-[11px] text-bad">Đúng dạng feature|bugfix|hotfix/KEY-123-slug</p>
                      ) : null}
                      {(() => {
                        const presets = buildBranchPresets(context, repo.branchType)
                        if (presets.length === 0) return null
                        const currentLen = repo.branchName.trim().length
                        return (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] text-[var(--faint)]">Tên nhánh nhanh:</span>
                            {presets.map((preset) => {
                              const active = repo.branchName.trim() === preset.branchName
                              return (
                                <button
                                  key={preset.id}
                                  type="button"
                                  title={preset.title}
                                  onClick={() =>
                                    setRepos((current) =>
                                      updateRepoFormAt(current, index, (item) => applyBranchPreset(item, preset)),
                                    )
                                  }
                                  className={`btn btn-xs ${active ? 'btn-soft' : 'btn-ghost'}`}
                                >
                                  {preset.label}
                                </button>
                              )
                            })}
                            {currentLen > 55 ? (
                              <span
                                className="ml-auto text-[11px] tabular-nums text-[#B45309] dark:text-amber-300"
                                title="Tên nhánh hơi dài — có thể bấm 'Siêu ngắn' hoặc 'Chung <cha>' để rút gọn"
                              >
                                {currentLen} ký tự
                              </span>
                            ) : null}
                          </div>
                        )
                      })()}
                      <div className="mt-2 grid items-center gap-2 md:grid-cols-[120px_1fr_auto]">
                        <label htmlFor={`base-branch-${rowKey}`} className="meta">
                          Tạo từ nhánh gốc
                        </label>
                        <input
                          id={`base-branch-${rowKey}`}
                          list={`base-branch-options-${rowKey}`}
                          value={repo.baseBranch}
                          onChange={(event) =>
                            setRepos((current) =>
                              updateRepoFormAt(current, index, (item) => ({ ...item, baseBranch: event.target.value })),
                            )
                          }
                          placeholder={repo.defaultBaseBranch || 'origin/develop'}
                          spellCheck={false}
                          autoComplete="off"
                          className={`field font-mono text-xs ${status.invalidBase ? 'field-bad' : ''}`}
                        />
                        <datalist id={`base-branch-options-${rowKey}`}>
                          {baseBranchOptions(repo).map((ref) => (
                            <option key={ref} value={ref} />
                          ))}
                        </datalist>
                        {repo.defaultBaseBranch && repo.baseBranch.trim() !== repo.defaultBaseBranch ? (
                          <button
                            type="button"
                            className="btn btn-xs btn-ghost"
                            title={`Dùng lại nhánh gốc của repo: ${repo.defaultBaseBranch}`}
                            onClick={() =>
                              setRepos((current) =>
                                updateRepoFormAt(current, index, (item) => ({
                                  ...item,
                                  baseBranch: item.defaultBaseBranch,
                                })),
                              )
                            }
                          >
                            Mặc định
                          </button>
                        ) : null}
                      </div>
                      {status.invalidBase ? (
                        <p className="mt-1 text-[11px] text-bad">Nhánh gốc không hợp lệ (vd: origin/develop, origin/staging)</p>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>

          <div className="space-y-3 border-t border-[#EBEBEB] pt-3 dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <span className="text-[12.5px] font-medium text-[#111111] dark:text-zinc-100">
                  Chế độ Prompt AI (Self-Verifying)
                </span>
                {isBugIssue ? (
                  <p className="text-[11px] text-[#B45309] dark:text-amber-300">
                    Đề xuất <strong>Nghiêm ngặt</strong> vì ticket này là Bug / Re-open (bắt buộc Reproduce First).
                  </p>
                ) : (
                  <p className="text-[11px] text-[#71717A] dark:text-zinc-400">
                    Ép AI tự build, tự start BE→FE, tự test thật, tự sửa tối đa 3 vòng và ghi báo cáo bằng chứng.
                  </p>
                )}
              </div>
              <SlidingTabs
                variant="pill"
                value={promptProfile}
                onChange={(val) => handleSelectPromptProfile(val as PromptProfile)}
                ariaLabel="Chế độ kiểm chứng cho kickoff prompt"
                options={[
                  { id: 'light', label: 'Nhanh' },
                  { id: 'standard', label: 'Chuẩn (Tự Start & Test)' },
                  { id: 'strict', label: 'Nghiêm ngặt (Repro)' },
                ]}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={`acceptance-criteria-${issueKey}`} className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#3F3F46] dark:text-zinc-300">
                  <ListChecks size={14} strokeWidth={1.5} className="text-[#52525B]" />
                  <span>Tiêu chí test bắt buộc (tùy chọn, mỗi dòng 1 kịch bản)</span>
                </label>
                <button
                  type="button"
                  onClick={handleExtractCriteria}
                  className="btn btn-xs btn-soft"
                  title="Tự trích các dòng checklist / gạch đầu dòng từ Mô tả Jira và Ghi chú"
                >
                  <Plus size={11} strokeWidth={1.5} />
                  <span>Lấy checklist từ mô tả / Ghi chú task</span>
                </button>
              </div>
              <textarea
                id={`acceptance-criteria-${issueKey}`}
                rows={3}
                value={acceptanceCriteriaText}
                onChange={(event) => setAcceptanceCriteriaText(event.target.value)}
                placeholder={'Ví dụ:\nGửi trùng X-Idempotency-Key phải trả đúng bản ghi cũ (200 OK)\nBấm đúp nút Lưu không tạo 2 bản ghi\nSố lượng âm phải trả 400 Bad Request kèm thông báo tiếng Việt'}
                className="field min-h-[68px] resize-y text-[12px] leading-relaxed"
              />
              {acceptanceCriteria.length > 0 ? (
                <p className="text-[11px] tabular-nums text-[#71717A] dark:text-zinc-400">
                  Sẽ nhúng {acceptanceCriteria.length} tiêu chí `[ ]` vào `kickoff-prompt.md` và template `verification-report.md` (đã qua Secret Guard).
                </p>
              ) : null}
            </div>
          </div>
        </section>

        {/* Verification Report Gate (No Proof = Not Done) */}
        <section className="rounded-[14px] border border-[#EBEBEB] bg-[#F5F5F5] px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#111111] dark:text-zinc-100">
                {verificationReport?.exists && verificationReport.status === 'PASS' ? (
                  <CheckCircle2 size={14} strokeWidth={1.5} className="text-[#166534] dark:text-emerald-400" />
                ) : verificationReport?.exists ? (
                  <ShieldAlert size={14} strokeWidth={1.5} className="text-[#92400E] dark:text-amber-400" />
                ) : (
                  <FileText size={14} strokeWidth={1.5} className="text-[#52525B]" />
                )}
                <span>Bằng chứng AI Tự Test</span>
              </span>
              {verificationReport?.exists ? (
                <>
                  <StatusBadge
                    tone={
                      verificationReport.status === 'PASS'
                        ? 'success'
                        : verificationReport.status === 'BLOCKED'
                          ? 'danger'
                          : 'warning'
                    }
                  >
                    {verificationReport.status ?? 'UNKNOWN'}
                  </StatusBadge>
                  {verificationReport.totalChecks > 0 ? (
                    <span className="rounded-full border border-[#E4E4E7] bg-white px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#3F3F46] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                      {verificationReport.checkedCount}/{verificationReport.totalChecks} kiểm chứng
                    </span>
                  ) : null}
                  {verificationReport.screenshots && verificationReport.screenshots.length > 0 ? (
                    <span className="rounded-full border border-[#BAE6FD] bg-[#F0F9FF] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#0369A1] dark:border-sky-500/30 dark:bg-sky-950/30 dark:text-sky-300">
                      {verificationReport.screenshots.length} ảnh UI
                    </span>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                    <span className={`rounded px-1.5 py-0.5 ${verificationReport.sections.build ? 'bg-[#F0FDF4] text-[#166534] dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-[#EAEAEA] text-[#71717A] dark:bg-zinc-800 dark:text-zinc-500'}`}>Build</span>
                    <span className={`rounded px-1.5 py-0.5 ${verificationReport.sections.test ? 'bg-[#F0FDF4] text-[#166534] dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-[#EAEAEA] text-[#71717A] dark:bg-zinc-800 dark:text-zinc-500'}`}>Test</span>
                    <span className={`rounded px-1.5 py-0.5 ${verificationReport.sections.runtime ? 'bg-[#F0FDF4] text-[#166534] dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-[#EAEAEA] text-[#71717A] dark:bg-zinc-800 dark:text-zinc-500'}`}>Runtime</span>
                    <span className={`rounded px-1.5 py-0.5 ${verificationReport.sections.edgeCases ? 'bg-[#F0FDF4] text-[#166534] dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-[#EAEAEA] text-[#71717A] dark:bg-zinc-800 dark:text-zinc-500'}`}>Edge Cases</span>
                    <span className={`rounded px-1.5 py-0.5 ${verificationReport.sections.bugsFixed ? 'bg-[#FFFBEB] text-[#92400E] dark:bg-amber-950/40 dark:text-amber-300' : 'bg-[#EAEAEA] text-[#71717A] dark:bg-zinc-800 dark:text-zinc-500'}`}>Bug tự bắt</span>
                  </div>
                </>
              ) : (
                <StatusBadge tone="neutral">Chưa có verification-report.md</StatusBadge>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={checkingReport}
                onClick={() => void loadVerificationReport(folderKey, false)}
                className="btn btn-xs bg-white dark:bg-zinc-950"
              >
                <RefreshCw size={12} strokeWidth={1.5} className={checkingReport ? 'animate-spin' : ''} />
                <span>Kiểm tra lại</span>
              </button>
              {verificationReport?.exists && verificationReport.previewMarkdown ? (
                <button
                  type="button"
                  onClick={() => setReportModalOpen(true)}
                  className="btn btn-xs btn-soft"
                >
                  Xem báo cáo
                </button>
              ) : null}
            </div>
          </div>
          {verificationReport?.error ? (
            <p className="mt-1.5 text-[11px] text-[#B91C1C] dark:text-red-400">{verificationReport.error}</p>
          ) : null}
        </section>

        {/* Section 4: Spec & Kickoff Preview */}
        {/* Section 4: Spec & Kickoff Preview */}
        {taskNotes.length > 0 ? (
          <section className="rounded-[14px] bg-[#F5F5F5] px-3.5 py-2.5 dark:bg-zinc-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#111111] dark:text-zinc-100">
                <DevNotesIcon size={13} strokeWidth={1.5} className="text-[#52525B]" />
                <span>Gắn ghi chú từ Dev Notes vào {tab === 'kickoff' ? 'kickoff-prompt.md' : 'spec.md'}</span>
              </span>
              <div className="flex flex-wrap gap-1.5">
                {taskNotes.slice(0, 5).map((note) => (
                  <button
                    key={note.id}
                    type="button"
                    disabled={attachingNoteId === note.id}
                    onClick={() => {
                      setAttachingNoteId(note.id)
                      void appendNoteToTaskPack({
                        folderKey: context.folderKey,
                        targetFile: tab === 'kickoff' ? 'kickoff-prompt.md' : 'spec.md',
                        title: note.title,
                        body: note.body,
                      })
                        .then((res) => {
                          onNotify(
                            `Đã gắn vào ${res.folderKey}/${res.targetFile}${res.secretsRedacted ? ' (đã che secret)' : ''}`,
                            'ok',
                          )
                          if (tab === 'spec' && specDraft) {
                            setSpecDraft((prev) => `${prev.trimEnd()}\n\n${res.appendedMarkdown}\n`)
                          }
                        })
                        .catch(() => {
                          const extra = note.body.trim() ? `- **${note.title}**\n${note.body.trim()}` : `- ${note.title}`
                          setNotes((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${extra}` : extra))
                          onNotify('Chưa xuất file Task Pack — đã nối ghi chú vào mục "Ghi chú bổ sung" trước khi xuất.', 'ok')
                        })
                        .finally(() => setAttachingNoteId(null))
                    }}
                    className="btn btn-xs bg-white dark:bg-zinc-950"
                    title={note.title}
                  >
                    <Plus size={11} />
                    <span className="max-w-[180px] truncate">{note.title}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>
        ) : null}

        {/* Local Task Knowledge Graph — Related AI Tasks */}
        <section className="rounded-[14px] border border-[#EBEBEB] bg-[#F5F5F5] px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#111111] dark:text-zinc-100">
                <Database size={14} strokeWidth={1.5} className="text-[#52525B]" />
                <span>Liên kết Task liên quan trong .ai/</span>
              </span>
              {relatedState ? (
                <span className="rounded-full border border-[#E4E4E7] bg-white px-2 py-0.5 text-[10.5px] font-medium tabular-nums text-[#52525B] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                  {selectedRelatedKeys.length}/{relatedState.matches.length} đã chọn · {relatedState.indexTotal} task trong index
                </span>
              ) : null}
              {relatedState?.dossierAvailable && relatedState.dossierGroupKey ? (
                <label className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#BAE6FD] bg-[#F0F9FF] px-2 py-0.5 text-[10.5px] font-medium text-[#0369A1] dark:border-sky-500/30 dark:bg-sky-950/30 dark:text-sky-300">
                  <input
                    type="checkbox"
                    checked={includeParentDossier}
                    onChange={(event) => setIncludeParentDossier(event.target.checked)}
                    className="h-3 w-3"
                  />
                  <span>Kèm Hồ sơ US/Epic {relatedState.dossierGroupKey}</span>
                </label>
              ) : null}
            </div>
            <button
              type="button"
              disabled={rebuildingGraph || loadingRelated}
              onClick={() => void handleRebuildKnowledge()}
              className="btn btn-xs bg-white dark:bg-zinc-950"
              title="Quét lại toàn bộ thư mục .ai/tasks/* (chỉ đọc) để cập nhật data/task-graph.json và xuất dossier.md"
            >
              <RefreshCw size={12} strokeWidth={1.5} className={rebuildingGraph || loadingRelated ? 'animate-spin' : ''} />
              <span>Quét lại .ai/</span>
            </button>
          </div>

          {relatedState && relatedState.matches.length > 0 ? (
            <ul className="mt-2 space-y-1.5">
              {relatedState.matches.slice(0, 6).map((match) => {
                const checked = selectedRelatedKeys.includes(match.entry.folderKey)
                return (
                  <li
                    key={match.entry.folderKey}
                    className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[#E4E4E7] bg-white px-2.5 py-1.5 text-[12px] dark:border-zinc-800 dark:bg-zinc-950"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) => {
                        setSelectedRelatedKeys((prev) =>
                          event.target.checked
                            ? prev.includes(match.entry.folderKey)
                              ? prev
                              : [...prev, match.entry.folderKey]
                            : prev.filter((key) => key !== match.entry.folderKey),
                        )
                      }}
                      aria-label={`Nhúng ngữ cảnh ${match.entry.issueKey}`}
                    />
                    <span className="font-mono text-[11.5px] font-semibold text-[#111111] dark:text-zinc-100">
                      {match.entry.issueKey}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[#3F3F46] dark:text-zinc-300" title={match.entry.summary}>
                      {match.entry.summary}
                    </span>
                    <span className="shrink-0 rounded bg-[#F5F5F5] px-1.5 py-0.5 text-[10.5px] tabular-nums text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                      {match.score}đ
                    </span>
                    {match.reasons.slice(0, 2).map((reason) => (
                      <span
                        key={reason}
                        className="shrink-0 rounded-full border border-[#E4E4E7] bg-[#FAFAFA] px-2 py-0.5 text-[10.5px] text-[#52525B] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                      >
                        {reason}
                      </span>
                    ))}
                    {match.entry.hasHandover ? (
                      <button
                        type="button"
                        onClick={() => void handleOpenHandover(match.entry.folderKey)}
                        className="shrink-0 rounded-full border border-[#BBF7D0] bg-[#F0FDF4] px-2 py-0.5 text-[10.5px] font-medium text-[#166534] hover:opacity-85 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-300"
                        title="Xem nhanh nội dung handover.md"
                      >
                        Có Handover ✓
                      </button>
                    ) : (
                      <StatusBadge tone="neutral">Chỉ có Spec</StatusBadge>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="mt-1.5 text-[11.5px] text-[#71717A] dark:text-zinc-400">
              {loadingRelated
                ? 'Đang tìm task liên quan trong data/task-graph.json...'
                : 'Chưa phát hiện task cũ liên quan — bấm "Quét lại .ai/" để lập chỉ mục các task pack trước đây.'}
            </p>
          )}
        </section>

        <section className="panel overflow-hidden">
          <div className="flex min-h-[38px] items-center gap-2 border-b border-[var(--tab-underline-border)] px-3.5">
            <SlidingTabs
              variant="underline"
              inline
              value={tab}
              onChange={setTab}
              ariaLabel="Xem trước tệp Task Pack"
              options={[
                { id: 'spec', label: 'spec.md' },
                { id: 'kickoff', label: 'kickoff-prompt.md' },
              ]}
            />
            {previewing ? <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--faint)]" /> : null}
            {previewError ? (
              <span className="min-w-0 truncate text-[11px] text-bad" title={previewError}>
                {previewError}
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost ml-auto shrink-0"
              onClick={() => {
                specTouched.current = false
                setSpecEdited(false)
                setPreviewNonce((value) => value + 1)
              }}
            >
              Tạo lại spec từ dữ liệu
            </button>
          </div>
          {tab === 'spec' ? (
            <textarea
              key="spec"
              value={specDraft}
              onChange={(event) => {
                specTouched.current = true
                setSpecEdited(true)
                setSpecDraft(event.target.value)
              }}
              spellCheck={false}
              className="editor panel-enter"
            />
          ) : (
            <pre key="kickoff" className="editor panel-enter overflow-auto whitespace-pre-wrap">{kickoffDraft || 'Đang tạo kickoff...'}</pre>
          )}
        </section>
      </div>

      {/* Thanh thao tác luôn hiện ở đáy pane; chỉ pane-body phía trên cuộn. */}
      <footer className="action-bar sticky bottom-0 z-10 flex shrink-0 flex-wrap items-center gap-2 border-t border-[#EBEBEB] bg-white px-4 py-2">
        <button type="button" disabled={busy !== null} onClick={() => void exportPack(false)} className="btn">
          {busy === 'pack' ? 'Đang ghi...' : 'Chỉ xuất Task Pack'}
        </button>
        <button type="button" disabled={busy !== null} onClick={() => void exportPack(true)} className="btn">
          {busy === 'both' ? 'Đang chạy...' : 'Xuất Task Pack + Tạo nhánh Git'}
        </button>
        <button type="button" onClick={() => onCopy(kickoffDraft, 'Đã copy kickoff prompt')} className="btn btn-ghost">
          Copy Kickoff Prompt
        </button>
      </footer>

      <ConfirmModal
        open={resetConfirmOpen}
        title="Đặt lại bản nháp?"
        message={`Bỏ các chỉnh sửa đang soạn cho ${issueKey} (mô tả, spec, ghi chú, ảnh dán, tài liệu, cấu hình repo) và lấy lại dữ liệu gốc từ Jira và cấu hình repo. Không thể hoàn tác.`}
        confirmLabel="Đặt lại"
        onConfirm={resetToServer}
        onCancel={() => setResetConfirmOpen(false)}
      />

      {handoverPreview && handoverPreview.markdown
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Handover ${handoverPreview.folderKey}`}
              className="fixed inset-0 z-[135] flex items-center justify-center bg-black/50 p-4"
              onClick={() => setHandoverPreview(null)}
            >
              <div
                className="panel-enter flex max-h-[80vh] w-full max-w-[720px] flex-col overflow-hidden rounded-[16px] border border-[#E4E4E7] bg-white dark:border-zinc-800 dark:bg-zinc-950"
                onClick={(event) => event.stopPropagation()}
              >
                <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <div className="min-w-0">
                    <h3 className="truncate text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
                      Handover — {handoverPreview.folderKey}
                    </h3>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                      {handoverPreview.path}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      className="btn btn-xs btn-soft"
                      onClick={() => onCopy(handoverPreview.markdown ?? '', 'Đã copy handover.md')}
                    >
                      Copy Markdown
                    </button>
                    <button
                      type="button"
                      aria-label="Đóng xem handover"
                      onClick={() => setHandoverPreview(null)}
                      className="icon-btn icon-btn-sm"
                    >
                      <X size={16} strokeWidth={1.5} />
                    </button>
                  </div>
                </header>
                <div className="scroll-stable min-h-0 flex-1 overflow-y-auto p-4">
                  <pre className="whitespace-pre-wrap break-words rounded-[12px] border border-[#EBEBEB] bg-[#FAFAFA] p-3.5 font-mono text-[12px] leading-relaxed text-[#18181B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100">
                    {handoverPreview.markdown}
                  </pre>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {reportModalOpen && verificationReport?.previewMarkdown
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Verification Report ${verificationReport.folderKey}`}
              className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4"
              onClick={() => setReportModalOpen(false)}
            >
              <div
                className="panel-enter flex max-h-[82vh] w-full max-w-[760px] flex-col overflow-hidden rounded-[16px] border border-[#E4E4E7] bg-white dark:border-zinc-800 dark:bg-zinc-950"
                onClick={(event) => event.stopPropagation()}
              >
                <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
                        Verification Report — {verificationReport.folderKey}
                      </h3>
                      <StatusBadge
                        tone={
                          verificationReport.status === 'PASS'
                            ? 'success'
                            : verificationReport.status === 'BLOCKED'
                              ? 'danger'
                              : 'warning'
                        }
                      >
                        {verificationReport.status ?? 'UNKNOWN'}
                      </StatusBadge>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                      {verificationReport.path}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      className="btn btn-xs btn-soft"
                      onClick={() => onCopy(verificationReport.previewMarkdown ?? '', 'Đã copy verification-report.md')}
                    >
                      Copy Markdown
                    </button>
                    <button
                      type="button"
                      aria-label="Đóng báo cáo kiểm chứng"
                      onClick={() => setReportModalOpen(false)}
                      className="icon-btn icon-btn-sm"
                    >
                      <X size={16} strokeWidth={1.5} />
                    </button>
                  </div>
                </header>
                <div className="scroll-stable min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                  {verificationReport.screenshots && verificationReport.screenshots.length > 0 ? (
                    <div className="space-y-2">
                      <h4 className="text-[12px] font-semibold text-[#27272A] dark:text-zinc-200">
                        Ảnh chụp bằng chứng UI Mobile ({verificationReport.screenshots.length})
                      </h4>
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                        {verificationReport.screenshots.map((shot) => {
                          const safeSrc = toSafeImageSrc(shot.url)
                          if (!safeSrc) return null
                          return (
                            <button
                              key={shot.filename}
                              type="button"
                              onClick={() => openAdHocZoom(safeSrc, shot.label)}
                              className="group flex flex-col overflow-hidden rounded-[12px] border border-[#EBEBEB] bg-[#FAFAFA] text-left transition-colors hover:border-[#A1A1AA] dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-600"
                              title={`Phóng to ${shot.label}`}
                            >
                              <div className="relative flex h-40 w-full items-center justify-center overflow-hidden bg-white p-2 dark:bg-zinc-950">
                                <img
                                  src={safeSrc}
                                  alt={shot.label}
                                  className="max-h-full max-w-full rounded object-contain"
                                  loading="lazy"
                                />
                                <span className="absolute right-1.5 bottom-1.5 inline-flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white opacity-0 transition-opacity group-hover:opacity-100">
                                  <Maximize2 size={10} strokeWidth={1.5} />
                                  Xem lớn
                                </span>
                              </div>
                              <span className="truncate px-2.5 py-1.5 text-[11px] font-medium text-[#3F3F46] dark:text-zinc-300">
                                {shot.label}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                  <pre className="whitespace-pre-wrap break-words rounded-[12px] border border-[#EBEBEB] bg-[#FAFAFA] p-3.5 font-mono text-[12px] leading-relaxed text-[#18181B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100">
                    {verificationReport.previewMarkdown}
                  </pre>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* Image Lightbox Modal */}
      {activeLightbox && safeLightboxImgSrc
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={activeLightbox.title}
              className="fixed inset-0 z-[140] flex flex-col bg-black/85 text-white"
              onClick={() => {
                setLightboxIndex(null)
                setAdHocLightbox(null)
              }}
            >
              <header
                className="flex shrink-0 items-center justify-between gap-3 border-b border-white/15 px-5 py-3"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="min-w-0">
                  <p className="truncate text-[13.5px] font-semibold">{activeLightbox.title}</p>
                  <p className="truncate text-[11.5px] text-white/70">
                    {activeLightbox.subtitle}
                    {lightboxIndex !== null && galleryItems.length > 1
                      ? ` · Ảnh ${lightboxIndex + 1}/${galleryItems.length} (phím ← / →)`
                      : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setLightboxActualSize((cur) => !cur)}
                    className="rounded-full border border-white/25 bg-white/10 px-3 py-1 text-[12px] font-medium hover:bg-white/20"
                  >
                    {lightboxActualSize ? 'Thu vừa khung' : 'Kích thước gốc 100%'}
                  </button>
                  {safeLightboxLinkHref ? (
                    <a
                      href={safeLightboxLinkHref}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-full border border-white/25 bg-white/10 px-3 py-1 text-[12px] font-medium hover:bg-white/20"
                    >
                      Mở tab mới
                    </a>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setLightboxIndex(null)
                      setAdHocLightbox(null)
                    }}
                    aria-label="Đóng xem ảnh"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/10 hover:bg-white/25"
                  >
                    <X size={18} strokeWidth={1.5} />
                  </button>
                </div>
              </header>

              <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
                {lightboxIndex !== null && galleryItems.length > 1 ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      setLightboxIndex((cur) => (cur == null ? null : (cur - 1 + galleryItems.length) % galleryItems.length))
                    }}
                    aria-label="Ảnh trước"
                    className="fixed left-4 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/30"
                  >
                    <ChevronLeft size={20} strokeWidth={1.5} />
                  </button>
                ) : null}

                <img
                  src={safeLightboxImgSrc}
                  alt={activeLightbox.title}
                  onClick={(event) => event.stopPropagation()}
                  className={
                    lightboxActualSize
                      ? 'max-w-none rounded-md border border-white/15 bg-white'
                      : 'max-h-full max-w-full rounded-md border border-white/15 bg-white object-contain'
                  }
                />

                {lightboxIndex !== null && galleryItems.length > 1 ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      setLightboxIndex((cur) => (cur == null ? null : (cur + 1) % galleryItems.length))
                    }}
                    aria-label="Ảnh tiếp theo"
                    className="fixed right-4 top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/30"
                  >
                    <ChevronRight size={20} strokeWidth={1.5} />
                  </button>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}

      {workflowState?.enabled ? (
        <ActionReviewDrawer
          open={drawerOpen}
          initialTab={drawerTab}
          focusAction={drawerFocusAction}
          state={workflowState}
          parentKey={context.parent?.key ?? null}
          onClose={() => setDrawerOpen(false)}
          onStateUpdated={(next) => setWorkflowState(next)}
          onRefreshState={refreshWorkflowState}
          onJiraMutated={onJiraMutated}
          onNotify={onNotify}
        />
      ) : null}
    </section>
  )
}
