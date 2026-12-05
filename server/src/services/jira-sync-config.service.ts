import path from 'node:path'
import { z } from 'zod'
import { CURRENT_SCHEMA_VERSION, getConfig } from '../config'
import { ApiError } from '../utils/http'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'

export const JIRA_SYNC_CONFIG_FILE = 'jira-sync.config.json'

export const JIRA_SYNC_EVENT_TYPES = ['status_changed', 'assigned_to_me', 'comment_added', 'issue_updated'] as const
export type JiraSyncEventType = (typeof JIRA_SYNC_EVENT_TYPES)[number]

const intervalSchema = z.union([z.literal(60), z.literal(180), z.literal(300)], {
  errorMap: () => ({ message: 'intervalSec chỉ nhận 60, 180 hoặc 300' }),
})

const eventTypesSchema = z
  .array(z.enum(JIRA_SYNC_EVENT_TYPES))
  .max(JIRA_SYNC_EVENT_TYPES.length * 2)
  .transform((list) => JIRA_SYNC_EVENT_TYPES.filter((type) => list.includes(type)))

export const jiraSyncConfigSchema = z.object({
  schemaVersion: z.number().int().positive().optional().default(CURRENT_SCHEMA_VERSION),
  enabled: z.boolean().default(true),
  intervalSec: intervalSchema.default(60),
  desktopNotifications: z.boolean().default(true),
  dnd: z.boolean().default(false),
  notifyEventTypes: eventTypesSchema.default([...JIRA_SYNC_EVENT_TYPES]),
})

export type JiraSyncConfig = z.infer<typeof jiraSyncConfigSchema>

/** PUT chỉ cần gửi các trường muốn đổi; trường vắng mặt giữ nguyên giá trị đang lưu. */
const jiraSyncConfigPatchSchema = z.object({
  enabled: z.boolean().optional(),
  intervalSec: intervalSchema.optional(),
  desktopNotifications: z.boolean().optional(),
  dnd: z.boolean().optional(),
  notifyEventTypes: eventTypesSchema.optional(),
})

export function defaultJiraSyncConfig(): JiraSyncConfig {
  return jiraSyncConfigSchema.parse({})
}

function configPath(): string {
  return path.join(getConfig().dataDir, JIRA_SYNC_CONFIG_FILE)
}

/** Đọc cấu hình Live Sync; file chưa tồn tại (cài đặt cũ) trả về giá trị mặc định an toàn. */
export async function readJiraSyncConfig(): Promise<JiraSyncConfig> {
  const raw = await readJsonFile(configPath())
  if (raw == null) return defaultJiraSyncConfig()
  const parsed = jiraSyncConfigSchema.safeParse(raw)
  if (!parsed.success) {
    throw new ApiError(400, `${JIRA_SYNC_CONFIG_FILE} không hợp lệ`, parsed.error.flatten())
  }
  return parsed.data
}

/**
 * Validate patch của PUT rồi gộp vào cấu hình hiện tại, không ghi file.
 * Dùng chung cho route thật và Demo Mode để hai bên validate giống hệt nhau. Body sai kiểu ném ApiError 400.
 */
export function applyJiraSyncConfigPatch(current: JiraSyncConfig, input: unknown): JiraSyncConfig {
  return jiraSyncConfigSchema.parse({ ...current, ...parseJiraSyncConfigPatch(input), schemaVersion: CURRENT_SCHEMA_VERSION })
}

function parseJiraSyncConfigPatch(input: unknown): Partial<JiraSyncConfig> {
  const patch = jiraSyncConfigPatchSchema.safeParse(input ?? {})
  if (!patch.success) {
    throw new ApiError(400, 'Cấu hình đồng bộ Jira không hợp lệ', patch.error.flatten())
  }
  return Object.fromEntries(Object.entries(patch.data).filter(([, value]) => value !== undefined))
}

export async function updateJiraSyncConfig(input: unknown): Promise<JiraSyncConfig> {
  // Validate trước khi lấy lock để body sai không phải chờ hay chạm vào file.
  parseJiraSyncConfigPatch(input)
  return withFileLock('jira-sync-config', async () => {
    let current: JiraSyncConfig
    try {
      current = await readJiraSyncConfig()
    } catch (error) {
      // File hỏng thì ghi đè bằng mặc định + thay đổi mới; schemaVersion quá mới vẫn phải ném lỗi để không ghi đè.
      if (!(error instanceof ApiError)) throw error
      current = defaultJiraSyncConfig()
    }
    const next = applyJiraSyncConfigPatch(current, input)
    await writeJsonAtomic(configPath(), next)
    return next
  })
}
