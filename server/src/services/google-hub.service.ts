import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '../config'
import {
  appendGoogleDocumentText,
  batchUpdateGoogleSheetValues,
  columnLetterToIndex,
  formatSheetA1Cell,
  getGoogleDocumentJson,
  readGoogleSheetValues,
  type GoogleConnectorDeps,
  type GoogleSheetCellUpdate,
} from '../connectors/google-workspace.connector'
import {
  assertCloudSyncAllowed,
  type OriginKind,
  type WorkspaceProviderBinding,
} from '../providers/workspace-provider'
import { withActiveSubmission } from '../utils/active-submissions'
import { sanitizeCloudPayload } from '../utils/cloud-sanitizer'
import { collectRuntimeSecretsList } from '../utils/diagnostics'
import { extractTaskSectionFromDocMarkdown, googleDocToMarkdown } from '../utils/google-docs-to-md'
import {
  DOR_FIELD_LABELS,
  evaluateGoogleTaskDoR,
  type GoogleTaskDoREvaluation,
} from '../utils/google-task-dor'
import { ApiError } from '../utils/http'
import { writeJsonAtomic, writeTextAtomic } from '../utils/json-file'
import { redactText, type SecretWarning } from '../utils/secret-guard'
import { safeTaskDir } from '../utils/task-graph'
import {
  getCurrentWorkspaceProviderBinding,
  readGoogleBridgeConfig,
} from './google-bridge-config.service'

const BACKLOG_CACHE_TTL_MS = 60_000

export type GoogleBacklogTaskRow = {
  rowNumber: number
  taskId: string
  title: string
  status: string
  priorityScore: number | null
  branchPrTag: string
  acNotes: string
  docSectionRef: string
  originKind: 'google_workspace'
  dor: GoogleTaskDoREvaluation
}

export type GoogleBacklogResponse = {
  spreadsheetId: string
  sheetTabName: string
  cached: boolean
  fetchedAt: string
  totalCount: number
  readyCount: number
  testingCount: number
  dorFailedCount: number
  tasks: GoogleBacklogTaskRow[]
}

export type PullGoogleSpecResult = {
  taskId: string
  specPath: string
  dorStatusPath: string
  preservedExecutionNotes: boolean
  dor: GoogleTaskDoREvaluation
  specMarkdown: string
}

export type GoogleSheetCellDiff = {
  field: 'status' | 'branchPrTag' | 'acNotes'
  column: string
  cellRef: string
  previousValue: string
  nextValue: string
}

export type SyncGoogleResultInput = {
  status?: string
  branchPrTag?: string
  acNotes?: string
  progressSummary?: string
  appendDocLog?: boolean
  originKind?: OriginKind
  skipStepIds?: Array<'sheets_update' | 'docs_append'>
}

export type SyncGoogleStepOutcome = {
  id: 'sheets_update' | 'docs_append'
  label: string
  status: 'succeeded' | 'failed' | 'skipped'
  detail: string
  retryable: boolean
}

export type SyncGoogleResultDryRunResponse = {
  dryRun: true
  taskId: string
  rowNumber: number
  sheetTabName: string
  cellDiffs: GoogleSheetCellDiff[]
  docAppendPreview: string | null
  redactedCount: number
  residualSecrets: SecretWarning[]
  blocked: boolean
}

export type SyncGoogleResultExecuteResponse = {
  dryRun: false
  ok: boolean
  partialSuccess: boolean
  taskId: string
  rowNumber: number
  steps: SyncGoogleStepOutcome[]
  warnings: string[]
  redactedCount: number
}

export type GoogleHubDeps = GoogleConnectorDeps & {
  now: () => number
  homeDirOverride?: string
  tasksRootOverride?: string
  runtimeSecretsOverride?: readonly string[]
  getBindingOverride?: () => WorkspaceProviderBinding
}

function readCell(row: readonly string[], colLetter: string): string {
  const clean = colLetter.trim()
  if (!clean) return ''
  const idx = columnLetterToIndex(clean)
  return (row[idx] ?? '').trim()
}

function parsePriorityScore(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.')
  if (!trimmed) return null
  const num = Number.parseFloat(trimmed)
  return Number.isFinite(num) ? num : null
}

/**
 * Tách và giữ nguyên khối `## Execution Notes` từ file `spec.md` hiện có khi kéo lại Spec từ Google Docs.
 */
export function extractExistingExecutionNotes(existingSpecMarkdown: string): string | null {
  if (!existingSpecMarkdown) return null
  const normalized = existingSpecMarkdown.replace(/\r\n/g, '\n')
  const match = /(?:^|\n)(## Execution Notes\b[\s\S]*)$/i.exec(normalized)
  if (!match?.[1]) return null
  return match[1].trim()
}

export class GoogleHubService {
  private readonly deps: GoogleHubDeps
  private cache: { key: string; atMs: number; payload: GoogleBacklogResponse } | null = null

  constructor(depsOverride?: Partial<GoogleHubDeps>) {
    this.deps = {
      now: () => Date.now(),
      ...depsOverride,
    }
  }

  invalidateCache(): void {
    this.cache = null
  }

  private resolveBinding(): WorkspaceProviderBinding {
    if (this.deps.getBindingOverride) return this.deps.getBindingOverride()
    return getCurrentWorkspaceProviderBinding({ homeDirOverride: this.deps.homeDirOverride })
  }

  async listBacklog(opts?: { refresh?: boolean; originKind?: OriginKind }): Promise<GoogleBacklogResponse> {
    const binding = this.resolveBinding()
    assertCloudSyncAllowed(binding, opts?.originKind ?? 'google_workspace')

    const cfg = readGoogleBridgeConfig(this.deps.homeDirOverride)
    if (!cfg.enabled) {
      throw new ApiError(400, 'Google Ecosystem Bridge đang tắt. Hãy bật trong Cài đặt → Google Bridge.')
    }
    const spreadsheetId = cfg.sheets.spreadsheetId.trim()
    if (!spreadsheetId) {
      throw new ApiError(400, 'Chưa cấu hình Google Spreadsheet ID trong Cài đặt → Google Bridge.')
    }

    const cacheKey = `${spreadsheetId}:${cfg.sheets.sheetTabName}:${cfg.sheets.headerRow}`
    const nowMs = this.deps.now()
    if (!opts?.refresh && this.cache && this.cache.key === cacheKey && nowMs - this.cache.atMs < BACKLOG_CACHE_TTL_MS) {
      return { ...this.cache.payload, cached: true }
    }

    const tabRange = /[^A-Za-z0-9_]/.test(cfg.sheets.sheetTabName)
      ? `'${cfg.sheets.sheetTabName.replace(/'/g, "''")}'!A1:ZZ500`
      : `${cfg.sheets.sheetTabName}!A1:ZZ500`

    const rawRows = await readGoogleSheetValues({ spreadsheetId, range: tabRange }, this.deps)
    const startIndex = Math.max(0, cfg.sheets.headerRow)
    const cols = cfg.sheets.columns
    const dorCols = cfg.sheets.dorColumns

    const tasks: GoogleBacklogTaskRow[] = []
    for (let i = startIndex; i < rawRows.length; i += 1) {
      const row = rawRows[i] ?? []
      const taskId = readCell(row, cols.taskId)
      const title = readCell(row, cols.title)
      if (!taskId && !title) continue
      if (!taskId) continue

      const status = readCell(row, cols.status) || 'Planned'
      const priorityScore = parsePriorityScore(readCell(row, cols.priorityScore))
      const branchPrTag = readCell(row, cols.branchPrTag)
      const acNotes = readCell(row, cols.acNotes)
      const docSectionRef = cols.docSectionRef ? readCell(row, cols.docSectionRef) : ''

      const dor = evaluateGoogleTaskDoR({
        taskId,
        title,
        status,
        acNotes,
        dorFields: {
          objectiveAndNonScope: dorCols.objectiveAndNonScope ? readCell(row, dorCols.objectiveAndNonScope) : '',
          targetFilesOrModules: dorCols.targetFilesOrModules ? readCell(row, dorCols.targetFilesOrModules) : '',
          acceptanceCriteriaAndEdgeCases: dorCols.acceptanceCriteriaAndEdgeCases
            ? readCell(row, dorCols.acceptanceCriteriaAndEdgeCases)
            : '',
          agentMode: dorCols.agentMode ? readCell(row, dorCols.agentMode) : '',
        },
      })

      tasks.push({
        rowNumber: i + 1,
        taskId,
        title,
        status,
        priorityScore,
        branchPrTag,
        acNotes,
        docSectionRef,
        originKind: 'google_workspace',
        dor,
      })
    }

    tasks.sort((a, b) => {
      const pa = a.priorityScore ?? -Infinity
      const pb = b.priorityScore ?? -Infinity
      if (pb !== pa) return pb - pa
      return a.rowNumber - b.rowNumber
    })

    let readyCount = 0
    let testingCount = 0
    let dorFailedCount = 0
    for (const t of tasks) {
      const st = t.status.trim().toLowerCase()
      if (st === 'ready') readyCount += 1
      if (st === 'testing' || st === 'in review') testingCount += 1
      if (!t.dor.dorPassed && !t.dor.isNonGoal) dorFailedCount += 1
    }

    const payload: GoogleBacklogResponse = {
      spreadsheetId,
      sheetTabName: cfg.sheets.sheetTabName,
      cached: false,
      fetchedAt: new Date(nowMs).toISOString(),
      totalCount: tasks.length,
      readyCount,
      testingCount,
      dorFailedCount,
      tasks,
    }
    this.cache = { key: cacheKey, atMs: nowMs, payload }
    return payload
  }

  async pullTaskSpecToTaskPack(
    rawTaskId: string,
    opts?: { originKind?: OriginKind; refreshBacklog?: boolean },
  ): Promise<PullGoogleSpecResult> {
    const binding = this.resolveBinding()
    assertCloudSyncAllowed(binding, opts?.originKind ?? 'google_workspace')

    const cleanTaskId = rawTaskId.trim().toUpperCase()
    const tasksRoot = path.resolve(this.deps.tasksRootOverride ?? getConfig().aiTasksRoot)
    const { dir: taskDir } = safeTaskDir(tasksRoot, cleanTaskId)

    const cfg = readGoogleBridgeConfig(this.deps.homeDirOverride)
    const backlog = await this.listBacklog({ refresh: opts?.refreshBacklog, originKind: opts?.originKind })
    const row = backlog.tasks.find((item) => item.taskId.trim().toUpperCase() === cleanTaskId)
    if (!row) {
      throw new ApiError(404, `Không tìm thấy task "${cleanTaskId}" trên trang tính "${cfg.sheets.sheetTabName}".`)
    }

    let docTitle = ''
    let docSectionMarkdown: string | null = null
    if (cfg.docs.specDocId.trim()) {
      const rawDoc = await getGoogleDocumentJson(cfg.docs.specDocId.trim(), this.deps)
      const converted = googleDocToMarkdown(rawDoc)
      docTitle = converted.title
      docSectionMarkdown =
        extractTaskSectionFromDocMarkdown(converted.markdown, cleanTaskId, row.docSectionRef) ?? converted.markdown
    }

    const dorCols = cfg.sheets.dorColumns
    const evaluatedDor = evaluateGoogleTaskDoR(
      {
        taskId: row.taskId,
        title: row.title,
        status: row.status,
        acNotes: row.acNotes,
        dorFields: {
          objectiveAndNonScope: dorCols.objectiveAndNonScope ? row.dor.extracted.objectiveAndNonScope : '',
          targetFilesOrModules: dorCols.targetFilesOrModules ? row.dor.extracted.targetFilesOrModules : '',
          acceptanceCriteriaAndEdgeCases: dorCols.acceptanceCriteriaAndEdgeCases
            ? row.dor.extracted.acceptanceCriteriaAndEdgeCases
            : '',
          agentMode: dorCols.agentMode ? (row.dor.extracted.agentMode ?? '') : '',
        },
      },
      docSectionMarkdown,
    )

    const specPath = path.join(taskDir, 'spec.md')
    const dorStatusPath = path.join(taskDir, 'dor-status.json')

    let preservedNotes: string | null = null
    if (fs.existsSync(specPath)) {
      try {
        const existingContent = fs.readFileSync(specPath, 'utf8')
        preservedNotes = extractExistingExecutionNotes(existingContent)
      } catch {
        preservedNotes = null
      }
    }

    const lines: string[] = [
      `# [${cleanTaskId}] ${row.title || cleanTaskId}`,
      '',
      '## Nguồn PO/PM Hub (Google Workspace)',
      `- **Task ID:** \`${cleanTaskId}\``,
      `- **Trạng thái Backlog:** ${row.status}`,
      `- **Priority Score:** ${row.priorityScore ?? '—'}`,
      `- **Agent Mode:** \`${evaluatedDor.extracted.agentMode ?? 'unspecified'}\``,
      `- **Cổng DoR:** ${evaluatedDor.dorPassed ? 'PASS (4/4)' : `CHƯA ĐẠT (${evaluatedDor.passedCount}/4 — thiếu: ${evaluatedDor.missingFields.map((k) => DOR_FIELD_LABELS[k]).join(', ')})`}`,
      ...(docTitle ? [`- **Tài liệu đặc tả:** ${docTitle}`] : []),
      '',
      '## Cổng Definition of Ready (4 trường)',
      '',
      '### 1. Objective & Non-Scope',
      evaluatedDor.extracted.objectiveAndNonScope || '_(Chưa khai báo)_',
      '',
      '### 2. Target Files / Modules',
      evaluatedDor.extracted.targetFilesOrModules || '_(Chưa khai báo)_',
      '',
      '### 3. Acceptance Criteria & Edge Cases',
      evaluatedDor.extracted.acceptanceCriteriaAndEdgeCases || '_(Chưa khai báo)_',
      '',
      '### 4. Ghi chú Backlog (`acNotes`)',
      row.acNotes || '_(Trống)_',
      '',
    ]

    if (docSectionMarkdown) {
      lines.push('## Đặc tả chi tiết (Google Docs)', '', docSectionMarkdown, '')
    }

    if (preservedNotes) {
      lines.push(preservedNotes, '')
    } else {
      lines.push(
        '## Execution Notes',
        '',
        '_(Ghi chú thực thi cục bộ — phần này được giữ nguyên tự động mỗi khi kéo mới Spec từ Google Docs.)_',
        '',
      )
    }

    const runtimeSecrets = this.deps.runtimeSecretsOverride ?? collectRuntimeSecretsList()
    const redactedSpec = redactText(lines.join('\n'), {
      runtimeSecrets,
      includeEmailsAndPaths: false,
    })

    fs.mkdirSync(taskDir, { recursive: true })
    await writeTextAtomic(specPath, redactedSpec)
    await writeJsonAtomic(dorStatusPath, {
      schemaVersion: 1,
      taskId: cleanTaskId,
      updatedAt: new Date(this.deps.now()).toISOString(),
      dor: evaluatedDor,
    })

    return {
      taskId: cleanTaskId,
      specPath,
      dorStatusPath,
      preservedExecutionNotes: Boolean(preservedNotes),
      dor: evaluatedDor,
      specMarkdown: redactedSpec,
    }
  }

  async syncTaskResult(
    rawTaskId: string,
    input: SyncGoogleResultInput,
    options: { dryRun: true },
  ): Promise<SyncGoogleResultDryRunResponse>
  async syncTaskResult(
    rawTaskId: string,
    input: SyncGoogleResultInput,
    options: { dryRun: false },
  ): Promise<SyncGoogleResultExecuteResponse>
  async syncTaskResult(
    rawTaskId: string,
    input: SyncGoogleResultInput,
    options: { dryRun: boolean },
  ): Promise<SyncGoogleResultDryRunResponse | SyncGoogleResultExecuteResponse> {
    const binding = this.resolveBinding()
    assertCloudSyncAllowed(binding, input.originKind ?? 'google_workspace')

    const cleanTaskId = rawTaskId.trim().toUpperCase()
    const cfg = readGoogleBridgeConfig(this.deps.homeDirOverride)
    const backlog = await this.listBacklog({ originKind: input.originKind })
    const row = backlog.tasks.find((item) => item.taskId.trim().toUpperCase() === cleanTaskId)
    if (!row) {
      throw new ApiError(404, `Không tìm thấy dòng "${cleanTaskId}" trong trang tính "${cfg.sheets.sheetTabName}".`)
    }

    const runtimeSecrets = this.deps.runtimeSecretsOverride ?? collectRuntimeSecretsList()
    const cols = cfg.sheets.columns

    const rawCellTargets: Array<{
      field: 'status' | 'branchPrTag' | 'acNotes'
      column: string
      previousValue: string
      rawNextValue: string
    }> = []

    if (input.status !== undefined && input.status.trim() !== '') {
      rawCellTargets.push({
        field: 'status',
        column: cols.status,
        previousValue: row.status,
        rawNextValue: input.status.trim(),
      })
    }
    if (input.branchPrTag !== undefined) {
      rawCellTargets.push({
        field: 'branchPrTag',
        column: cols.branchPrTag,
        previousValue: row.branchPrTag,
        rawNextValue: input.branchPrTag.trim(),
      })
    }
    if (input.acNotes !== undefined) {
      rawCellTargets.push({
        field: 'acNotes',
        column: cols.acNotes,
        previousValue: row.acNotes,
        rawNextValue: input.acNotes.trim(),
      })
    }

    const sanitizedCells = sanitizeCloudPayload(
      rawCellTargets.map((item) => item.rawNextValue),
      {
        runtimeSecrets,
        blockedPatterns: cfg.sanitizer.blockedPatterns,
        strictBlockOnResidualSecret: cfg.sanitizer.strictBlockOnResidualSecret,
        sheetCells: true,
      },
    )

    const cellDiffs: GoogleSheetCellDiff[] = rawCellTargets.map((target, idx) => ({
      field: target.field,
      column: target.column,
      cellRef: formatSheetA1Cell(cfg.sheets.sheetTabName, target.column, row.rowNumber),
      previousValue: target.previousValue,
      nextValue: sanitizedCells.sanitized[idx] ?? '',
    }))

    const wantsDocLog =
      input.appendDocLog !== false &&
      cfg.docs.appendProgressLog &&
      Boolean(cfg.docs.specDocId.trim()) &&
      Boolean(input.progressSummary?.trim() || input.branchPrTag?.trim() || input.status?.trim())

    let docAppendPreview: string | null = null
    let docRedactedCount = 0
    let docResiduals: SecretWarning[] = []
    let docBlocked = false

    if (wantsDocLog) {
      const stamp = new Date(this.deps.now()).toISOString().slice(0, 19).replace('T', ' ')
      const rawLogLine = `[${stamp}] ${cleanTaskId} -> Status: ${input.status?.trim() || row.status}${input.branchPrTag?.trim() ? ` | Ref: ${input.branchPrTag.trim()}` : ''}${input.progressSummary?.trim() ? ` | ${input.progressSummary.trim()}` : ''}\n`
      const sanitizedDoc = sanitizeCloudPayload(rawLogLine, {
        runtimeSecrets,
        blockedPatterns: cfg.sanitizer.blockedPatterns,
        strictBlockOnResidualSecret: cfg.sanitizer.strictBlockOnResidualSecret,
        sheetCells: false,
      })
      docAppendPreview = sanitizedDoc.sanitized
      docRedactedCount = sanitizedDoc.redactedCount
      docResiduals = sanitizedDoc.residualSecrets
      docBlocked = sanitizedDoc.blocked
    }

    const totalRedacted = sanitizedCells.redactedCount + docRedactedCount
    const allResiduals = [...sanitizedCells.residualSecrets, ...docResiduals]
    const blocked = sanitizedCells.blocked || docBlocked

    if (options.dryRun) {
      return {
        dryRun: true,
        taskId: cleanTaskId,
        rowNumber: row.rowNumber,
        sheetTabName: cfg.sheets.sheetTabName,
        cellDiffs,
        docAppendPreview,
        redactedCount: totalRedacted,
        residualSecrets: allResiduals,
        blocked,
      }
    }

    if (blocked) {
      throw new ApiError(
        422,
        'CLOUD_SANITIZER_BLOCKED: Phát hiện dữ liệu nhạy cảm còn sót lại, đã chặn ghi lên Google Cloud.',
        {
          code: 'CLOUD_SANITIZER_BLOCKED',
          residualSecrets: allResiduals,
        },
      )
    }

    return withActiveSubmission(async () => {
      const skipSet = new Set(input.skipStepIds ?? [])
      const steps: SyncGoogleStepOutcome[] = []
      const warnings: string[] = []

      // Bước 1: Ghi các ô chỉ định trên Google Sheets (RAW, không chạm cột công thức priorityScore)
      if (cellDiffs.length === 0 || skipSet.has('sheets_update')) {
        steps.push({
          id: 'sheets_update',
          label: 'Cập nhật ô Google Sheets (RAW)',
          status: 'skipped',
          detail: cellDiffs.length === 0 ? 'Không có ô thay đổi' : 'Đã bỏ qua theo skipStepIds',
          retryable: false,
        })
      } else {
        try {
          const updates: GoogleSheetCellUpdate[] = cellDiffs.map((diff) => ({
            range: diff.cellRef,
            values: [[diff.nextValue]],
          }))
          await batchUpdateGoogleSheetValues(
            {
              spreadsheetId: cfg.sheets.spreadsheetId.trim(),
              updates,
            },
            this.deps,
          )
          this.invalidateCache()
          steps.push({
            id: 'sheets_update',
            label: 'Cập nhật ô Google Sheets (RAW)',
            status: 'succeeded',
            detail: `Đã cập nhật ${cellDiffs.map((d) => d.cellRef).join(', ')}`,
            retryable: false,
          })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          warnings.push(msg)
          steps.push({
            id: 'sheets_update',
            label: 'Cập nhật ô Google Sheets (RAW)',
            status: 'failed',
            detail: msg,
            retryable: true,
          })
        }
      }

      // Bước 2: Nối nhật ký tiến độ vào cuối Google Docs (nếu bật)
      if (!docAppendPreview || skipSet.has('docs_append')) {
        if (wantsDocLog && skipSet.has('docs_append')) {
          steps.push({
            id: 'docs_append',
            label: 'Ghi nhật ký tiến độ Google Docs',
            status: 'skipped',
            detail: 'Đã bỏ qua theo skipStepIds',
            retryable: false,
          })
        }
      } else {
        try {
          const rawDoc = await getGoogleDocumentJson(cfg.docs.specDocId.trim(), this.deps)
          const parsed = googleDocToMarkdown(rawDoc)
          await appendGoogleDocumentText(
            {
              docId: cfg.docs.specDocId.trim(),
              endIndex: parsed.endIndex,
              text: docAppendPreview,
            },
            this.deps,
          )
          steps.push({
            id: 'docs_append',
            label: 'Ghi nhật ký tiến độ Google Docs',
            status: 'succeeded',
            detail: `Đã nối nhật ký vào Doc ${cfg.docs.specDocId.trim()}`,
            retryable: false,
          })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          warnings.push(msg)
          steps.push({
            id: 'docs_append',
            label: 'Ghi nhật ký tiến độ Google Docs',
            status: 'failed',
            detail: msg,
            retryable: true,
          })
        }
      }

      const succeeded = steps.filter((s) => s.status === 'succeeded').length
      const failed = steps.filter((s) => s.status === 'failed').length

      return {
        dryRun: false as const,
        ok: failed === 0,
        partialSuccess: succeeded > 0 && failed > 0,
        taskId: cleanTaskId,
        rowNumber: row.rowNumber,
        steps,
        warnings,
        redactedCount: totalRedacted,
      }
    })
  }
}

export const googleHubService = new GoogleHubService()
