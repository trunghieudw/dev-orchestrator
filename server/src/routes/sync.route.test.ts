import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import express from 'express'
import { createApp } from '../app'
import { reloadConfig, resetConfigCacheForTests } from '../config'
import { EventHub, formatSseFrame } from '../services/event-hub'
import { appendJiraNotifications } from '../services/jira-notifications.service'
import { readJiraSyncConfig, updateJiraSyncConfig } from '../services/jira-sync-config.service'
import { createEventsRouter } from './sync.route'

type Server = ReturnType<express.Express['listen']>

async function listen(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  const server = await new Promise<Server>((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
  })
  const { port } = server.address() as AddressInfo
  return { server, baseUrl: `http://127.0.0.1:${port}` }
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections?.()
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
}

/** Đọc stream cho tới khi buffer khớp `until`, có timeout để test không treo. */
async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, until: (text: string) => boolean, timeoutMs = 3000) {
  const decoder = new TextDecoder()
  let text = ''
  const deadline = Date.now() + timeoutMs
  while (!until(text)) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error(`SSE timeout, received: ${JSON.stringify(text)}`)
    const chunk = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`SSE timeout, received: ${JSON.stringify(text)}`)), remaining)),
    ])
    if (chunk.done) break
    text += decoder.decode(chunk.value, { stream: true })
  }
  return text
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timeout')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('SSE event stream', { concurrency: false }, () => {
  it('sends headers, the initial status, published events and heartbeats, then cleans up on disconnect', async () => {
    const hub = new EventHub()
    const app = express()
    app.use('/api/events', createEventsRouter({ hub, heartbeatMs: 40, initialStatus: () => ({ state: 'idle' }) }))
    const { server, baseUrl } = await listen(app)
    const ac = new AbortController()
    try {
      const res = await fetch(`${baseUrl}/api/events/stream`, { signal: ac.signal })
      assert.equal(res.status, 200)
      assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/)
      assert.equal(res.headers.get('cache-control'), 'no-cache')
      const reader = res.body!.getReader()

      let text = await readUntil(reader, (t) => t.includes('event: jira:sync-status'))
      assert.match(text, /^retry: 5000\n\n/)
      assert.ok(text.includes(formatSseFrame('jira:sync-status', { state: 'idle' })))
      await waitFor(() => hub.listenerCount() === 1)

      hub.publish('jira:sync-events', { cycleId: 1, issueKeys: ['ACME-1'], note: 'line1\nline2' })
      text = await readUntil(reader, (t) => t.includes('event: jira:sync-events'))
      assert.ok(text.includes('data: {"cycleId":1,"issueKeys":["ACME-1"],"note":"line1\\nline2"}\n\n'))

      text = await readUntil(reader, (t) => t.includes(': ping\n\n'))
      assert.ok(text.includes(': ping'))

      ac.abort()
      await waitFor(() => hub.listenerCount() === 0)
    } finally {
      ac.abort()
      await close(server)
    }
  })

  it('keeps independent listeners per client', async () => {
    const hub = new EventHub()
    const app = express()
    app.use('/api/events', createEventsRouter({ hub, heartbeatMs: 10_000 }))
    const { server, baseUrl } = await listen(app)
    const first = new AbortController()
    const second = new AbortController()
    try {
      const a = await fetch(`${baseUrl}/api/events/stream`, { signal: first.signal })
      const b = await fetch(`${baseUrl}/api/events/stream`, { signal: second.signal })
      await waitFor(() => hub.listenerCount() === 2)
      first.abort()
      await waitFor(() => hub.listenerCount() === 1)
      hub.publish('jira:sync-status', { state: 'polling' })
      const text = await readUntil(b.body!.getReader(), (t) => t.includes('"polling"'))
      assert.ok(text.includes('event: jira:sync-status'))
      void a
    } finally {
      first.abort()
      second.abort()
      await close(server)
    }
  })
})

describe('Jira sync routes & config (createApp)', { concurrency: false }, () => {
  let tmpHome = ''
  let prevHome: string | undefined
  let prevDemo: string | undefined
  let prevPat: string | undefined

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-sync-'))
    prevHome = process.env.DEV_ORCHESTRATOR_HOME
    prevDemo = process.env.DEV_ORCHESTRATOR_DEMO_MODE
    prevPat = process.env.JIRA_PAT
    process.env.DEV_ORCHESTRATOR_HOME = tmpHome
    delete process.env.DEV_ORCHESTRATOR_DEMO_MODE
    delete process.env.JIRA_PAT
    reloadConfig({ rootDir: tmpHome, homeDir: tmpHome, overrideEnv: true, migrateLegacy: false })
  })

  afterEach(async () => {
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome
    if (prevDemo === undefined) delete process.env.DEV_ORCHESTRATOR_DEMO_MODE
    else process.env.DEV_ORCHESTRATOR_DEMO_MODE = prevDemo
    if (prevPat === undefined) delete process.env.JIRA_PAT
    else process.env.JIRA_PAT = prevPat
    resetConfigCacheForTests()
    await fs.rm(tmpHome, { recursive: true, force: true })
  })

  it('returns safe defaults when jira-sync.config.json is missing and persists partial updates with schemaVersion', async () => {
    const defaults = await readJiraSyncConfig()
    assert.deepEqual(defaults, {
      schemaVersion: 1,
      enabled: true,
      intervalSec: 60,
      desktopNotifications: true,
      dnd: false,
      notifyEventTypes: ['status_changed', 'assigned_to_me', 'comment_added', 'issue_updated'],
    })

    const saved = await updateJiraSyncConfig({ intervalSec: 180, dnd: true, notifyEventTypes: ['comment_added', 'status_changed'] })
    assert.equal(saved.intervalSec, 180)
    assert.equal(saved.enabled, true)
    assert.deepEqual(saved.notifyEventTypes, ['status_changed', 'comment_added'])

    const onDisk = JSON.parse(await fs.readFile(path.join(tmpHome, 'data', 'jira-sync.config.json'), 'utf8'))
    assert.equal(onDisk.schemaVersion, 1)
    assert.equal(onDisk.dnd, true)

    await assert.rejects(() => updateJiraSyncConfig({ intervalSec: 30 }), /không hợp lệ/)
    await assert.rejects(() => updateJiraSyncConfig({ notifyEventTypes: ['boom'] }), /không hợp lệ/)
  })

  it('reads legacy unversioned config files and refuses to overwrite a newer schemaVersion', async () => {
    const file = path.join(tmpHome, 'data', 'jira-sync.config.json')
    await fs.writeFile(file, JSON.stringify({ enabled: false, intervalSec: 300 }), 'utf8')
    const legacy = await readJiraSyncConfig()
    assert.equal(legacy.enabled, false)
    assert.equal(legacy.intervalSec, 300)
    assert.equal(legacy.schemaVersion, 1)

    await fs.writeFile(file, JSON.stringify({ schemaVersion: 99, enabled: true }), 'utf8')
    await assert.rejects(() => updateJiraSyncConfig({ enabled: false }), (error: Error) => error.name === 'SchemaVersionTooNewError')
    const untouched = JSON.parse(await fs.readFile(file, 'utf8'))
    assert.equal(untouched.schemaVersion, 99)
  })

  it('exposes status/config/trigger/visibility endpoints without leaking secrets', async () => {
    const { app } = createApp({ clientDistDir: path.join(tmpHome, 'no-client') })
    const { server, baseUrl } = await listen(app)
    try {
      const status = await fetch(`${baseUrl}/api/sync/jira/status`)
      assert.equal(status.status, 200)
      const statusJson = (await status.json()) as { state: string; intervalSec: number }
      assert.equal(typeof statusJson.state, 'string')

      const put = await fetch(`${baseUrl}/api/sync/jira/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intervalSec: 300 }),
      })
      assert.equal(put.status, 200)
      assert.equal(((await put.json()) as { intervalSec: number }).intervalSec, 300)

      const bad = await fetch(`${baseUrl}/api/sync/jira/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intervalSec: 7 }),
      })
      assert.equal(bad.status, 400)

      const trigger = await fetch(`${baseUrl}/api/sync/jira/trigger`, { method: 'POST' })
      assert.equal(trigger.status, 200)
      const triggerJson = (await trigger.json()) as { accepted: boolean; reason?: string }
      assert.equal(triggerJson.accepted, false)
      assert.equal(triggerJson.reason, 'stopped')

      const visibility = await fetch(`${baseUrl}/api/sync/jira/visibility`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visible: false }),
      })
      assert.equal(visibility.status, 200)
      assert.equal(((await visibility.json()) as { visible: boolean }).visible, false)
      await fetch(`${baseUrl}/api/sync/jira/visibility`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visible: true }),
      })

      const badVisibility = await fetch(`${baseUrl}/api/sync/jira/visibility`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visible: 'yes' }),
      })
      assert.equal(badVisibility.status, 400)

      // Hộp thư Chuông thông báo (GET / read / read-all / DELETE)
      await appendJiraNotifications(
        [
          {
            type: 'status_changed',
            issueKey: 'ACME-900',
            issueSummary: 'Test notification',
            message: 'In Progress → Re-open',
            notify: true,
          },
          {
            type: 'comment_added',
            issueKey: 'ACME-901',
            issueSummary: 'Another task',
            message: 'Có 1 bình luận mới',
            notify: true,
          },
        ],
        '2026-12-09T10:00:00.000Z',
      )

      const listRes = (await (await fetch(`${baseUrl}/api/sync/jira/notifications`)).json()) as {
        items: Array<{ id: string; issueKey: string; read: boolean }>
        unreadCount: number
      }
      assert.equal(listRes.unreadCount, 2)
      assert.equal(listRes.items.length, 2)

      const readOne = (await (
        await fetch(`${baseUrl}/api/sync/jira/notifications/${listRes.items[0]!.id}/read`, { method: 'POST' })
      ).json()) as { unreadCount: number }
      assert.equal(readOne.unreadCount, 1)

      const readAll = (await (
        await fetch(`${baseUrl}/api/sync/jira/notifications/read-all`, { method: 'POST' })
      ).json()) as { unreadCount: number }
      assert.equal(readAll.unreadCount, 0)

      const cleared = (await (
        await fetch(`${baseUrl}/api/sync/jira/notifications`, { method: 'DELETE' })
      ).json()) as { items: unknown[]; unreadCount: number }
      assert.deepEqual(cleared, { items: [], unreadCount: 0 })
    } finally {
      await close(server)
    }
  })

  it('serves a read-only stream and stub sync endpoints in Demo Mode', async () => {
    process.env.DEV_ORCHESTRATOR_DEMO_MODE = 'true'
    const { app } = createApp({ clientDistDir: path.join(tmpHome, 'no-client') })
    const { server, baseUrl } = await listen(app)
    const ac = new AbortController()
    try {
      const status = (await (await fetch(`${baseUrl}/api/sync/jira/status`)).json()) as { state: string }
      assert.equal(status.state, 'demo')
      const trigger = (await (await fetch(`${baseUrl}/api/sync/jira/trigger`, { method: 'POST' })).json()) as {
        accepted: boolean
        reason: string
      }
      assert.deepEqual([trigger.accepted, trigger.reason], [false, 'demo'])

      // PUT config ở Demo Mode validate y hệt route thật nhưng không ghi file.
      const putConfig = (body: unknown) =>
        fetch(`${baseUrl}/api/sync/jira/config`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      const valid = await putConfig({ dnd: true, intervalSec: 180, notifyEventTypes: ['comment_added', 'status_changed'] })
      assert.equal(valid.status, 200)
      const validJson = (await valid.json()) as { dnd: boolean; intervalSec: number; enabled: boolean; notifyEventTypes: string[]; schemaVersion: number }
      assert.equal(validJson.dnd, true)
      assert.equal(validJson.intervalSec, 180)
      assert.equal(validJson.enabled, true)
      assert.deepEqual(validJson.notifyEventTypes, ['status_changed', 'comment_added'])
      assert.equal(validJson.schemaVersion, 1)
      for (const bad of [{ intervalSec: 7 }, { dnd: 'yes' }, { notifyEventTypes: ['boom'] }, { enabled: 1 }]) {
        const res = await putConfig(bad)
        assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(bad)}`)
        const json = (await res.json()) as { error: string; status: number }
        assert.equal(json.status, 400)
        assert.match(json.error, /không hợp lệ/)
      }

      const stream = await fetch(`${baseUrl}/api/events/stream`, { signal: ac.signal })
      assert.equal(stream.status, 200)
      assert.match(stream.headers.get('content-type') ?? '', /^text\/event-stream/)
      const text = await readUntil(stream.body!.getReader(), (t) => t.includes('event: jira:sync-status'))
      assert.ok(text.includes('"state":"demo"'))

      const demoNotifs = (await (await fetch(`${baseUrl}/api/sync/jira/notifications`)).json()) as {
        items: Array<{ issueKey: string; read: boolean }>
        unreadCount: number
      }
      assert.equal(demoNotifs.items.length, 3)
      assert.equal(demoNotifs.unreadCount, 2)
      assert.equal(demoNotifs.items[0]!.issueKey, 'ACME-1042')

      await fs.access(path.join(tmpHome, 'data', 'jira-sync.config.json')).then(
        () => assert.fail('Demo Mode must not write jira-sync.config.json'),
        () => undefined,
      )
    } finally {
      ac.abort()
      await close(server)
    }
  })
})
