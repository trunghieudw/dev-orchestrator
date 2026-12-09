import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { reloadConfig, resetConfigCacheForTests } from '../config'
import { SchemaVersionTooNewError } from '../utils/storage-guard'
import {
  JIRA_NOTIFICATIONS_FILE,
  MAX_STORED_NOTIFICATIONS,
  appendJiraNotifications,
  clearJiraNotifications,
  listJiraNotifications,
  markAllJiraNotificationsRead,
  markJiraNotificationRead,
  type JiraNotificationInput,
} from './jira-notifications.service'

function sampleEvent(overrides: Partial<JiraNotificationInput> = {}): JiraNotificationInput {
  return {
    type: 'comment_added',
    issueKey: 'ACME-1042',
    issueSummary: 'Batch receipt validation',
    message: 'Có 1 bình luận mới',
    notify: true,
    ...overrides,
  }
}

describe('jira-notifications.service', { concurrency: false }, () => {
  let tmpHome = ''
  const prevHome = process.env.DEV_ORCHESTRATOR_HOME

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-notifs-'))
    process.env.DEV_ORCHESTRATOR_HOME = tmpHome
    resetConfigCacheForTests()
    reloadConfig()
  })

  afterEach(async () => {
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome
    resetConfigCacheForTests()
    await fs.rm(tmpHome, { recursive: true, force: true })
  })

  it('returns empty list when file does not exist yet', async () => {
    const result = await listJiraNotifications()
    assert.deepEqual(result, { items: [], unreadCount: 0 })
  })

  it('persists notifiable events newest-first with schemaVersion=1 and skips notify=false events', async () => {
    const first = await appendJiraNotifications(
      [
        sampleEvent({ issueKey: 'ACME-1', type: 'status_changed', message: 'To Do → In Progress', notify: true }),
        sampleEvent({ issueKey: 'ACME-2', type: 'issue_updated', message: 'Muted event', notify: false }),
      ],
      '2026-12-09T09:00:00.000Z',
    )
    assert.equal(first.length, 1)
    assert.equal(first[0]!.issueKey, 'ACME-1')
    assert.equal(first[0]!.read, false)

    await appendJiraNotifications(
      [sampleEvent({ issueKey: 'ACME-3', type: 'assigned_to_me', message: 'Vừa được giao cho bạn' })],
      '2026-12-09T09:05:00.000Z',
    )

    const listed = await listJiraNotifications()
    assert.equal(listed.unreadCount, 2)
    assert.deepEqual(
      listed.items.map((item) => item.issueKey),
      ['ACME-3', 'ACME-1'],
    )

    const raw = JSON.parse(await fs.readFile(path.join(tmpHome, 'data', JIRA_NOTIFICATIONS_FILE), 'utf8')) as {
      schemaVersion: number
      items: unknown[]
    }
    assert.equal(raw.schemaVersion, 1)
    assert.equal(raw.items.length, 2)
  })

  it('marks single notification read, marks all read, and clears all', async () => {
    const added = await appendJiraNotifications(
      [
        sampleEvent({ issueKey: 'ACME-10' }),
        sampleEvent({ issueKey: 'ACME-11', type: 'status_changed', message: 'Chờ kiểm → Re-open' }),
      ],
      '2026-12-09T10:00:00.000Z',
    )
    const afterOne = await markJiraNotificationRead(added[0]!.id)
    assert.equal(afterOne.unreadCount, 1)
    assert.equal(afterOne.items[0]!.read, true)
    assert.equal(afterOne.items[1]!.read, false)

    const afterAll = await markAllJiraNotificationsRead()
    assert.equal(afterAll.unreadCount, 0)
    assert.ok(afterAll.items.every((item) => item.read))

    const cleared = await clearJiraNotifications()
    assert.deepEqual(cleared, { items: [], unreadCount: 0 })
  })

  it('caps stored notifications at MAX_STORED_NOTIFICATIONS', async () => {
    const batch = Array.from({ length: MAX_STORED_NOTIFICATIONS + 15 }, (_, idx) =>
      sampleEvent({ issueKey: `ACME-${idx + 1}`, message: `Event ${idx + 1}` }),
    )
    await appendJiraNotifications(batch, '2026-12-09T10:30:00.000Z')
    const listed = await listJiraNotifications()
    assert.equal(listed.items.length, MAX_STORED_NOTIFICATIONS)
    assert.equal(listed.items[0]!.issueKey, 'ACME-1')
  })

  it('recovers cleanly from corrupt JSON but refuses to overwrite newer schemaVersion', async () => {
    const filePath = path.join(tmpHome, 'data', JIRA_NOTIFICATIONS_FILE)
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, '{ broken json', 'utf8')
    assert.deepEqual(await listJiraNotifications(), { items: [], unreadCount: 0 })

    await fs.writeFile(filePath, JSON.stringify({ schemaVersion: 99, items: [] }), 'utf8')
    await assert.rejects(() => listJiraNotifications(), SchemaVersionTooNewError)
    await assert.rejects(() => appendJiraNotifications([sampleEvent()], '2026-12-09T11:00:00.000Z'), SchemaVersionTooNewError)
  })
})
