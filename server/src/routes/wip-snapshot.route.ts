import { Router } from 'express'
import { deleteWipSnapshot, listWipSnapshots, restoreWipSnapshot, saveWipSnapshot } from '../services/wip-snapshot.service'

export const wipSnapshotRouter = Router()

wipSnapshotRouter.get('/', async (_req, res, next) => {
  try {
    res.json(await listWipSnapshots())
  } catch (error) {
    next(error)
  }
})

wipSnapshotRouter.post('/', async (req, res, next) => {
  try {
    res.json(await saveWipSnapshot(req.body ?? {}))
  } catch (error) {
    next(error)
  }
})

wipSnapshotRouter.post('/:id/restore', async (req, res, next) => {
  try {
    res.json(await restoreWipSnapshot(req.params.id))
  } catch (error) {
    next(error)
  }
})

wipSnapshotRouter.delete('/:id', async (req, res, next) => {
  try {
    res.json(await deleteWipSnapshot(req.params.id))
  } catch (error) {
    next(error)
  }
})
