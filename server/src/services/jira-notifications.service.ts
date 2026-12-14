import crypto from 'node:crypto'
import path from 'node:path'
import { z } from 'zod'
import { CURRENT_SCHEMA_VERSION, getConfig } from '../config'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'
import { SchemaVersionTooNewError } from '../utils/storage-guard'
import { JIRA_SYNC_EVENT_TYPES, type JiraSyncEventType } from './jira-sync-config.service'

export const JIRA_NOTIFICATIONS_FILE = 'jira-notifications.json'
export const MAX_STORED_NOTIFICATIONS = 100
export const MAX_SEEN_DEDUPE_KEYS = 500

const notificationItemSchema = z.object({
  id: z.string().min(1).max(160),
  dedupeKey: z.string().min(1).max(180).optional(),
  type: z.enum(JIRA_SYNC_EVENT_TYPES),
  issueKey: z.string().min(1).max(64),
  issueSummary: z.string().max(300),
  message: z.string().min(1).max(300),
  fromStatus: z.string().max(120).optional(),
  toStatus: z.string().max(120).optional(),
  commentCount: z.number().int().nonnegative().optional(),
  createdAt: z.string().min(1).max(64),
  read: z.boolean(),
})

const notificationsStoreSchema = z.object({
  schemaVersion: z.number().int().positive().optional().default(CURRENT_SCHEMA_VERSION),
  items: z.array(notificationItemSchema).default([]),
  seenDedupeKeys: z.array(z.string().min(1).max(180)).default([]),
})

export type JiraNotificationItem = z.infer<typeof notificationItemSchema>

export type JiraNotificationsListResponse = {
  items: JiraNotificationItem[]
  unreadCount: number
}

export type JiraNotificationInput = {
  type: JiraSyncEventType
  issueKey: string
  issueSummary: string
  message: string
  dedupeKey?: string
  fromStatus?: string
  toStatus?: string
  commentCount?: number
  notify: boolean
}

type NotificationsStore = z.infer<typeof notificationsStoreSchema>

function storePath(): string {
  return path.join(getConfig().dataDir, JIRA_NOTIFICATIONS_FILE)
}

function toResponse(items: JiraNotificationItem[]): JiraNotificationsListResponse {
  let unreadCount = 0
  for (const item of items) {
    if (!item.read) unreadCount += 1
  }
  return { items, unreadCount }
}

function emptyStore(): NotificationsStore {
  return { schemaVersion: CURRENT_SCHEMA_VERSION, items: [], seenDedupeKeys: [] }
}

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

async function readStoreInternal(): Promise<NotificationsStore> {
  let raw: unknown
  try {
    raw = await readJsonFile(storePath())
  } catch (error) {
    if (error instanceof SchemaVersionTooNewError) throw error
    // File bị hỏng JSON: khôi phục rỗng để không chặn Live Sync hay Chuông thông báo.
    return emptyStore()
  }
  if (raw == null) return emptyStore()
  const parsed = notificationsStoreSchema.safeParse(raw)
  if (!parsed.success) return emptyStore()
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    items: parsed.data.items.slice(0, MAX_STORED_NOTIFICATIONS),
    seenDedupeKeys: parsed.data.seenDedupeKeys.slice(-MAX_SEEN_DEDUPE_KEYS),
  }
}

async function writeStoreInternal(
  items: JiraNotificationItem[],
  seenDedupeKeys: string[] = [],
): Promise<JiraNotificationItem[]> {
  const trimmed = items.slice(0, MAX_STORED_NOTIFICATIONS)
  const payload: NotificationsStore = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    items: trimmed,
    seenDedupeKeys: seenDedupeKeys.slice(-MAX_SEEN_DEDUPE_KEYS),
  }
  await writeJsonAtomic(storePath(), payload)
  return trimmed
}

/** Đọc danh sách thông báo Jira đã lưu cục bộ (mới nhất trước). */
export async function listJiraNotifications(): Promise<JiraNotificationsListResponse> {
  const store = await readStoreInternal()
  return toResponse(store.items)
}

/**
 * Ghi các sự kiện thay đổi từ Jira vào hộp thư Chuông trong app.
 * Luôn lưu khi `event.notify === true` — hoàn toàn độc lập với công tắc Thông báo Windows hay Im lặng (DND).
 * Hỗ trợ `dedupeKey` (vd. `leader:triage:<issueKey>:<created>`) để chống tạo thông báo trùng lặp.
 */
export async function appendJiraNotifications(
  events: JiraNotificationInput[],
  atIso: string,
): Promise<JiraNotificationItem[]> {
  const eligible = events.filter((event) => event.notify && event.issueKey.trim() && event.message.trim())
  if (eligible.length === 0) return []
  const createdAt = clip(atIso, 64) || new Date().toISOString()

  return withFileLock('jira-notifications', async () => {
    const store = await readStoreInternal()
    const seen = new Set<string>(store.seenDedupeKeys)
    for (const existing of store.items) {
      if (existing.dedupeKey) seen.add(existing.dedupeKey)
    }

    const created: JiraNotificationItem[] = []
    const nextSeen = [...store.seenDedupeKeys]
    for (const event of eligible) {
      const dedupeKey = event.dedupeKey ? clip(event.dedupeKey, 180) : undefined
      if (dedupeKey && seen.has(dedupeKey)) continue
      if (dedupeKey) {
        seen.add(dedupeKey)
        nextSeen.push(dedupeKey)
      }
      const item: JiraNotificationItem = {
        id: crypto.randomUUID(),
        ...(dedupeKey ? { dedupeKey } : {}),
        type: event.type,
        issueKey: clip(event.issueKey.toUpperCase(), 64),
        issueSummary: clip(event.issueSummary, 300),
        message: clip(event.message, 300),
        createdAt,
        read: false,
      }
      if (event.fromStatus) item.fromStatus = clip(event.fromStatus, 120)
      if (event.toStatus) item.toStatus = clip(event.toStatus, 120)
      if (typeof event.commentCount === 'number' && Number.isInteger(event.commentCount) && event.commentCount >= 0) {
        item.commentCount = event.commentCount
      }
      created.push(item)
    }

    if (created.length === 0) return []
    // Sự kiện mới nằm trên cùng; giữ đúng thứ tự phát hiện trong cùng chu kỳ.
    await writeStoreInternal([...created, ...store.items], nextSeen)
    return created
  })
}

export async function markJiraNotificationRead(id: string): Promise<JiraNotificationsListResponse> {
  const targetId = id.trim()
  if (!targetId) return listJiraNotifications()
  return withFileLock('jira-notifications', async () => {
    const store = await readStoreInternal()
    let changed = false
    const next = store.items.map((item) => {
      if (item.id === targetId && !item.read) {
        changed = true
        return { ...item, read: true }
      }
      return item
    })
    if (changed) await writeStoreInternal(next, store.seenDedupeKeys)
    return toResponse(next)
  })
}

export async function markAllJiraNotificationsRead(): Promise<JiraNotificationsListResponse> {
  return withFileLock('jira-notifications', async () => {
    const store = await readStoreInternal()
    const hasUnread = store.items.some((item) => !item.read)
    if (!hasUnread) return toResponse(store.items)
    const next = store.items.map((item) => (item.read ? item : { ...item, read: true }))
    await writeStoreInternal(next, store.seenDedupeKeys)
    return toResponse(next)
  })
}

export async function clearJiraNotifications(): Promise<JiraNotificationsListResponse> {
  return withFileLock('jira-notifications', async () => {
    const store = await readStoreInternal()
    await writeStoreInternal([], store.seenDedupeKeys)
    return toResponse([])
  })
}

/** Xóa các thông báo `leader:triage:<issueKey>:*` khỏi danh sách chờ khi task đã được điều phối. */
export async function dismissTriageNotificationsForIssue(issueKey: string): Promise<JiraNotificationsListResponse> {
  const cleanKey = issueKey.trim().toUpperCase()
  if (!cleanKey) return listJiraNotifications()
  const prefix = `leader:triage:${cleanKey}:`
  return withFileLock('jira-notifications', async () => {
    const store = await readStoreInternal()
    const next = store.items.filter((item) => !(item.dedupeKey && item.dedupeKey.startsWith(prefix)))
    if (next.length !== store.items.length) {
      await writeStoreInternal(next, store.seenDedupeKeys)
    }
    return toResponse(next)
  })
}
