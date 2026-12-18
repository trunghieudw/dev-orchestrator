import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileJson,
  FolderSync,
  ListTree,
  Loader2,
  Merge,
  Plus,
  Radio,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Split,
  Square,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createBulkSubtasks,
  errorText,
  getBreakdownSyncState,
  getSubtaskCreateMeta,
  markBreakdownSyncApplied,
  saveBreakdownPromptFile,
  searchAssignableUsers,
} from '../api/client'
import type {
  AssigneeTarget,
  BreakdownSyncState,
  CurrentJiraUser,
  ExistingSubtaskSummary,
  SubtaskCreateMeta,
  TaskContext,
  WorklogAuthor,
} from '../types'
import { jiraStatusTone } from '../semantic'
import { toSafeHttpUrl } from '../utils/safe-url'
import {
  BREAKDOWN_SCOPES,
  applyScopePrefix,
  buildSampleBreakdownJson,
  buildUsBreakdownPrompt,
  estimateTextToHours,
  evaluateBreakdownSyncPoll,
  exceedsOneDayEstimate,
  findPotentialDuplicateSubtask,
  formatHoursCompact,
  inferDefaultScopesFromContext,
  mergeBreakdownDraftRows,
  parseBreakdownAgentOutput,
  redactDraftRowSecrets,
  scanDraftRowSecrets,
  shouldMarkSyncHashApplied,
  shouldTriggerAutoCreateFromSync,
  splitBreakdownDraftRow,
  type BreakdownDraftRow,
  type BreakdownScope,
} from '../utils/us-breakdown'
import { isSubtaskAlreadyClosed } from '../utils/merge-subtasks'
import { MergeExistingSubtasksCard } from './MergeExistingSubtasksCard'
import { SelectDropdown } from './SelectDropdown'
import { StatusBadge } from './StatusBadge'

type Props = {
  context: TaskContext
  currentUser: CurrentJiraUser | null
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onCopy: (text: string, successMessage?: string) => void
  onOpenTask: (key: string) => void
  onSubtasksCreated: () => void
}

function defaultAssigneeFromCurrentUser(user: CurrentJiraUser | null): AssigneeTarget | null {
  if (!user?.name) return null
  return {
    name: user.name,
    displayName: user.displayName ?? user.name,
  }
}

export function UsBreakdownPanel({
  context,
  currentUser,
  onNotify,
  onCopy,
  onOpenTask,
  onSubtasksCreated,
}: Props) {
  const parentKey = context.issue.key
  const folderKey = context.folderKey
  const [meta, setMeta] = useState<SubtaskCreateMeta | null>(null)
  const [metaLoading, setMetaLoading] = useState(false)
  const [metaError, setMetaError] = useState<string | null>(null)

  const [scopes, setScopes] = useState<BreakdownScope[]>(() => inferDefaultScopesFromContext(context))
  const [extraInstruction, setExtraInstruction] = useState('')
  const [showPromptPreview, setShowPromptPreview] = useState(false)
  const [savingPrompt, setSavingPrompt] = useState(false)

  // 2-way .ai/tasks sync state
  const [autoCreateEnabled, setAutoCreateEnabled] = useState(true)
  const [watchingSync, setWatchingSync] = useState(false)
  const [syncChecking, setSyncChecking] = useState(false)
  const [syncState, setSyncState] = useState<BreakdownSyncState | null>(null)
  const [agentCommand, setAgentCommand] = useState<string | null>(null)
  const [autoCreateStatus, setAutoCreateStatus] = useState<string | null>(null)

  const [rawInput, setRawInput] = useState('')
  const [parseError, setParseError] = useState<string | null>(null)
  const [parseWarnings, setParseWarnings] = useState<string[]>([])
  const [rows, setRows] = useState<BreakdownDraftRow[]>([])
  const [expandedRowIds, setExpandedRowIds] = useState<Record<string, boolean>>({})

  const [issueTypeId, setIssueTypeId] = useState<string>('')
  const [inheritComponents, setInheritComponents] = useState(true)
  const [inheritPriority, setInheritPriority] = useState(true)
  const [assigneeMode, setAssigneeMode] = useState<'me' | 'unassigned' | 'custom'>(() =>
    currentUser?.name ? 'me' : 'unassigned',
  )
  const [customAssignee, setCustomAssignee] = useState<AssigneeTarget | null>(null)
  const [assigneeQuery, setAssigneeQuery] = useState('')
  const [assigneeResults, setAssigneeResults] = useState<WorklogAuthor[]>([])
  const [assigneeSearching, setAssigneeSearching] = useState(false)

  const [submitting, setSubmitting] = useState(false)
  const [lastBatchSummary, setLastBatchSummary] = useState<{ created: number; failed: number } | null>(null)
  const [selectedExistingKeys, setSelectedExistingKeys] = useState<string[]>([])
  const [mergePreviewKeys, setMergePreviewKeys] = useState<string[] | null>(null)

  const mountedKeyRef = useRef(parentKey)
  const baselineHashRef = useRef<string | null>(null)
  const lastLoadedHashRef = useRef<string | null>(null)
  const activeSyncHashRef = useRef<string | null>(null)
  const processedHashesRef = useRef<Set<string>>(new Set())
  const submittingRef = useRef(false)
  const rowsRef = useRef<BreakdownDraftRow[]>(rows)
  rowsRef.current = rows

  const loadMeta = useCallback(async () => {
    setMetaLoading(true)
    setMetaError(null)
    try {
      const data = await getSubtaskCreateMeta(parentKey)
      if (mountedKeyRef.current !== parentKey) return
      setMeta(data)
      setIssueTypeId((prev) => {
        if (prev && data.subtaskIssueTypes.some((t) => t.id === prev)) return prev
        return data.defaultIssueTypeId ?? data.subtaskIssueTypes[0]?.id ?? ''
      })
    } catch (error) {
      if (mountedKeyRef.current !== parentKey) return
      setMetaError(errorText(error))
    } finally {
      if (mountedKeyRef.current === parentKey) setMetaLoading(false)
    }
  }, [parentKey])

  useEffect(() => {
    mountedKeyRef.current = parentKey
    void loadMeta()
  }, [loadMeta, parentKey])

  useEffect(() => {
    if (assigneeMode !== 'custom') return
    const q = assigneeQuery.trim()
    const timer = window.setTimeout(() => {
      setAssigneeSearching(true)
      void searchAssignableUsers(parentKey, q)
        .then((res) => setAssigneeResults(res.users))
        .catch(() => setAssigneeResults([]))
        .finally(() => setAssigneeSearching(false))
    }, 240)
    return () => window.clearTimeout(timer)
  }, [assigneeMode, assigneeQuery, parentKey])

  const existingSubtasks = useMemo<ExistingSubtaskSummary[]>(() => {
    return meta?.existingSubtasks ?? context.subtasks ?? []
  }, [context.subtasks, meta?.existingSubtasks])

  const inheritedComponents = useMemo<string[]>(() => {
    return meta?.inheritedComponents ?? context.issue.components ?? []
  }, [context.issue.components, meta?.inheritedComponents])

  const inheritedPriority = useMemo<string | null>(() => {
    return meta?.inheritedPriority ?? context.issue.priority ?? null
  }, [context.issue.priority, meta?.inheritedPriority])

  const dailyTargetHours = meta?.dailyTargetHours && meta.dailyTargetHours > 0 ? meta.dailyTargetHours : 9

  const promptText = useMemo(() => {
    return buildUsBreakdownPrompt({
      context,
      existingSubtasks,
      scopes,
      extraInstruction,
      inheritedComponents: inheritComponents ? inheritedComponents : [],
      inheritedPriority: inheritPriority ? inheritedPriority : null,
      dailyTargetHours,
    })
  }, [context, dailyTargetHours, existingSubtasks, extraInstruction, inheritComponents, inheritPriority, inheritedComponents, inheritedPriority, scopes])

  const batchDefaultAssignee = useMemo<AssigneeTarget | null>(() => {
    if (assigneeMode === 'me') return defaultAssigneeFromCurrentUser(currentUser)
    if (assigneeMode === 'custom') return customAssignee
    return null
  }, [assigneeMode, currentUser, customAssignee])

  const executeBulkCreate = useCallback(
    async (
      targetRows: BreakdownDraftRow[],
      options?: { sourceContentHash?: string | null; isAuto?: boolean },
    ) => {
      if (submittingRef.current || targetRows.length === 0) return
      if (meta && !meta.canCreate) {
        onNotify(meta.warning || 'Không thể tạo Sub-task trên project này', 'err')
        return
      }

      submittingRef.current = true
      setSubmitting(true)
      setLastBatchSummary(null)
      if (options?.isAuto) {
        setAutoCreateStatus(`Phát hiện file JSON mới từ AI Agent → Đang tự động tạo ${targetRows.length} Sub-task lên Jira...`)
      }

      // Enforce client-side Secret Guard redaction automatically during auto-create (server also redacts)
      const preparedRows = options?.isAuto
        ? targetRows.map((row) => (row.secretWarnings.length > 0 ? redactDraftRowSecrets(row) : row))
        : targetRows

      const targetIds = preparedRows.map((row) => row.id)

      try {
        const result = await createBulkSubtasks(parentKey, {
          issueTypeId: issueTypeId || undefined,
          inheritComponents,
          inheritPriority,
          items: preparedRows.map((row) => ({
            summary: row.summary.trim(),
            description: row.description.trim() || undefined,
            scope: row.scope,
            originalEstimate: row.originalEstimate.trim() || undefined,
            priority: row.priority.trim() || undefined,
            components: row.components.length > 0 ? row.components : undefined,
            labels: row.labels.length > 0 ? row.labels : undefined,
            assignee: row.assignee ?? batchDefaultAssignee,
          })),
        })

        const resultByRowId = new Map(
          result.results.map((item) => [targetIds[item.index]!, item]),
        )

        const applyResultsToRows = (current: BreakdownDraftRow[]): BreakdownDraftRow[] =>
          current.map((row) => {
            const matched = resultByRowId.get(row.id)
            if (!matched) return row
            if (matched.ok) {
              return {
                ...row,
                selected: false,
                createdKey: matched.key ?? null,
                createdUrl: matched.url ?? null,
                estimateApplied: matched.estimateApplied ?? null,
                estimateWarning: matched.estimateWarning ?? null,
                error: null,
              }
            }
            return {
              ...row,
              selected: true,
              error: matched.error ?? 'Tạo Sub-task thất bại',
            }
          })

        const projectedRows = applyResultsToRows(rowsRef.current)
        setRows(applyResultsToRows)

        const createdKeys = result.results
          .filter((item) => item.ok && item.key)
          .map((item) => item.key!)
        const allCreatedKeys = [
          ...new Set(
            projectedRows
              .map((row) => row.createdKey)
              .filter((key): key is string => Boolean(key)),
          ),
        ]
        const remainingPendingAfter = projectedRows.filter(
          (row) => !row.createdKey && row.duplicateOf === null && row.summary.trim().length > 0,
        ).length

        const hashToMark = options?.sourceContentHash ?? activeSyncHashRef.current
        if (
          hashToMark &&
          shouldMarkSyncHashApplied({
            createdCount: result.createdCount,
            failedCount: result.failedCount,
            remainingPendingCount: remainingPendingAfter,
          })
        ) {
          processedHashesRef.current.add(hashToMark)
          void markBreakdownSyncApplied({
            folderKey,
            issueKey: parentKey,
            contentHash: hashToMark,
            createdKeys: allCreatedKeys.length > 0 ? allCreatedKeys : createdKeys,
          })
            .then(() => {
              setSyncState((prev) =>
                prev && prev.contentHash === hashToMark
                  ? {
                      ...prev,
                      alreadyApplied: true,
                      appliedKeys: allCreatedKeys.length > 0 ? allCreatedKeys : createdKeys,
                      appliedAt: new Date().toISOString(),
                    }
                  : prev,
              )
            })
            .catch(() => undefined)
        }

        setLastBatchSummary({ created: result.createdCount, failed: result.failedCount })
        if (result.createdCount > 0) {
          void loadMeta()
          onSubtasksCreated()
        }

        if (options?.isAuto) {
          setWatchingSync(false)
          if (result.failedCount === 0) {
            setAutoCreateStatus(`Đã tự động đồng bộ & tạo xong ${result.createdCount} Sub-task (${createdKeys.join(', ')}) cho ${parentKey}.`)
            onNotify(`Tự động tạo thành công ${result.createdCount} Sub-task cho ${parentKey}`, 'ok')
          } else {
            setAutoCreateStatus(
              `Đã tự động tạo ${result.createdCount}/${result.total} Sub-task (còn ${result.failedCount} dòng lỗi — chưa khóa hash, bạn có thể sửa rồi bấm "Thử lại ${result.failedCount} dòng lỗi").`,
            )
            onNotify(`Tự động tạo ${result.createdCount}/${result.total} Sub-task (${result.failedCount} lỗi — có thể bấm thử lại)`, 'err')
          }
        } else if (result.failedCount === 0) {
          onNotify(`Đã tạo thành công ${result.createdCount} Sub-task cho ${parentKey}`, 'ok')
        } else if (result.createdCount > 0) {
          onNotify(`Đã tạo ${result.createdCount}/${result.total} Sub-task (${result.failedCount} dòng lỗi — sửa rồi bấm Thử lại các dòng lỗi)`, 'err')
        } else {
          onNotify(`Không tạo được Sub-task nào (${result.failedCount} lỗi)`, 'err')
        }
      } catch (error) {
        if (options?.isAuto) {
          setAutoCreateStatus(`Tự động tạo gặp lỗi: ${errorText(error)}`)
        }
        onNotify(errorText(error), 'err')
      } finally {
        submittingRef.current = false
        setSubmitting(false)
      }
    },
    [
      batchDefaultAssignee,
      folderKey,
      inheritComponents,
      inheritPriority,
      issueTypeId,
      loadMeta,
      meta,
      onNotify,
      onSubtasksCreated,
      parentKey,
    ],
  )

  const checkSyncFromDisk = useCallback(
    async (options?: { manual?: boolean; allowAutoCreate?: boolean }) => {
      if (mountedKeyRef.current !== parentKey) return
      if (options?.manual) setSyncChecking(true)
      try {
        const state = await getBreakdownSyncState({ folderKey, issueKey: parentKey })
        if (mountedKeyRef.current !== parentKey) return
        setSyncState(state)

        if (state.error) {
          if (options?.manual) onNotify(state.error, 'err')
          return
        }

        if (!state.exists || !state.rawText?.trim() || !state.contentHash) {
          if (options?.manual) {
            onNotify(`Chưa thấy file ${parentKey}-breakdown-subtasks.json trong .ai/tasks/${folderKey}`, 'err')
          }
          return
        }

        const isNewContent = state.contentHash !== lastLoadedHashRef.current
        if (!isNewContent && !options?.manual) return

        // Evaluate JSON BEFORE mutating UI state so half-written files during background poll retry silently
        const decision = evaluateBreakdownSyncPoll(state.rawText, {
          manual: Boolean(options?.manual),
          existingSubtasks,
          applyPrefix: true,
        })

        if (decision.action === 'retry_silent') {
          return
        }

        if (decision.action === 'show_error') {
          setRawInput(state.rawText)
          setParseError(`File trong .ai/tasks/ chưa phải JSON hợp lệ: ${decision.error}`)
          onNotify(decision.error, 'err')
          return
        }

        setRawInput(state.rawText)
        setParseError(null)
        setParseWarnings(decision.warnings)
        lastLoadedHashRef.current = state.contentHash
        activeSyncHashRef.current = state.contentHash
        rowsRef.current = decision.items
        setRows(decision.items)

        const shouldAuto =
          Boolean(options?.allowAutoCreate) &&
          shouldTriggerAutoCreateFromSync({
            autoCreateArmed: watchingSync && autoCreateEnabled,
            syncState: state,
            baselineHash: baselineHashRef.current,
            processedHashes: processedHashesRef.current,
          })

        if (shouldAuto) {
          processedHashesRef.current.add(state.contentHash)
          const actionable = decision.items.filter((row) => row.selected && row.summary.trim().length > 0)
          if (actionable.length === 0) {
            setWatchingSync(false)
            setAutoCreateStatus('Đã đọc file từ .ai/tasks/ nhưng toàn bộ Sub-task đều trùng với Sub-task đã có trên Jira.')
            onNotify('File phân rã mới không có Sub-task mới nào (trùng toàn bộ với Sub-task hiện có)', 'err')
            return
          }
          void executeBulkCreate(actionable, { sourceContentHash: state.contentHash, isAuto: true })
          return
        }

        if (options?.manual) {
          if (state.alreadyApplied) {
            onNotify(
              `Đã nạp ${decision.items.length} Sub-task từ .ai/tasks/ (file này đã tạo trước đó: ${state.appliedKeys.join(', ')})`,
              'ok',
            )
          } else {
            onNotify(`Đã đồng bộ ${decision.items.length} Sub-task từ .ai/tasks/${folderKey}`, 'ok')
          }
        } else if (watchingSync && !autoCreateEnabled && state.contentHash !== baselineHashRef.current) {
          setWatchingSync(false)
          setAutoCreateStatus(`Đã tự động nạp ${decision.items.length} Sub-task từ .ai/tasks/ — hãy kiểm tra rồi bấm "Tạo Sub-task trên Jira".`)
          onNotify(`Đã nhận file kết quả từ AI Agent (${decision.items.length} Sub-task)`, 'ok')
        }
      } catch (error) {
        if (options?.manual) onNotify(errorText(error), 'err')
      } finally {
        if (options?.manual && mountedKeyRef.current === parentKey) setSyncChecking(false)
      }
    },
    [
      autoCreateEnabled,
      executeBulkCreate,
      existingSubtasks,
      folderKey,
      onNotify,
      parentKey,
      watchingSync,
    ],
  )

  // Initial passive check on mount (loads sync status without firing auto-create on stale files)
  useEffect(() => {
    void getBreakdownSyncState({ folderKey, issueKey: parentKey })
      .then((state) => {
        if (mountedKeyRef.current !== parentKey) return
        setSyncState(state)
      })
      .catch(() => undefined)
  }, [folderKey, parentKey])

  // Active polling + window focus listener while watching `.ai/tasks/`
  useEffect(() => {
    if (!watchingSync) return
    const tick = () => {
      if (submittingRef.current) return
      void checkSyncFromDisk({ manual: false, allowAutoCreate: true })
    }
    const intervalId = window.setInterval(tick, 2500)
    window.addEventListener('focus', tick)
    return () => {
      window.clearInterval(intervalId)
      window.removeEventListener('focus', tick)
    }
  }, [checkSyncFromDisk, watchingSync])

  function toggleScope(scopeId: BreakdownScope) {
    setScopes((current) => {
      const exists = current.includes(scopeId)
      if (exists) {
        const next = current.filter((item) => item !== scopeId)
        return next.length > 0 ? next : ['BE']
      }
      return [...current, scopeId]
    })
  }

  function runParse(sourceText: string, notifyOnSuccess = false) {
    setParseError(null)
    setParseWarnings([])
    setLastBatchSummary(null)
    activeSyncHashRef.current = null
    const parsed = parseBreakdownAgentOutput(sourceText, {
      existingSubtasks,
      applyPrefix: true,
    })
    if (!parsed.ok) {
      setParseError(parsed.error)
      return
    }
    setRows(parsed.items)
    setParseWarnings(parsed.warnings)
    if (notifyOnSuccess) {
      onNotify(`Đã nạp ${parsed.items.length} Sub-task vào bảng xem trước`, 'ok')
    }
  }

  function handleSyncPromptAndWatch() {
    if (savingPrompt) return
    setSavingPrompt(true)
    setAutoCreateStatus(null)
    void saveBreakdownPromptFile({
      folderKey,
      issueKey: parentKey,
      promptMarkdown: promptText,
    })
      .then(async (res) => {
        if (mountedKeyRef.current !== parentKey) return
        setAgentCommand(res.agentCommand)
        // Snapshot current hash on disk before arming watcher so stale old files never misfire
        try {
          const currentDisk = await getBreakdownSyncState({ folderKey, issueKey: parentKey })
          if (mountedKeyRef.current !== parentKey) return
          setSyncState(currentDisk)
          baselineHashRef.current = currentDisk.contentHash ?? null
        } catch {
          baselineHashRef.current = syncState?.contentHash ?? null
        }
        setWatchingSync(true)
        onCopy(
          res.agentCommand,
          autoCreateEnabled
            ? `Đã lưu prompt vào .ai/tasks/${folderKey} & copy lệnh cho AI Agent — sẽ tự tạo Sub-task ngay khi AI ghi xong file JSON`
            : `Đã lưu prompt vào .ai/tasks/${folderKey} & copy lệnh cho AI Agent — đang chờ file kết quả`,
        )
      })
      .catch((error) => {
        onNotify(errorText(error), 'err')
      })
      .finally(() => {
        if (mountedKeyRef.current === parentKey) setSavingPrompt(false)
      })
  }

  function handleInsertSample() {
    const sample = buildSampleBreakdownJson(parentKey, scopes)
    setRawInput(sample)
    runParse(sample, false)
  }

  function updateRow(rowId: string, updater: (row: BreakdownDraftRow) => BreakdownDraftRow) {
    setRows((current) =>
      current.map((row) => {
        if (row.id !== rowId) return row
        const next = updater(row)
        return {
          ...next,
          duplicateOf: findPotentialDuplicateSubtask(next.summary, existingSubtasks),
          secretWarnings: scanDraftRowSecrets(next.summary, next.description),
        }
      }),
    )
  }

  function handleScopeChange(rowId: string, nextScope: BreakdownScope) {
    updateRow(rowId, (row) => {
      const stripped = row.summary.replace(/^\[(?:BE|FE|DB|QA)\]\s*/i, '').trim()
      const nextSummary = nextScope === 'OTHER' ? stripped : applyScopePrefix(stripped, nextScope, true)
      return { ...row, scope: nextScope, summary: nextSummary }
    })
  }

  function handleAddManualRow() {
    const defaultScope: BreakdownScope = scopes[0] ?? 'BE'
    const newRow: BreakdownDraftRow = {
      id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      selected: true,
      scope: defaultScope,
      summary: defaultScope === 'OTHER' ? '' : `[${defaultScope}] `,
      description: '',
      originalEstimate: '2h',
      priority: '',
      components: [],
      labels: [],
      assignee: null,
      duplicateOf: null,
      secretWarnings: [],
    }
    setRows((current) => [...current, newRow])
    setExpandedRowIds((current) => ({ ...current, [newRow.id]: true }))
  }

  function handleRemoveRow(rowId: string) {
    setRows((current) => current.filter((row) => row.id !== rowId))
  }

  function handleMaskAllSecrets() {
    setRows((current) => current.map((row) => (row.secretWarnings.length > 0 ? redactDraftRowSecrets(row) : row)))
    onNotify('Đã che toàn bộ chuỗi nhạy cảm trong danh sách Sub-task', 'ok')
  }

  function handleMergeSelectedRows() {
    const selectedIds = rows
      .filter((row) => !row.createdKey && row.selected)
      .map((row) => row.id)
    if (selectedIds.length < 2) return
    const merged = mergeBreakdownDraftRows(rows, selectedIds, existingSubtasks)
    if (!merged.mergedId) return
    const mergedRow = merged.rows.find((row) => row.id === merged.mergedId)
    setRows(merged.rows)
    setExpandedRowIds((current) => ({ ...current, [merged.mergedId!]: true }))
    if (mergedRow && exceedsOneDayEstimate(mergedRow.originalEstimate, dailyTargetHours)) {
      onNotify(
        `Đã gộp ${selectedIds.length} dòng (${mergedRow.originalEstimate}), lưu ý tổng > 1 ngày (${dailyTargetHours}h) — nên giữ 2 Sub-task`,
        'err',
      )
    } else {
      onNotify(`Đã gộp ${selectedIds.length} dòng thành 1 Sub-task (tự ghép mô tả & cộng dồn estimate)`, 'ok')
    }
  }

  function handleSplitRow(rowId: string) {
    const split = splitBreakdownDraftRow(rows, rowId, existingSubtasks)
    if (!split.splitIds) return
    setRows(split.rows)
    setExpandedRowIds((current) => ({
      ...current,
      [split.splitIds![0]]: true,
      [split.splitIds![1]]: true,
    }))
    onNotify('Đã tách đôi dòng thành 2 Sub-task (tự chia đôi estimate & mô tả)', 'ok')
  }

  const pendingRows = useMemo(() => rows.filter((row) => !row.createdKey), [rows])
  const failedRows = useMemo(
    () => pendingRows.filter((row) => Boolean(row.error) && row.summary.trim().length > 0),
    [pendingRows],
  )
  const selectedPendingRows = useMemo(
    () => pendingRows.filter((row) => row.selected && row.summary.trim().length > 0),
    [pendingRows],
  )
  const totalSelectedHours = useMemo(
    () => selectedPendingRows.reduce((sum, row) => sum + estimateTextToHours(row.originalEstimate), 0),
    [selectedPendingRows],
  )
  const totalSecretRows = useMemo(
    () => rows.filter((row) => !row.createdKey && row.secretWarnings.length > 0).length,
    [rows],
  )
  const createdRowsCount = useMemo(() => rows.filter((row) => Boolean(row.createdKey)).length, [rows])
  const allPendingSelected = pendingRows.length > 0 && pendingRows.every((row) => row.selected)

  return (
    <div className="pane">
      <div className="pane-body scroll-stable space-y-4 p-4">
        {/* Header & Existing Subtasks */}
        <section className="panel space-y-3 p-3.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <ListTree size={16} strokeWidth={1.5} className="shrink-0 text-[var(--muted)]" />
                <h1 className="text-[15px] font-semibold leading-snug text-[var(--text)]">
                  Phân rã US thành Sub-task
                </h1>
                {metaLoading ? <Loader2 size={13} className="animate-spin text-[var(--faint)]" /> : null}
              </div>
              <p className="text-[12px] text-[var(--muted)]">
                Đồng bộ prompt vào <code className="font-mono">.ai/tasks/{folderKey}/</code> để AI Agent quét codebase và ghi file JSON kết quả — Dev Orchestrator tự động nạp & tạo Sub-task gắn cha{' '}
                <strong className="font-mono text-[var(--text)]">{parentKey}</strong>.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void loadMeta()}
                disabled={metaLoading}
                className="btn btn-xs"
                title="Tải lại danh sách Sub-task hiện có và metadata Jira"
              >
                <RefreshCw size={12} strokeWidth={1.5} className={metaLoading ? 'animate-spin' : ''} />
                <span>Làm mới</span>
              </button>
              {toSafeHttpUrl(context.issue.url) ? (
                <a
                  href={toSafeHttpUrl(context.issue.url)}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-xs"
                >
                  <span>Mở US</span>
                  <ExternalLink size={11} strokeWidth={1.5} />
                </a>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--muted)]">
            <span className="truncate font-medium text-[var(--text)]" title={context.issue.summary}>
              {context.issue.summary}
            </span>
            {inheritedPriority ? (
              <StatusBadge tone="neutral" surface="white">
                Priority: {inheritedPriority}
              </StatusBadge>
            ) : null}
            {inheritedComponents.length > 0 ? (
              <StatusBadge tone="neutral" surface="white">
                Components: {inheritedComponents.join(', ')}
              </StatusBadge>
            ) : null}
          </div>

          {metaError ? (
            <div className="callout callout-bad items-center justify-between">
              <span>Không đọc được cấu hình tạo Sub-task từ Jira: {metaError}</span>
              <button type="button" onClick={() => void loadMeta()} className="btn btn-xs shrink-0">
                Thử lại
              </button>
            </div>
          ) : null}

          {meta?.warning ? (
            <div className="flex items-start gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertTriangle size={14} strokeWidth={1.6} className="mt-0.5 shrink-0 text-[#D97706] dark:text-amber-400" />
              <span>{meta.warning}</span>
            </div>
          ) : null}

          {/* Existing subtasks list */}
          <div className="inset space-y-2 p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--muted)]">
                Sub-task đã có trên {parentKey} (<span className="tabular-nums">{existingSubtasks.length}</span>)
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedExistingKeys.length >= 2 ? (
                  <button
                    type="button"
                    disabled={mergePreviewKeys !== null}
                    onClick={() => setMergePreviewKeys(selectedExistingKeys)}
                    className="btn btn-xs btn-primary"
                    title="Gộp các Sub-task đã chọn vào 1 Sub-task Đích và đóng các task dư trên Jira"
                  >
                    <Merge size={12} strokeWidth={1.5} />
                    <span>Gộp {selectedExistingKeys.length} Sub-task đã có</span>
                  </button>
                ) : existingSubtasks.length >= 2 ? (
                  <span className="text-[11px] text-[var(--faint)]">
                    Tick từ 2 Sub-task để gộp lại · tự lọc trùng khi đồng bộ
                  </span>
                ) : (
                  <span className="text-[11px] text-[var(--faint)]">
                    Tự đưa vào Prompt & tự lọc trùng khi đồng bộ
                  </span>
                )}
              </div>
            </div>
            {existingSubtasks.length === 0 ? (
              <p className="text-[12px] text-[var(--faint)]">
                Chưa có Sub-task nào trên US này.
              </p>
            ) : (
              <div className="space-y-1.5">
                {existingSubtasks.map((sub) => {
                  const checked = selectedExistingKeys.includes(sub.key)
                  const closed = isSubtaskAlreadyClosed(sub)
                  return (
                    <div
                      key={sub.key}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] ${closed ? 'opacity-65' : ''}`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        {existingSubtasks.length >= 2 ? (
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={mergePreviewKeys !== null || closed}
                            onChange={(event) => {
                              if (closed) return
                              const next = event.target.checked
                              setSelectedExistingKeys((cur) =>
                                next ? [...new Set([...cur, sub.key])] : cur.filter((k) => k !== sub.key),
                              )
                            }}
                            title={closed ? `${sub.key} đã đóng (${sub.status}) — không thể chọn gộp lại` : `Chọn ${sub.key} để gộp`}
                            aria-label={`Chọn ${sub.key} để gộp`}
                            className="h-3.5 w-3.5 shrink-0 rounded accent-[#111111]"
                          />
                        ) : null}
                        <button
                          type="button"
                          onClick={() => onOpenTask(sub.key)}
                          className="shrink-0 font-mono text-[11.5px] font-semibold text-[#1D8BF1] hover:underline"
                          title={`Mở ${sub.key} trong Task Workspace`}
                        >
                          {sub.key}
                        </button>
                        <span className="min-w-0 truncate text-[var(--text)]" title={sub.summary}>
                          {sub.summary}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {sub.status ? (
                          <StatusBadge tone={jiraStatusTone(sub.status, sub.statusCategory)} surface="white">
                            {sub.status}
                          </StatusBadge>
                        ) : null}
                        {toSafeHttpUrl(sub.url) ? (
                          <a
                            href={toSafeHttpUrl(sub.url)}
                            target="_blank"
                            rel="noreferrer"
                            className="icon-btn icon-btn-sm"
                            title={`Mở ${sub.key} trên Jira`}
                          >
                            <ExternalLink size={11} strokeWidth={1.5} />
                          </a>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
          {mergePreviewKeys && mergePreviewKeys.length >= 2 ? (
            <MergeExistingSubtasksCard
              parentKey={parentKey}
              selectedKeys={mergePreviewKeys}
              defaultIssueTypeId={issueTypeId || meta?.defaultIssueTypeId || null}
              subtaskIssueTypes={meta?.subtaskIssueTypes ?? []}
              defaultAssignee={batchDefaultAssignee}
              onClose={() => setMergePreviewKeys(null)}
              onOpenTask={onOpenTask}
              onNotify={onNotify}
              onMerged={() => {
                setSelectedExistingKeys([])
                void loadMeta()
                onSubtasksCreated()
              }}
            />
          ) : null}
        </section>

        {/* Step 1: Sync Prompt to .ai/tasks/ & Watch for Auto-Create */}
        <section className="panel space-y-3 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#111111] text-[11px] font-semibold text-white dark:bg-zinc-100 dark:text-zinc-950">
                1
              </span>
              <h2 className="section-title">Đồng bộ vào .ai/tasks/ & Chờ AI phân rã</h2>
            </div>
            <span className="text-[11px] text-[var(--faint)]">
              Local-First · 0 gọi LLM ngoài
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] text-[var(--muted)]">Phạm vi & prefix:</span>
            {BREAKDOWN_SCOPES.filter((s) => s.id !== 'OTHER').map((scope) => {
              const active = scopes.includes(scope.id)
              return (
                <button
                  key={scope.id}
                  type="button"
                  onClick={() => toggleScope(scope.id)}
                  className={`btn btn-xs ${active ? 'btn-primary' : ''}`}
                >
                  {scope.prefix}
                </button>
              )
            })}
          </div>

          <label className="label block">
            Ghi chú thêm cho AI Agent (tùy chọn)
            <input
              type="text"
              value={extraInstruction}
              onChange={(event) => setExtraInstruction(event.target.value)}
              placeholder="Ví dụ: Tách riêng migration DB, giữ tương thích API v1, ưu tiên sub-task <= 4h..."
              className="field mt-1"
            />
          </label>

          <label className="inset flex cursor-pointer items-start gap-2.5 px-3 py-2 text-[12px] text-[var(--text)]">
            <input
              type="checkbox"
              checked={autoCreateEnabled}
              onChange={(event) => setAutoCreateEnabled(event.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded accent-[#111111]"
            />
            <span>
              <strong>Tự động tạo Sub-task lên Jira ngay khi AI ghi xong file JSON</strong>{' '}
              <span className="text-[var(--muted)]">
                (tự lọc trùng Sub-task đã có, tự che secret và ghi biên nhận chống tạo đúp vào{' '}
                <code className="font-mono">{parentKey}-breakdown-applied.json</code>)
              </span>
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={savingPrompt}
              onClick={handleSyncPromptAndWatch}
              className="btn btn-primary"
              title={`Lưu ${parentKey}-breakdown-prompt.md vào .ai/tasks/${folderKey}/, copy lệnh gửi AI Agent và tự theo dõi file kết quả`}
            >
              {savingPrompt ? <Loader2 size={14} className="animate-spin" /> : <FolderSync size={14} strokeWidth={1.5} />}
              <span>
                {autoCreateEnabled
                  ? `Đồng bộ .ai/tasks/${folderKey} & Tự tạo khi AI xong`
                  : `Đồng bộ .ai/tasks/${folderKey} & Chờ file JSON`}
              </span>
            </button>
            <button
              type="button"
              onClick={() =>
                onCopy(
                  promptText,
                  `Đã copy toàn bộ Prompt phân rã ${parentKey}`,
                )
              }
              className="btn"
            >
              <Copy size={14} strokeWidth={1.5} />
              <span>Copy toàn bộ Prompt</span>
            </button>
            <button
              type="button"
              onClick={() => setShowPromptPreview((v) => !v)}
              className="btn btn-soft ml-auto"
            >
              {showPromptPreview ? <ChevronDown size={13} strokeWidth={1.5} /> : <ChevronRight size={13} strokeWidth={1.5} />}
              <span>{showPromptPreview ? 'Ẩn prompt' : 'Xem trước prompt'}</span>
            </button>
          </div>

          {watchingSync ? (
            <div className="space-y-2 rounded-[10px] border border-sky-200 bg-sky-50/70 px-3 py-2.5 text-[12px] text-sky-950 dark:border-sky-800/60 dark:bg-sky-950/35 dark:text-sky-100">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-medium">
                  <Radio size={14} strokeWidth={1.6} className="animate-pulse text-sky-600 dark:text-sky-400" />
                  <span>
                    Đang lắng nghe <code className="font-mono">{parentKey}-breakdown-subtasks.json</code>{' '}
                    ({autoCreateEnabled ? 'Tự tạo Auto đang BẬT' : 'Chế độ duyệt trước'})
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={syncChecking}
                    onClick={() => void checkSyncFromDisk({ manual: true, allowAutoCreate: true })}
                    className="btn btn-xs"
                  >
                    <RefreshCw size={11} strokeWidth={1.5} className={syncChecking ? 'animate-spin' : ''} />
                    <span>Kiểm tra ngay</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setWatchingSync(false)}
                    className="btn btn-xs"
                  >
                    <Square size={10} strokeWidth={1.8} />
                    <span>Dừng chờ</span>
                  </button>
                </div>
              </div>
              {agentCommand ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-sky-200/80 bg-white/80 px-2.5 py-1.5 font-mono text-[11px] text-[var(--text)] dark:border-sky-800/50 dark:bg-zinc-900/70">
                  <span className="min-w-0 flex-1 break-all">{agentCommand}</span>
                  <button
                    type="button"
                    onClick={() => onCopy(agentCommand, 'Đã copy lệnh ngắn cho AI Agent')}
                    className="btn btn-xs shrink-0 font-sans"
                  >
                    <Copy size={11} strokeWidth={1.5} />
                    <span>Copy lệnh</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {autoCreateStatus ? (
            <div className="flex items-center justify-between gap-2 rounded-[10px] border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-[12px] text-emerald-900 dark:border-emerald-800/60 dark:bg-emerald-950/35 dark:text-emerald-200">
              <div className="flex items-center gap-2">
                <CheckCircle2 size={14} strokeWidth={1.6} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>{autoCreateStatus}</span>
              </div>
              <button
                type="button"
                onClick={() => setAutoCreateStatus(null)}
                className="icon-btn icon-btn-sm shrink-0"
                aria-label="Đóng thông báo trạng thái đồng bộ"
              >
                <X size={12} strokeWidth={1.5} />
              </button>
            </div>
          ) : null}

          {showPromptPreview ? (
            <pre className="inset max-h-64 overflow-auto whitespace-pre-wrap p-3 font-mono text-[11.5px] leading-relaxed text-[var(--text)]">
              {promptText}
            </pre>
          ) : null}
        </section>

        {/* Step 2: Sync from .ai/tasks/ or Paste JSON & Review */}
        <section className="panel space-y-3 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#111111] text-[11px] font-semibold text-white dark:bg-zinc-100 dark:text-zinc-950">
                2
              </span>
              <h2 className="section-title">Đồng bộ từ .ai/tasks/ hoặc dán JSON & Tạo Sub-task</h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={syncChecking}
                onClick={() => void checkSyncFromDisk({ manual: true, allowAutoCreate: false })}
                className="btn btn-xs"
                title={`Đọc trực tiếp file .ai/tasks/${folderKey}/${parentKey}-breakdown-subtasks.json`}
              >
                {syncChecking ? <Loader2 size={12} className="animate-spin" /> : <FolderSync size={12} strokeWidth={1.5} />}
                <span>Đọc từ .ai/tasks/</span>
              </button>
              <button
                type="button"
                onClick={handleInsertSample}
                className="btn btn-xs"
                title="Chèn JSON mẫu để thử xem trước và chỉnh sửa nhanh"
              >
                <Sparkles size={12} strokeWidth={1.5} />
                <span>Nạp JSON mẫu</span>
              </button>
              {rawInput.trim() ? (
                <button
                  type="button"
                  onClick={() => {
                    setRawInput('')
                    setParseError(null)
                    setParseWarnings([])
                  }}
                  className="btn btn-xs"
                >
                  <X size={12} strokeWidth={1.5} />
                  <span>Xóa ô dán</span>
                </button>
              ) : null}
            </div>
          </div>

          {syncState?.exists ? (
            <div className="inset flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11.5px] text-[var(--muted)]">
              <span className="min-w-0 truncate">
                File trên đĩa: <code className="font-mono text-[var(--text)]">{parentKey}-breakdown-subtasks.json</code>
                {syncState.alreadyApplied && syncState.appliedKeys.length > 0 ? (
                  <> · <span className="text-emerald-700 dark:text-emerald-300">Đã tạo trước đó: {syncState.appliedKeys.join(', ')}</span></>
                ) : (
                  <> · <span className="text-[#1D8BF1]">Có file kết quả sẵn sàng đồng bộ</span></>
                )}
              </span>
              <button
                type="button"
                disabled={syncChecking}
                onClick={() => void checkSyncFromDisk({ manual: true, allowAutoCreate: false })}
                className="btn btn-xs shrink-0"
              >
                Nạp vào bảng
              </button>
            </div>
          ) : null}

          <textarea
            rows={4}
            value={rawInput}
            onChange={(event) => setRawInput(event.target.value)}
            onPaste={(event) => {
              const pasted = event.clipboardData?.getData('text/plain') ?? ''
              if (pasted.includes('{') && pasted.includes('}')) {
                window.setTimeout(() => runParse(pasted, false), 0)
              }
            }}
            placeholder='Hoặc dán trực tiếp câu trả lời của AI Agent (có thể kèm văn bản + khối ```json ... ```) vào đây...'
            className="field font-mono text-[12px]"
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => runParse(rawInput, true)}
              className="btn"
            >
              <FileJson size={14} strokeWidth={1.5} />
              <span>Phân tích JSON</span>
            </button>
            <button
              type="button"
              onClick={handleAddManualRow}
              className="btn"
            >
              <Plus size={14} strokeWidth={1.5} />
              <span>Thêm dòng thủ công</span>
            </button>
            <span className="text-[11.5px] text-[var(--faint)]">
              Tự bóc khối <code>```json</code>, lọc trùng Sub-task & quét Secret Guard.
            </span>
          </div>

          {parseError ? (
            <div className="callout callout-bad">{parseError}</div>
          ) : null}

          {parseWarnings.length > 0 ? (
            <div className="space-y-1 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
              {parseWarnings.map((warn, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <AlertTriangle size={13} strokeWidth={1.6} className="mt-0.5 shrink-0 text-[#D97706] dark:text-amber-400" />
                  <span>{warn}</span>
                </div>
              ))}
            </div>
          ) : null}

          {/* Batch defaults */}
          <div className="inset grid gap-3 p-3 md:grid-cols-2">
            <div className="space-y-2">
              <div className="label">Loại Sub-task & Kế thừa từ US</div>
              <div className="flex flex-wrap items-center gap-2">
                {meta && meta.subtaskIssueTypes.length > 1 ? (
                  <SelectDropdown
                    variant="compact"
                    value={issueTypeId}
                    onChange={setIssueTypeId}
                    ariaLabel="Chọn loại Sub-task trên Jira"
                    options={meta.subtaskIssueTypes.map((t) => ({ value: t.id, label: t.name }))}
                  />
                ) : (
                  <StatusBadge tone="info" surface="white">
                    {meta?.subtaskIssueTypes[0]?.name || 'Sub-task (tự dò Jira)'}
                  </StatusBadge>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-4 text-[12px] text-[var(--text)]">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={inheritComponents}
                    onChange={(event) => setInheritComponents(event.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[#111111]"
                  />
                  <span>
                    Kế thừa Components
                    {inheritedComponents.length > 0 ? ` (${inheritedComponents.join(', ')})` : ''}
                  </span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={inheritPriority}
                    onChange={(event) => setInheritPriority(event.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[#111111]"
                  />
                  <span>
                    Kế thừa Priority{inheritedPriority ? ` (${inheritedPriority})` : ''}
                  </span>
                </label>
              </div>
            </div>

            <div className="space-y-2">
              <div className="label flex items-center gap-1.5">
                <UserCheck size={12} strokeWidth={1.5} />
                <span>Assignee mặc định cho đợt tạo</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={!currentUser?.name}
                  onClick={() => setAssigneeMode('me')}
                  className={`btn btn-xs ${assigneeMode === 'me' ? 'btn-primary' : ''}`}
                >
                  Tôi ({currentUser?.displayName || currentUser?.name || '—'})
                </button>
                <button
                  type="button"
                  onClick={() => setAssigneeMode('unassigned')}
                  className={`btn btn-xs ${assigneeMode === 'unassigned' ? 'btn-primary' : ''}`}
                >
                  Để trống
                </button>
                <button
                  type="button"
                  onClick={() => setAssigneeMode('custom')}
                  className={`btn btn-xs ${assigneeMode === 'custom' ? 'btn-primary' : ''}`}
                >
                  Chọn người khác
                </button>
              </div>
              {assigneeMode === 'custom' ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={assigneeQuery}
                      onChange={(event) => setAssigneeQuery(event.target.value)}
                      placeholder="Tìm tên hoặc username Jira..."
                      className="field text-[12px]"
                    />
                    {assigneeSearching ? <Loader2 size={13} className="shrink-0 animate-spin text-[var(--faint)]" /> : null}
                  </div>
                  {customAssignee ? (
                    <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--muted)]">
                      <span>Đang chọn:</span>
                      <strong className="text-[var(--text)]">
                        {customAssignee.displayName || customAssignee.name}
                      </strong>
                      <button
                        type="button"
                        onClick={() => setCustomAssignee(null)}
                        className="text-[11px] text-[#1D8BF1] hover:underline"
                      >
                        Đổi
                      </button>
                    </div>
                  ) : null}
                  {assigneeResults.length > 0 ? (
                    <div className="flex max-h-24 flex-wrap gap-1 overflow-auto">
                      {assigneeResults.slice(0, 8).map((u) => {
                        const key = u.name || u.accountId || u.emailAddress || u.displayName || ''
                        const selected = Boolean(
                          customAssignee &&
                            ((u.name && customAssignee.name === u.name) ||
                              (u.accountId && customAssignee.accountId === u.accountId)),
                        )
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() =>
                              setCustomAssignee({
                                name: u.name,
                                accountId: u.accountId,
                                displayName: u.displayName || u.name,
                              })
                            }
                            className={`btn btn-xs ${selected ? 'btn-primary' : ''}`}
                          >
                            {u.displayName || u.name}
                          </button>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* Secret guard alert */}
          {totalSecretRows > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
              <div className="flex items-center gap-2">
                <ShieldAlert size={15} strokeWidth={1.6} className="shrink-0 text-[#D97706] dark:text-amber-400" />
                <span>
                  <strong>Secret Guard:</strong> Có {totalSecretRows} Sub-task chứa chuỗi giống token/mật khẩu. Hệ thống tự che khi gửi, hoặc bạn có thể che ngay.
                </span>
              </div>
              <button type="button" onClick={handleMaskAllSecrets} className="btn btn-xs shrink-0">
                Che toàn bộ secret
              </button>
            </div>
          ) : null}

          {/* Draft preview list */}
          {rows.length > 0 ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-2 text-[12px]">
                <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={allPendingSelected}
                    disabled={pendingRows.length === 0}
                    onChange={(event) => {
                      const next = event.target.checked
                      setRows((current) =>
                        current.map((row) => (row.createdKey ? row : { ...row, selected: next })),
                      )
                    }}
                    className="h-3.5 w-3.5 rounded accent-[#111111]"
                  />
                  <span className="tabular-nums">
                    Đã chọn {selectedPendingRows.length}/{pendingRows.length} Sub-task chờ tạo
                    {totalSelectedHours > 0 ? ` · Tổng ~${formatHoursCompact(totalSelectedHours)}` : ''}
                  </span>
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  {pendingRows.filter((row) => row.selected).length >= 2 ? (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={handleMergeSelectedRows}
                      className="btn btn-xs btn-soft"
                      title="Gộp các dòng đang chọn thành 1 Sub-task (tự ghép mô tả & cộng dồn estimate)"
                    >
                      <Merge size={12} strokeWidth={1.5} />
                      <span>Gộp {pendingRows.filter((row) => row.selected).length} dòng thành 1 Sub-task</span>
                    </button>
                  ) : null}
                  {createdRowsCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => setRows((current) => current.filter((row) => !row.createdKey))}
                      className="btn btn-xs"
                    >
                      Ẩn {createdRowsCount} dòng đã tạo
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setRows([])
                      setLastBatchSummary(null)
                    }}
                    className="btn btn-xs"
                  >
                    Xóa danh sách
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {rows.map((row, idx) => {
                  const isCreated = Boolean(row.createdKey)
                  const expanded = Boolean(expandedRowIds[row.id])
                  return (
                    <div
                      key={row.id}
                      className={`rounded-[12px] border p-2.5 transition-colors ${
                        isCreated
                          ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-900/60 dark:bg-emerald-950/20'
                          : row.error
                            ? 'border-red-200 bg-red-50/40 dark:border-red-900/60 dark:bg-red-950/20'
                            : 'border-[var(--line)] bg-[var(--surface)]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="checkbox"
                          checked={row.selected}
                          disabled={isCreated || submitting}
                          onChange={(event) =>
                            updateRow(row.id, (r) => ({ ...r, selected: event.target.checked }))
                          }
                          aria-label={`Chọn sub-task ${idx + 1}`}
                          className="h-3.5 w-3.5 shrink-0 rounded accent-[#111111]"
                        />
                        <SelectDropdown
                          variant="compact"
                          value={row.scope}
                          disabled={isCreated || submitting}
                          onChange={(val) => handleScopeChange(row.id, val as BreakdownScope)}
                          ariaLabel="Phạm vi Sub-task"
                          options={BREAKDOWN_SCOPES.map((s) => ({ value: s.id, label: s.label }))}
                        />
                        <input
                          type="text"
                          value={row.summary}
                          disabled={isCreated || submitting}
                          onChange={(event) =>
                            updateRow(row.id, (r) => ({ ...r, summary: event.target.value, error: null }))
                          }
                          placeholder="[BE] Tiêu đề Sub-task..."
                          className="field min-w-[220px] flex-1 text-[12.5px] font-medium"
                        />
                        <input
                          type="text"
                          value={row.originalEstimate}
                          disabled={isCreated || submitting}
                          onChange={(event) =>
                            updateRow(row.id, (r) => ({ ...r, originalEstimate: event.target.value }))
                          }
                          placeholder="2h"
                          title="Original Estimate (vd: 2h, 1h 30m, 45m)"
                          className="field w-[76px] shrink-0 text-center font-mono text-[12px] tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedRowIds((current) => ({ ...current, [row.id]: !current[row.id] }))
                          }
                          className="btn btn-xs"
                          title={expanded ? 'Thu gọn mô tả' : 'Xem / sửa mô tả Sub-task'}
                        >
                          {expanded ? <ChevronDown size={12} strokeWidth={1.5} /> : <ChevronRight size={12} strokeWidth={1.5} />}
                          <span>Mô tả</span>
                        </button>
                        {!isCreated ? (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => handleSplitRow(row.id)}
                            className="btn btn-xs"
                            title="Tách đôi dòng này thành 2 Sub-task (tự chia đôi estimate & checklist)"
                          >
                            <Split size={12} strokeWidth={1.5} />
                            <span>Tách đôi</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => handleRemoveRow(row.id)}
                          className="icon-btn icon-btn-sm"
                          title="Xóa dòng này"
                          aria-label="Xóa dòng này"
                        >
                          <Trash2 size={13} strokeWidth={1.5} />
                        </button>
                      </div>

                      {row.duplicateOf && !isCreated ? (
                        <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-[#92400E] dark:text-amber-300">
                          <AlertTriangle size={12} strokeWidth={1.6} className="shrink-0" />
                          <span>
                            Gần trùng với <strong>{row.duplicateOf.key}</strong> ({row.duplicateOf.summary})
                          </span>
                        </div>
                      ) : null}

                      {exceedsOneDayEstimate(row.originalEstimate, dailyTargetHours) && !isCreated ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-[#92400E] dark:text-amber-300">
                          <AlertTriangle size={12} strokeWidth={1.6} className="shrink-0" />
                          <span>
                            Estimate ({row.originalEstimate}) vượt 1 ngày cấu hình ({dailyTargetHours}h) — nên bấm <strong>Tách đôi</strong> để giữ tối thiểu 2 Sub-task.
                          </span>
                        </div>
                      ) : null}

                      {row.secretWarnings.length > 0 && !isCreated ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-[#92400E] dark:text-amber-300">
                          <ShieldAlert size={12} strokeWidth={1.6} className="shrink-0" />
                          <span>Phát hiện {row.secretWarnings.map((w) => w.label).join(', ')}</span>
                          <button
                            type="button"
                            onClick={() => setRows((cur) => cur.map((r) => (r.id === row.id ? redactDraftRowSecrets(r) : r)))}
                            className="font-medium underline"
                          >
                            Che ngay
                          </button>
                        </div>
                      ) : null}

                      {isCreated ? (
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 size={14} strokeWidth={1.6} className="shrink-0" />
                          <span>
                            Đã tạo <strong className="font-mono">{row.createdKey}</strong>
                            {row.estimateApplied ? ` · Estimate ${row.estimateApplied}` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => row.createdKey && onOpenTask(row.createdKey)}
                            className="btn btn-xs"
                          >
                            Mở task →
                          </button>
                          {row.createdUrl && toSafeHttpUrl(row.createdUrl) ? (
                            <a
                              href={toSafeHttpUrl(row.createdUrl)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[11.5px] text-[#1D8BF1] hover:underline"
                            >
                              Jira <ExternalLink size={11} strokeWidth={1.5} />
                            </a>
                          ) : null}
                          {row.estimateWarning ? (
                            <span className="text-[11.5px] text-[#92400E] dark:text-amber-300">
                              ({row.estimateWarning})
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {row.error ? (
                        <div className="mt-1.5 text-[11.5px] text-bad">
                          Lỗi Jira: {row.error}
                        </div>
                      ) : null}

                      {expanded ? (
                        <div className="mt-2 space-y-2 border-t border-[var(--line)] pt-2">
                          <textarea
                            rows={4}
                            value={row.description}
                            disabled={isCreated || submitting}
                            onChange={(event) =>
                              updateRow(row.id, (r) => ({ ...r, description: event.target.value }))
                            }
                            placeholder="Mô tả chi tiết công việc, file/module liên quan và checklist..."
                            className="field text-[12px]"
                          />
                        </div>
                      ) : row.description.trim() ? (
                        <p className="mt-1.5 line-clamp-1 text-[11.5px] text-[var(--muted)]">
                          {row.description.replace(/\s+/g, ' ').trim()}
                        </p>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </div>
          ) : (
            <div className="inset px-3 py-4 text-center text-[12px] text-[var(--muted)]">
              Chưa có dòng Sub-task nào. Bấm <strong>Đồng bộ .ai/tasks/{folderKey}</strong> ở Bước 1 để gửi AI Agent tự ghi file và tự tạo, hoặc bấm <strong>Đọc từ .ai/tasks/</strong> / <strong>Nạp JSON mẫu</strong>.
            </div>
          )}
        </section>
      </div>

      {/* Sticky Footer Action Bar */}
      <footer className="pane-footer flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <div className="text-[12px] text-[var(--muted)] tabular-nums">
          {lastBatchSummary ? (
            <span>
              Đợt vừa chạy: <strong className="text-[var(--text)]">{lastBatchSummary.created} tạo thành công</strong>
              {lastBatchSummary.failed > 0 ? ` · ${lastBatchSummary.failed} lỗi` : ''}
            </span>
          ) : selectedPendingRows.length > 0 ? (
            <span>
              Sẵn sàng tạo <strong className="text-[var(--text)]">{selectedPendingRows.length} Sub-task</strong> gắn cha{' '}
              <strong className="font-mono text-[var(--text)]">{parentKey}</strong>
              {totalSelectedHours > 0 ? ` · Tổng ~${formatHoursCompact(totalSelectedHours)}` : ''}
            </span>
          ) : (
            <span>Chọn ít nhất 1 Sub-task để tạo lên Jira</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {failedRows.length > 0 ? (
            <button
              type="button"
              disabled={submitting || Boolean(meta && !meta.canCreate)}
              onClick={() => void executeBulkCreate(failedRows, { isAuto: false })}
              className="btn"
            >
              <RefreshCw size={13} strokeWidth={1.5} />
              <span>Thử lại {failedRows.length} dòng lỗi</span>
            </button>
          ) : null}
          <button
            type="button"
            disabled={
              submitting ||
              selectedPendingRows.length === 0 ||
              Boolean(meta && !meta.canCreate)
            }
            onClick={() => void executeBulkCreate(selectedPendingRows, { isAuto: false })}
            className="btn btn-primary"
          >
            {submitting ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                <span>Đang tạo Sub-task...</span>
              </>
            ) : (
              <>
                <ListTree size={14} strokeWidth={1.5} />
                <span>Tạo {selectedPendingRows.length > 0 ? `${selectedPendingRows.length} ` : ''}Sub-task trên Jira</span>
              </>
            )}
          </button>
        </div>
      </footer>
    </div>
  )
}
