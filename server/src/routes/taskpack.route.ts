import fs from 'node:fs'
import { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import {
  appendNoteToTaskPack,
  generateBatchSubtaskTaskPacks,
  generateTaskPack,
  markBreakdownSyncApplied,
  readBreakdownSyncState,
  readVerificationReport,
  resolveVerificationScreenshotPath,
  saveBreakdownPromptFile,
  type PackIssue,
} from '../services/taskpack.service'
import { getPackIssuesByKeys } from '../services/jira.service'
import { listNotes } from '../services/notes.service'
import {
  ensureTaskGraphBootstrapped,
  extractBacklinkKeys,
  findRelatedAiTasks,
  readHandoverMarkdown,
  rebuildTaskGraphIndex,
  resolveKnowledgePaths,
  safeDossierPath,
  syncTaskKnowledgeForFolder,
  type RelatedTaskNote,
} from '../utils/task-graph'
import { fetchPageAsMarkdown } from '../services/confluence.service'

export const taskpackRouter = Router()
export const confluenceRouter = Router()

const issueSchema = z.object({
  key: z.string().min(1).max(40),
  summary: z.string().max(500).default(''),
  url: z.string().max(500).optional(),
  issueType: z.string().max(80).optional(),
  status: z.string().max(80).optional(),
  estimate: z.string().max(80).nullable().optional(),
  descriptionMarkdown: z.string().max(500_000).optional(),
  components: z.array(z.string().trim().max(120)).max(30).optional(),
  labels: z.array(z.string().trim().max(120)).max(30).optional(),
  jiraLinks: z
    .array(
      z.object({
        type: z.string().trim().max(80),
        key: z.string().trim().min(1).max(40),
      }),
    )
    .max(50)
    .optional(),
})

const generateSchema = z.object({
  issue: issueSchema,
  parent: issueSchema.nullable().optional(),
  includedSubtasks: z.array(issueSchema).max(50).optional(),
  folderKey: z.string().min(1).max(40),
  confluenceDocs: z
    .array(
      z.object({
        url: z.string().min(1).max(2000),
        title: z.string().max(500).optional(),
        markdown: z.string().max(2_000_000).optional(),
        selected: z.boolean().optional(),
      }),
    )
    .max(30),
  figmaUrls: z.array(z.string().max(2000)).max(30),
  selectedRepos: z
    .array(
      z.object({
        repoId: z.string().min(1).max(40),
        branchName: z.string().min(1).max(200),
        commitPrefix: z.string().min(1).max(40),
        baseBranch: z.string().trim().max(160).optional(),
      }),
    )
    .max(10),
  extraNotes: z.string().max(50_000).optional(),
  pastedImages: z
    .array(
      z.object({
        filename: z.string().trim().min(1).max(200),
        caption: z.string().trim().max(300).optional(),
        dataBase64: z.string().max(22_000_000).optional(),
      }),
    )
    .max(30)
    .optional(),
  jiraAttachments: z
    .array(
      z.object({
        id: z.string().trim().regex(/^\d+$/),
        filename: z.string().trim().min(1).max(240),
        selected: z.boolean().optional(),
      }),
    )
    .max(50)
    .optional(),
  specMarkdown: z.string().max(2_000_000).optional(),
  dryRun: z.boolean().optional(),
  promptProfile: z.enum(['light', 'standard', 'strict']).optional(),
  acceptanceCriteria: z.array(z.string().trim().max(400)).max(30).optional(),
  relatedFolderKeys: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  includeParentDossier: z.boolean().optional(),
})

confluenceRouter.post('/preview', async (req, res, next) => {
  try {
    const body = z.object({ url: z.string().min(1).max(2000) }).parse(req.body)
    const page = await fetchPageAsMarkdown(body.url)
    res.json({ pageId: page.pageId, title: page.title, markdown: page.markdown, url: page.url, spaceKey: page.spaceKey })
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Thiếu URL Confluence', error.flatten()))
      return
    }
    next(error)
  }
})

taskpackRouter.post('/append-note', async (req, res, next) => {
  try {
    const body = z
      .object({
        folderKey: z.string().min(1).max(40),
        targetFile: z.enum(['spec.md', 'kickoff-prompt.md']).optional(),
        title: z.string().trim().min(1).max(500),
        body: z.string().max(100_000).optional(),
      })
      .parse(req.body ?? {})
    res.json(await appendNoteToTaskPack(body))
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu gắn ghi chú không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

taskpackRouter.post('/save-breakdown-prompt', async (req, res, next) => {
  try {
    const body = z
      .object({
        folderKey: z.string().min(1).max(40),
        issueKey: z.string().min(1).max(40).optional(),
        promptMarkdown: z.string().trim().min(1).max(500_000),
      })
      .parse(req.body ?? {})
    res.json(await saveBreakdownPromptFile(body))
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu prompt phân rã US không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

taskpackRouter.get('/breakdown-sync', (req, res, next) => {
  try {
    const query = z
      .object({
        folderKey: z.string().trim().min(1).max(40),
        issueKey: z.string().trim().min(1).max(40).optional(),
      })
      .parse(req.query ?? {})
    res.json(readBreakdownSyncState(query))
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Tham số đồng bộ phân rã US không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

taskpackRouter.post('/breakdown-sync/applied', async (req, res, next) => {
  try {
    const body = z
      .object({
        folderKey: z.string().trim().min(1).max(40),
        issueKey: z.string().trim().min(1).max(40).optional(),
        contentHash: z.string().trim().regex(/^[a-fA-F0-9]{64}$/),
        createdKeys: z.array(z.string().trim().min(1).max(40)).max(50),
      })
      .parse(req.body ?? {})
    res.json(await markBreakdownSyncApplied(body))
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu xác nhận đồng bộ không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

async function loadNotesForKnowledgeGraph(issueKey: string): Promise<{
  relatedNotes: RelatedTaskNote[]
  devNoteBacklinks: string[]
}> {
  try {
    const { notes } = await listNotes({ includeClosed: true })
    const upperKey = issueKey.trim().toUpperCase()
    const relatedNotes: RelatedTaskNote[] = notes
      .filter((note) => note.kind === 'debug_recipe' || note.scope === 'playbook')
      .map((note) => ({
        id: note.id,
        title: note.title,
        body: note.body,
        kind: note.kind,
        scope: note.scope,
        linkedIssueKey: note.linkedIssueKey,
      }))
    const backlinkKeys = new Set<string>()
    for (const note of notes) {
      if ((note.linkedIssueKey ?? '').toUpperCase() === upperKey) {
        for (const k of extractBacklinkKeys([note.title, note.body])) {
          if (k !== upperKey) backlinkKeys.add(k)
        }
      } else if (`${note.title}\n${note.body}`.toUpperCase().includes(`[[${upperKey}]]`)) {
        if (note.linkedIssueKey) backlinkKeys.add(note.linkedIssueKey.toUpperCase())
      }
    }
    return { relatedNotes, devNoteBacklinks: [...backlinkKeys] }
  } catch {
    return { relatedNotes: [], devNoteBacklinks: [] }
  }
}

taskpackRouter.get('/verification-report', async (req, res, next) => {
  try {
    const query = z
      .object({
        folderKey: z.string().trim().min(1).max(40),
      })
      .parse(req.query ?? {})
    const report = readVerificationReport(query.folderKey)
    if (report.exists) {
      await syncTaskKnowledgeForFolder(query.folderKey).catch(() => undefined)
    }
    res.json(report)
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Tham số folderKey không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

taskpackRouter.get('/related', async (req, res, next) => {
  try {
    const query = z
      .object({
        issueKey: z.string().trim().min(1).max(40),
        parentKey: z.string().trim().max(40).optional(),
        epicKey: z.string().trim().max(40).optional(),
        folderKey: z.string().trim().max(40).optional(),
        summary: z.string().trim().max(500).optional(),
        components: z.string().trim().max(1000).optional(),
        labels: z.string().trim().max(1000).optional(),
      })
      .parse(req.query ?? {})
    const index = await ensureTaskGraphBootstrapped()
    const { devNoteBacklinks } = await loadNotesForKnowledgeGraph(query.issueKey)
    const parseCsv = (raw?: string) => (raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [])
    const matches = findRelatedAiTasks(
      {
        folderKey: query.folderKey || undefined,
        issueKey: query.issueKey,
        parentKey: query.parentKey || null,
        epicKey: query.epicKey || null,
        summary: query.summary || '',
        components: parseCsv(query.components),
        labels: parseCsv(query.labels),
        devNoteBacklinks,
      },
      index.entries,
    )
    const dossierGroupKey = (query.parentKey || query.epicKey || '').trim().toUpperCase()
    const { dossiersDir } = resolveKnowledgePaths()
    let dossierAvailable = false
    if (dossierGroupKey && /^[A-Z][A-Z0-9]+-\d+$/.test(dossierGroupKey)) {
      try {
        dossierAvailable = fs.existsSync(safeDossierPath(dossiersDir, dossierGroupKey).filePath)
      } catch {
        dossierAvailable = false
      }
    }
    res.json({
      matches,
      indexTotal: index.entries.length,
      dossierAvailable,
      dossierGroupKey: dossierAvailable ? dossierGroupKey : null,
    })
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Tham số tìm task liên quan không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

const handleRebuildGraph: RequestHandler = async (_req, res, next) => {
  try {
    const result = await rebuildTaskGraphIndex()
    res.json({
      ok: result.ok,
      indexPath: result.indexPath,
      totalEntries: result.totalEntries,
      dossiersUpdated: result.dossiersUpdated,
    })
  } catch (error) {
    next(error)
  }
}

taskpackRouter.post('/knowledge/rebuild', handleRebuildGraph)
taskpackRouter.post('/graph/rebuild', handleRebuildGraph)

taskpackRouter.get('/handover', (req, res, next) => {
  try {
    const query = z
      .object({
        folderKey: z.string().trim().min(1).max(40),
      })
      .parse(req.query ?? {})
    res.json(readHandoverMarkdown(query.folderKey))
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Tham số folderKey không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

taskpackRouter.get('/verification-asset', (req, res, next) => {
  try {
    const query = z
      .object({
        folderKey: z.string().trim().min(1).max(40),
        file: z.string().trim().min(1).max(160),
      })
      .parse(req.query ?? {})
    const resolved = resolveVerificationScreenshotPath(query.folderKey, query.file)
    if (!fs.existsSync(resolved.filePath)) {
      next(new ApiError(404, 'Không tìm thấy ảnh screenshot bằng chứng'))
      return
    }
    const stat = fs.statSync(resolved.filePath)
    if (!stat.isFile() || stat.size > 15 * 1024 * 1024) {
      next(new ApiError(404, 'Ảnh screenshot không hợp lệ hoặc vượt quá 15 MB'))
      return
    }
    res.setHeader('Content-Type', resolved.mimeType)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    res.sendFile(resolved.filePath)
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Tham số ảnh screenshot không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

async function enrichSubtasksForPack(subtasks: PackIssue[] | undefined): Promise<PackIssue[]> {
  if (!subtasks || subtasks.length === 0) return []
  const missingKeys = subtasks
    .filter((sub) => !sub.descriptionMarkdown)
    .map((sub) => sub.key.trim().toUpperCase())
  if (missingKeys.length === 0) return subtasks
  try {
    const details = await getPackIssuesByKeys(missingKeys)
    return subtasks.map((sub) => {
      const detail = details.get(sub.key.trim().toUpperCase())
      if (!detail) return sub
      return {
        ...sub,
        summary: sub.summary || detail.summary,
        url: sub.url || detail.url,
        issueType: sub.issueType || detail.issueType,
        status: sub.status || detail.status,
        estimate: sub.estimate ?? detail.estimate,
        descriptionMarkdown: sub.descriptionMarkdown || detail.descriptionMarkdown,
        components: sub.components?.length ? sub.components : detail.components,
        labels: sub.labels?.length ? sub.labels : detail.labels,
        jiraLinks: sub.jiraLinks?.length ? sub.jiraLinks : detail.jiraLinks,
      }
    })
  } catch {
    return subtasks
  }
}

taskpackRouter.post('/generate', async (req, res, next) => {
  try {
    const body = generateSchema.parse(req.body)
    const { relatedNotes, devNoteBacklinks } = await loadNotesForKnowledgeGraph(body.issue.key)
    const includedSubtasks = body.dryRun
      ? body.includedSubtasks ?? []
      : await enrichSubtasksForPack(body.includedSubtasks)
    const result = await generateTaskPack(
      {
        issue: body.issue,
        parent: body.parent ?? null,
        includedSubtasks,
        folderKey: body.folderKey,
        confluenceDocs: body.confluenceDocs,
        figmaUrls: body.figmaUrls,
        selectedRepos: body.selectedRepos.map((repo) => ({
          ...repo,
          commitPrefix: repo.commitPrefix.replace(/[\r\n]/g, ' ').trim(),
        })),
        extraNotes: body.extraNotes,
        pastedImages: body.pastedImages,
        jiraAttachments: body.jiraAttachments,
        specMarkdown: body.specMarkdown,
        dryRun: body.dryRun,
        promptProfile: body.promptProfile,
        acceptanceCriteria: body.acceptanceCriteria,
        relatedFolderKeys: body.relatedFolderKeys,
        includeParentDossier: body.includeParentDossier,
      },
      { relatedNotes, devNoteBacklinks },
    )
    res.json(result)
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu task pack không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

const batchGenerateSchema = z.object({
  parentIssue: issueSchema,
  subtasks: z.array(issueSchema).min(1).max(50),
  confluenceDocs: generateSchema.shape.confluenceDocs,
  figmaUrls: generateSchema.shape.figmaUrls,
  selectedRepos: z
    .array(
      z.object({
        repoId: z.string().min(1).max(40),
        baseBranch: z.string().trim().max(160).optional(),
        useSharedParentBranch: z.boolean().optional(),
        sharedBranchName: z.string().trim().max(200).optional(),
        branchType: z.enum(['feature', 'bugfix', 'hotfix']).optional(),
      }),
    )
    .max(10),
  extraNotes: z.string().max(50_000).optional(),
  promptProfile: z.enum(['light', 'standard', 'strict']).optional(),
  acceptanceCriteria: z.array(z.string().trim().max(400)).max(30).optional(),
  relatedFolderKeys: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  includeParentDossier: z.boolean().optional(),
})

taskpackRouter.post('/generate-batch', async (req, res, next) => {
  try {
    const body = batchGenerateSchema.parse(req.body)
    const { relatedNotes, devNoteBacklinks } = await loadNotesForKnowledgeGraph(body.parentIssue.key)
    const enrichedSubtasks = await enrichSubtasksForPack(body.subtasks)
    const result = await generateBatchSubtaskTaskPacks(
      {
        parentIssue: body.parentIssue,
        subtasks: enrichedSubtasks,
        confluenceDocs: body.confluenceDocs,
        figmaUrls: body.figmaUrls,
        selectedRepos: body.selectedRepos,
        extraNotes: body.extraNotes,
        promptProfile: body.promptProfile,
        acceptanceCriteria: body.acceptanceCriteria,
        relatedFolderKeys: body.relatedFolderKeys,
        includeParentDossier: body.includeParentDossier,
      },
      { relatedNotes, devNoteBacklinks },
    )
    res.json(result)
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu xuất batch task pack không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})
