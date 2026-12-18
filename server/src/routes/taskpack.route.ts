import { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import {
  appendNoteToTaskPack,
  generateTaskPack,
  markBreakdownSyncApplied,
  readBreakdownSyncState,
  saveBreakdownPromptFile,
} from '../services/taskpack.service'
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
})

const generateSchema = z.object({
  issue: issueSchema,
  parent: issueSchema.nullable().optional(),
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

taskpackRouter.post('/generate', async (req, res, next) => {
  try {
    const body = generateSchema.parse(req.body)
    const result = await generateTaskPack({
      issue: body.issue,
      parent: body.parent ?? null,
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
    })
    res.json(result)
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu task pack không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})
