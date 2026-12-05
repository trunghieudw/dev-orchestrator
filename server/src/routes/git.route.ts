import { Router } from 'express'
import { z } from 'zod'
import { BASE_REF_MAX_LENGTH } from '../utils/git-ref'
import { ApiError } from '../utils/http'
import { checkRepoConflicts, createBranches, getLastConflictChecks } from '../services/git.service'

export const gitRouter = Router()

const bodySchema = z.object({
  items: z
    .array(
      z.object({
        repoId: z.string().min(1).max(40),
        branchName: z.string().min(1).max(200),
        allowDirty: z.boolean().optional(),
        // Không refine ở đây: createBranches tự kiểm tra từng repo để một nhánh gốc sai không làm hỏng cả lô.
        baseBranch: z.string().trim().max(BASE_REF_MAX_LENGTH).optional(),
      }),
    )
    .min(1)
    .max(10),
})

const checkConflictsSchema = z.object({
  repoIds: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  fetch: z.boolean().optional().default(true),
  targetBranch: z.string().trim().min(1).max(160).optional(),
})

gitRouter.post('/create-branches', async (req, res, next) => {
  try {
    const body = bodySchema.parse(req.body)
    const results = await createBranches(body.items)
    res.json({ results })
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu tạo nhánh không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

gitRouter.post('/check-conflicts', async (req, res, next) => {
  try {
    const body = checkConflictsSchema.parse(req.body ?? {})
    const result = await checkRepoConflicts({
      repoIds: body.repoIds,
      fetch: body.fetch,
      targetBranch: body.targetBranch,
    })
    res.json(result)
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Tham số kiểm tra conflict không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})

gitRouter.get('/conflicts/last', (_req, res, next) => {
  try {
    res.json(getLastConflictChecks())
  } catch (error) {
    next(error)
  }
})
