import { Router } from 'express'
import fs from 'node:fs'
import { getConfig, resolveAppHomeDir } from '../config'
import { getBuildInfo } from '../utils/build-info'
import { ApiError } from '../utils/http'
import { auditStorageSchemas, SchemaVersionTooNewError } from '../utils/storage-guard'
import { evaluateVersionFloor } from '../utils/version-floor'
import * as confluenceService from '../services/confluence.service'
import { getActiveLogworkSubmissions } from '../services/daily-logwork.service'
import * as jiraService from '../services/jira.service'
import { inspectRepos } from '../services/git.service'

export const healthRouter = Router()

async function settle<T>(run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; message: string; status: number }> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, message: error.message, status: error.status }
    }
    return { ok: false, message: error instanceof Error ? error.message : 'Lỗi không xác định', status: 500 }
  }
}

healthRouter.get('/', async (req, res, next) => {
  try {
    const buildInfo = getBuildInfo()
    const versionFloor = evaluateVersionFloor(buildInfo.version)
    const homeDir = resolveAppHomeDir()
    const storageGuard = auditStorageSchemas(homeDir)

    const fastRaw = typeof req.query.fast === 'string' ? req.query.fast.trim().toLowerCase() : ''
    if (fastRaw === '1' || fastRaw === 'true') {
      res.json({
        ok: true,
        fast: true,
        status: 'ok',
        activeSubmissions: getActiveLogworkSubmissions(),
        storageGuard,
        versionFloor,
        uptimeSeconds: Math.floor(process.uptime()),
      })
      return
    }

    let config
    try {
      config = getConfig()
    } catch (error) {
      if (error instanceof SchemaVersionTooNewError) {
        res.json({
          jira: { ok: false, displayName: null, name: null, emailAddress: null, message: 'Đang khóa bởi Storage Guard' },
          confluence: { ok: false, displayName: null, username: null, message: 'Đang khóa bởi Storage Guard' },
          aiTasksRoot: { ok: false, path: '', message: 'Đang khóa bởi Storage Guard' },
          repos: [],
          storageGuard,
          versionFloor,
          activeSubmissions: getActiveLogworkSubmissions(),
        })
        return
      }
      throw error
    }

    const [jira, confluence, repos] = await Promise.all([
      settle(() => jiraService.testConnection()),
      settle(() => confluenceService.testConnection()),
      inspectRepos(),
    ])

    let aiTasksOk = false
    let aiTasksMessage: string | null = null
    try {
      aiTasksOk = fs.existsSync(config.aiTasksRoot) && fs.statSync(config.aiTasksRoot).isDirectory()
      if (!aiTasksOk) aiTasksMessage = 'Thư mục chưa tồn tại. Sẽ được tạo khi xuất task pack.'
    } catch (error) {
      aiTasksMessage = error instanceof Error ? error.message : 'Không đọc được aiTasksRoot'
    }

    res.json({
      jira: jira.ok
        ? { ok: true, displayName: jira.value.displayName, name: jira.value.name, emailAddress: jira.value.emailAddress, message: null }
        : { ok: false, displayName: null, name: null, emailAddress: null, message: jira.message },
      confluence: confluence.ok
        ? { ok: true, displayName: confluence.value.displayName, username: confluence.value.username, message: null }
        : { ok: false, displayName: null, username: null, message: confluence.message },
      aiTasksRoot: { ok: aiTasksOk, path: config.aiTasksRoot, message: aiTasksMessage },
      repos,
      storageGuard,
      versionFloor,
      activeSubmissions: getActiveLogworkSubmissions(),
    })
  } catch (error) {
    next(error)
  }
})
