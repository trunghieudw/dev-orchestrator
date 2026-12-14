import crypto from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'
import { CURRENT_SCHEMA_VERSION, getConfig, ISSUE_KEY_RE } from '../config'
import { ApiError } from '../utils/http'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'
import {
  applyAndDropRepoStash,
  checkoutRepoBranch,
  createRepoStash,
  inspectRepos,
  listRepoStashes,
  type RepoInspection,
  type StashListEntry,
} from './git.service'
import { applyNoteTimer, createNote, listNotes, updateNote, type NoteView } from './notes.service'
import { applyTimerAction, listTimers, type TimerView } from './timer.service'

export type WipRepoState = {
  repoId: string
  repoName: string
  path: string
  branch: string
  hadDirtyChanges: boolean
  stashRef: string | null
  stashMessage: string | null
  dirtyFilesCount: number
  dirtyFiles?: string[]
  includedUntracked: boolean
}

export type WipSnapshot = {
  id: string
  taskKey: string | null
  label: string
  checkpoint: string
  createdAt: string
  status: 'saved' | 'restored'
  restoredAt: string | null
  pausedTaskTimerKey: string | null
  pausedNoteTimerId: string | null
  breadcrumbNoteId?: string | null
  repos: WipRepoState[]
}

export type WipRestoreRepoResult = {
  repoId: string
  repoName: string
  branch: string
  checkedOut: boolean
  stashRestored: boolean
  stashDropped: boolean
  warning: string | null
  error: string | null
}

export type WipRestoreResult = {
  ok: boolean
  snapshot: WipSnapshot
  repoResults: WipRestoreRepoResult[]
  timerResumed: string | null
  noteTimerResumed: string | null
  warnings: string[]
}

export type WipSnapshotListResponse = {
  snapshots: WipSnapshot[]
  liveRepos: RepoInspection[]
  runningTaskTimer: TimerView | null
  runningNoteTimer: NoteView | null
}

export type WipSnapshotSources = {
  now?: Date
  inspectRepos?: () => Promise<RepoInspection[]>
  createRepoStash?: (
    repoPath: string,
    message: string,
    includeUntracked: boolean,
  ) => Promise<{ ok: boolean; stashed: boolean; stashHash: string | null; error: string | null }>
  listRepoStashes?: (repoPath: string) => Promise<StashListEntry[]>
  checkoutRepoBranch?: (repoPath: string, branch: string) => Promise<{ ok: boolean; error: string | null }>
  applyAndDropRepoStash?: (
    repoPath: string,
    stashRef: string,
  ) => Promise<{ ok: boolean; applied: boolean; dropped: boolean; error: string | null }>
  listTimers?: () => Promise<TimerView[]>
  applyTimerAction?: (key: string, action: 'start' | 'pause' | 'reset') => Promise<TimerView>
  listNotes?: () => Promise<{ notes: NoteView[]; today: string }>
  applyNoteTimer?: (id: string, action: 'start' | 'pause' | 'reset', now?: Date) => Promise<NoteView>
  createBreadcrumbNote?: (input: {
    title: string
    body: string
    linkedIssueKey: string | null
    branch: string
    repoName: string | null
    dirtyFiles: string[]
  }) => Promise<{ id: string } | null>
  restoreBreadcrumbNote?: (id: string) => Promise<void>
}

export const saveWipSnapshotSchema = z.object({
  taskKey: z.string().trim().max(40).nullable().optional(),
  label: z.string().trim().max(160).optional(),
  checkpoint: z.string().trim().min(1, 'Cần nhập 1 dòng checkpoint để nhớ mạch làm việc').max(1000),
  repoIds: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  includeUntracked: z.boolean().optional().default(true),
})

export type SaveWipSnapshotInput = z.infer<typeof saveWipSnapshotSchema>

type StoreFile = {
  version: number
  snapshots: WipSnapshot[]
}

let testStoreFile: string | null = null

export function setWipSnapshotsFileForTests(filePath: string | null): void {
  testStoreFile = filePath
}

function storePath(): string {
  if (testStoreFile) return testStoreFile
  return path.join(getConfig().dataDir, 'wip-snapshots.json')
}

async function readSnapshots(): Promise<WipSnapshot[]> {
  const raw = await readJsonFile(storePath())
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const list = (raw as { snapshots?: unknown }).snapshots
  if (!Array.isArray(list)) return []
  return list.filter((item): item is WipSnapshot => Boolean(item && typeof item === 'object' && typeof (item as WipSnapshot).id === 'string'))
}

async function writeSnapshots(snapshots: WipSnapshot[]): Promise<void> {
  const saved = snapshots.filter((item) => item.status === 'saved')
  const restored = snapshots.filter((item) => item.status === 'restored').slice(0, 20)
  const payload = { schemaVersion: CURRENT_SCHEMA_VERSION, version: 1, snapshots: [...saved, ...restored] }
  await writeJsonAtomic(storePath(), payload)
}

function normalizeOptionalKey(raw: string | null | undefined): string | null {
  if (!raw) return null
  const upper = raw.trim().toUpperCase()
  if (!upper) return null
  if (!ISSUE_KEY_RE.test(upper)) {
    throw new ApiError(400, `Mã issue không hợp lệ: ${raw}`)
  }
  return upper
}

function detectKeyFromBranches(repos: readonly RepoInspection[]): string | null {
  for (const repo of repos) {
    const match = repo.branch?.match(/[A-Z][A-Z0-9]+-\d+/i)
    if (match?.[0]) return match[0].toUpperCase()
  }
  return null
}

export async function listWipSnapshots(io: WipSnapshotSources = {}): Promise<WipSnapshotListResponse> {
  const now = io.now ?? new Date()
  const loadRepos = io.inspectRepos ?? inspectRepos
  const loadTimers = io.listTimers ?? listTimers
  const loadNotes = io.listNotes ?? (() => listNotes({ includeClosed: false }, now))

  const [snapshots, liveRepos, timers, notesRes] = await Promise.all([
    readSnapshots(),
    loadRepos().catch(() => [] as RepoInspection[]),
    loadTimers().catch(() => [] as TimerView[]),
    loadNotes().catch(() => ({ notes: [] as NoteView[], today: '' })),
  ])

  const runningTaskTimer = timers.find((timer) => timer.running) ?? null
  const runningNoteTimer = notesRes.notes.find((note) => note.running) ?? null

  return { snapshots, liveRepos, runningTaskTimer, runningNoteTimer }
}

export async function saveWipSnapshot(
  rawInput: unknown,
  io: WipSnapshotSources = {},
): Promise<WipSnapshot> {
  const parsed = saveWipSnapshotSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw new ApiError(400, 'Dữ liệu WIP Snapshot không hợp lệ', parsed.error.flatten())
  }
  const input = parsed.data
  const now = io.now ?? new Date()
  const loadRepos = io.inspectRepos ?? inspectRepos
  const stashRepo = io.createRepoStash ?? createRepoStash
  const loadTimers = io.listTimers ?? listTimers
  const pauseTaskTimer = io.applyTimerAction ?? applyTimerAction
  const loadNotes = io.listNotes ?? (() => listNotes({ includeClosed: false }, now))
  const pauseNoteTimer = io.applyNoteTimer ?? applyNoteTimer

  const liveRepos = await loadRepos()
  const selectedIds = input.repoIds && input.repoIds.length > 0 ? new Set(input.repoIds) : null
  const targets = liveRepos.filter(
    (repo) => repo.exists && !repo.message && (!selectedIds || selectedIds.has(repo.id)),
  )

  if (targets.length === 0) {
    throw new ApiError(400, 'Không có repo Git hợp lệ nào để cất WIP Snapshot.')
  }

  for (const repo of targets) {
    if (!repo.branch || repo.branch === 'HEAD') {
      throw new ApiError(400, `Repo "${repo.name}" đang ở trạng thái detached HEAD — hãy checkout một nhánh trước khi cất WIP.`)
    }
  }

  const taskKey = normalizeOptionalKey(input.taskKey) ?? detectKeyFromBranches(targets)
  const id = `wip-${now.getTime().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
  const label = input.label?.trim() || (taskKey ? `${taskKey} · ${input.checkpoint.slice(0, 60)}` : input.checkpoint.slice(0, 72))

  const repoStates: WipRepoState[] = []
  for (const repo of targets) {
    const stashTag = `dev-orchestrator-wip:${id}:${taskKey ?? 'WIP'}`
    const stashMessage = `${stashTag} - ${input.checkpoint.replace(/[\r\n]+/g, ' ').slice(0, 80)}`
    const res = await stashRepo(repo.path, stashMessage, input.includeUntracked)
    if (!res.ok) {
      throw new ApiError(500, `Không cất được stash cho ${repo.name}: ${res.error || 'git stash thất bại'}`)
    }
    repoStates.push({
      repoId: repo.id,
      repoName: repo.name,
      path: repo.path,
      branch: repo.branch!,
      hadDirtyChanges: res.stashed,
      stashRef: res.stashHash,
      stashMessage: res.stashed ? stashMessage : null,
      dirtyFilesCount: repo.dirtyFiles.length,
      dirtyFiles: repo.dirtyFiles.slice(0, 30),
      includedUntracked: input.includeUntracked,
    })
  }

  let pausedTaskTimerKey: string | null = null
  const timers = await loadTimers().catch(() => [] as TimerView[])
  const runningTask =
    (taskKey ? timers.find((timer) => timer.running && timer.key === taskKey) : null) ??
    timers.find((timer) => timer.running) ??
    null
  if (runningTask) {
    await pauseTaskTimer(runningTask.key, 'pause').catch(() => null)
    pausedTaskTimerKey = runningTask.key
  }

  let pausedNoteTimerId: string | null = null
  const notesRes = await loadNotes().catch(() => ({ notes: [] as NoteView[], today: '' }))
  const runningNote = notesRes.notes.find((note) => note.running) ?? null
  if (runningNote) {
    await pauseNoteTimer(runningNote.id, 'pause', now).catch(() => null)
    pausedNoteTimerId = runningNote.id
  }

  let breadcrumbNoteId: string | null = null
  const primaryRepo = repoStates[0]
  if (primaryRepo) {
    const repoSummaryLines = repoStates.map((r) => {
      const filesPart =
        r.dirtyFiles && r.dirtyFiles.length > 0
          ? `\n${r.dirtyFiles.slice(0, 15).map((f) => `  - \`${f}\``).join('\n')}`
          : ''
      return `- **${r.repoName}**: \`${r.branch}\` (${r.hadDirtyChanges ? `${r.dirtyFilesCount} file stash` : 'nhánh sạch'})${filesPart}`
    })
    const allDirty = repoStates.flatMap((r) => r.dirtyFiles ?? []).slice(0, 30)
    const createBreadcrumb =
      io.createBreadcrumbNote ??
      (io.listNotes
        ? undefined
        : async (bcInput: {
            title: string
            body: string
            linkedIssueKey: string | null
            branch: string
            repoName: string | null
            dirtyFiles: string[]
          }) => {
            const note = await createNote(
              {
                title: bcInput.title,
                body: bcInput.body,
                category: 'todo',
                scope: bcInput.linkedIssueKey ? 'task' : 'daybook',
                kind: 'breadcrumb',
                pinned: true,
                linkedIssueKey: bcInput.linkedIssueKey,
                gitContext: {
                  branch: bcInput.branch,
                  repoName: bcInput.repoName,
                  dirtyFiles: bcInput.dirtyFiles,
                },
              },
              now,
            )
            return { id: note.id }
          })
    if (createBreadcrumb) {
      const createdBc = await createBreadcrumb({
        title: input.checkpoint,
        body: `**Tạm cất WIP lúc ${now.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })}**\n${repoSummaryLines.join('\n')}`,
        linkedIssueKey: taskKey,
        branch: primaryRepo.branch,
        repoName: primaryRepo.repoName,
        dirtyFiles: allDirty,
      }).catch(() => null)
      breadcrumbNoteId = createdBc?.id ?? null
    }
  }

  const snapshot: WipSnapshot = {
    id,
    taskKey,
    label,
    checkpoint: input.checkpoint,
    createdAt: now.toISOString(),
    status: 'saved',
    restoredAt: null,
    pausedTaskTimerKey,
    pausedNoteTimerId,
    breadcrumbNoteId,
    repos: repoStates,
  }

  await withFileLock('wip-snapshots', async () => {
    const current = await readSnapshots()
    await writeSnapshots([snapshot, ...current])
  })

  return snapshot
}

export function findMatchingStashEntry(
  entries: readonly StashListEntry[],
  snapshotId: string,
  repoState: Pick<WipRepoState, 'stashRef' | 'stashMessage'>,
): StashListEntry | null {
  if (repoState.stashRef) {
    const byHash = entries.find((entry) => entry.hash === repoState.stashRef)
    if (byHash) return byHash
  }
  const tag = `dev-orchestrator-wip:${snapshotId}:`
  const byTag = entries.find((entry) => entry.subject.includes(tag))
  if (byTag) return byTag
  if (repoState.stashMessage) {
    const byMessage = entries.find((entry) => entry.subject.includes(repoState.stashMessage!))
    if (byMessage) return byMessage
  }
  return null
}

export async function restoreWipSnapshot(
  id: string,
  io: WipSnapshotSources = {},
): Promise<WipRestoreResult> {
  const now = io.now ?? new Date()
  const loadRepos = io.inspectRepos ?? inspectRepos
  const loadStashes = io.listRepoStashes ?? listRepoStashes
  const checkout = io.checkoutRepoBranch ?? checkoutRepoBranch
  const applyStash = io.applyAndDropRepoStash ?? applyAndDropRepoStash
  const startTaskTimer = io.applyTimerAction ?? applyTimerAction
  const startNoteTimer = io.applyNoteTimer ?? applyNoteTimer

  const snapshots = await readSnapshots()
  const target = snapshots.find((item) => item.id === id)
  if (!target) {
    throw new ApiError(404, 'Không tìm thấy WIP Snapshot này')
  }

  const liveRepos = await loadRepos()
  const liveById = new Map(liveRepos.map((repo) => [repo.id, repo]))

  const blockers: string[] = []
  for (const repoState of target.repos) {
    const live = liveById.get(repoState.repoId)
    if (!live || !live.exists) {
      blockers.push(`Không tìm thấy repo ${repoState.repoName}`)
      continue
    }
    if (live.dirty) {
      blockers.push(`${repoState.repoName} còn ${live.dirtyFiles.length} file chưa commit/stash`)
    }
  }
  if (blockers.length > 0) {
    throw new ApiError(
      409,
      'Không thể bung WIP vì repo hiện tại đang có thay đổi chưa lưu',
      blockers.join(' · '),
    )
  }

  const repoResults: WipRestoreRepoResult[] = []
  const warnings: string[] = []
  let allClean = true

  for (const repoState of target.repos) {
    const live = liveById.get(repoState.repoId)
    const repoPath = live?.path || repoState.path
    const co = await checkout(repoPath, repoState.branch)
    if (!co.ok) {
      allClean = false
      const msg = co.error || `Không checkout được nhánh ${repoState.branch}`
      warnings.push(`${repoState.repoName}: ${msg}`)
      repoResults.push({
        repoId: repoState.repoId,
        repoName: repoState.repoName,
        branch: repoState.branch,
        checkedOut: false,
        stashRestored: false,
        stashDropped: false,
        warning: null,
        error: msg,
      })
      continue
    }

    if (!repoState.hadDirtyChanges) {
      repoResults.push({
        repoId: repoState.repoId,
        repoName: repoState.repoName,
        branch: repoState.branch,
        checkedOut: true,
        stashRestored: false,
        stashDropped: false,
        warning: null,
        error: null,
      })
      continue
    }

    const stashEntries = await loadStashes(repoPath)
    const match = findMatchingStashEntry(stashEntries, target.id, repoState)
    if (!match) {
      const warn = 'Không tìm thấy stash khớp trong git stash list (có thể đã được pop thủ công trước đó).'
      warnings.push(`${repoState.repoName}: ${warn}`)
      repoResults.push({
        repoId: repoState.repoId,
        repoName: repoState.repoName,
        branch: repoState.branch,
        checkedOut: true,
        stashRestored: false,
        stashDropped: false,
        warning: warn,
        error: null,
      })
      continue
    }

    const applied = await applyStash(repoPath, match.ref)
    if (!applied.ok) {
      allClean = false
      const err = applied.error || 'Bung stash bị conflict — stash gốc vẫn được giữ nguyên.'
      warnings.push(`${repoState.repoName}: ${err}`)
      repoResults.push({
        repoId: repoState.repoId,
        repoName: repoState.repoName,
        branch: repoState.branch,
        checkedOut: true,
        stashRestored: false,
        stashDropped: false,
        warning: null,
        error: err,
      })
      continue
    }

    repoResults.push({
      repoId: repoState.repoId,
      repoName: repoState.repoName,
      branch: repoState.branch,
      checkedOut: true,
      stashRestored: true,
      stashDropped: applied.dropped,
      warning: applied.dropped ? null : 'Đã áp dụng stash nhưng chưa drop được entry cũ.',
      error: null,
    })
  }

  let timerResumed: string | null = null
  if (target.pausedTaskTimerKey) {
    try {
      await startTaskTimer(target.pausedTaskTimerKey, 'start')
      timerResumed = target.pausedTaskTimerKey
    } catch {
      warnings.push(`Không tự bật lại được timer cho ${target.pausedTaskTimerKey}`)
    }
  }

  let noteTimerResumed: string | null = null
  if (target.pausedNoteTimerId) {
    try {
      await startNoteTimer(target.pausedNoteTimerId, 'start', now)
      noteTimerResumed = target.pausedNoteTimerId
    } catch {
      // Note might have been archived/deleted.
    }
  }

  let updatedSnapshot: WipSnapshot = target
  if (allClean) {
    updatedSnapshot = {
      ...target,
      status: 'restored',
      restoredAt: now.toISOString(),
    }
    await withFileLock('wip-snapshots', async () => {
      const current = await readSnapshots()
      await writeSnapshots(current.map((item) => (item.id === target.id ? updatedSnapshot : item)))
    })
    if (target.breadcrumbNoteId) {
      const restoreBc =
        io.restoreBreadcrumbNote ??
        (io.applyNoteTimer
          ? undefined
          : async (noteId: string) => {
              await updateNote(noteId, { pinned: true, status: 'in_progress', archived: false }, now)
            })
      if (restoreBc) {
        await restoreBc(target.breadcrumbNoteId).catch(() => undefined)
      }
    }
  }

  return {
    ok: allClean,
    snapshot: updatedSnapshot,
    repoResults,
    timerResumed,
    noteTimerResumed,
    warnings,
  }
}

export async function deleteWipSnapshot(id: string): Promise<{ ok: boolean }> {
  await withFileLock('wip-snapshots', async () => {
    const current = await readSnapshots()
    const next = current.filter((item) => item.id !== id)
    await writeSnapshots(next)
  })
  return { ok: true }
}
