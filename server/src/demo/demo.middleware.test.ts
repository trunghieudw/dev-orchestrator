import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createApp } from '../app'
import { reloadConfig } from '../config'

describe('Demo Showcase Mode guard', { concurrency: false }, () => {
  let tmpRoot = ''
  let prevDemoEnv: string | undefined
  let prevHomeEnv: string | undefined

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-demo-guard-'))
    prevDemoEnv = process.env.DEV_ORCHESTRATOR_DEMO_MODE
    prevHomeEnv = process.env.DEV_ORCHESTRATOR_HOME
    process.env.DEV_ORCHESTRATOR_HOME = tmpRoot
    delete process.env.JIRA_PAT
    delete process.env.CONFLUENCE_PAT
    reloadConfig({ rootDir: tmpRoot, homeDir: tmpRoot, overrideEnv: true, migrateLegacy: false })
  })

  afterEach(async () => {
    if (prevDemoEnv === undefined) delete process.env.DEV_ORCHESTRATOR_DEMO_MODE
    else process.env.DEV_ORCHESTRATOR_DEMO_MODE = prevDemoEnv

    if (prevHomeEnv === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHomeEnv

    reloadConfig()
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('does NOT intercept /api/* routes when DEV_ORCHESTRATOR_DEMO_MODE is unset or false', async () => {
    delete process.env.DEV_ORCHESTRATOR_DEMO_MODE
    const { app } = createApp({ clientDistDir: path.join(tmpRoot, 'no-client') })
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })

    try {
      const address = server.address() as AddressInfo
      const baseUrl = `http://127.0.0.1:${address.port}`

      const setupRes = await fetch(`${baseUrl}/api/setup/status`)
      assert.equal(setupRes.status, 200)
      const setupJson = (await setupRes.json()) as { needsOnboarding: boolean; jiraBaseUrl: string }
      assert.equal(setupJson.needsOnboarding, true)
      assert.notEqual(setupJson.jiraBaseUrl, 'https://jira.acme.local')
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
    }
  })

  it('serves clean ACME demo fixtures across key endpoints when DEV_ORCHESTRATOR_DEMO_MODE=true', async () => {
    process.env.DEV_ORCHESTRATOR_DEMO_MODE = 'true'
    const { app } = createApp({ clientDistDir: path.join(tmpRoot, 'no-client') })
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })

    try {
      const address = server.address() as AddressInfo
      const baseUrl = `http://127.0.0.1:${address.port}`

      const setupRes = await fetch(`${baseUrl}/api/setup/status`)
      const setupJson = (await setupRes.json()) as { needsOnboarding: boolean; jiraBaseUrl: string }
      assert.equal(setupJson.needsOnboarding, false)
      assert.equal(setupJson.jiraBaseUrl, 'https://jira.acme.local')

      const tasksRes = await fetch(`${baseUrl}/api/jira/my-tasks`)
      const tasksJson = (await tasksRes.json()) as { issues: Array<{ key: string }> }
      assert.equal(tasksJson.issues.some((t) => t.key === 'ACME-1042'), true)

      const suiteRes = await fetch(`${baseUrl}/api/api-test/tasks/ACME-1042`)
      const suiteJson = (await suiteRes.json()) as { cases: Array<{ lastRun?: { status: number; durationMs: number } }> }
      assert.equal(suiteJson.cases[0]?.lastRun?.status, 200)
      assert.equal(suiteJson.cases[0]?.lastRun?.durationMs, 84)

      const activityRes = await fetch(`${baseUrl}/api/reports/activity`)
      const activityJson = (await activityRes.json()) as { summary: { currentStreakDays: number }; todayBreakdown: { totalLoggedSeconds: number } }
      assert.equal(activityJson.summary.currentStreakDays, 12)
      assert.equal(activityJson.todayBreakdown.totalLoggedSeconds, 27000)
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
    }
  })
})
