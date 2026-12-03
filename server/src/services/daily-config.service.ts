import path from 'node:path'
import { z } from 'zod'
import { CURRENT_SCHEMA_VERSION, getConfig, ISSUE_KEY_RE } from '../config'
import { ApiError } from '../utils/http'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'

const timeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/, 'Giờ phải là HH:mm')
  .transform((value) => value.slice(0, 5))

const workBlockSchema = z.object({
  start: timeSchema,
  end: timeSchema,
})

const fixedTaskSchema = z.object({
  issueKey: z.string().trim().regex(ISSUE_KEY_RE, 'Mã issue không hợp lệ'),
  minutes: z.number().positive().max(24 * 60),
  comment: z.string().max(2000).default(''),
})

export const dailyConfigSchema = z
  .object({
    schemaVersion: z.number().int().positive().optional().default(CURRENT_SCHEMA_VERSION),
    dailyTargetHours: z.number().positive().max(24).default(9),
    workBlocks: z.array(workBlockSchema).min(1).max(8).default([
      { start: '08:00', end: '12:00' },
      { start: '13:00', end: '18:00' },
    ]),
    autoEnabled: z.boolean().default(false),
    autoMode: z.enum(['remind_only', 'auto_submit']).default('remind_only'),
    triggerTime: timeSchema.default('17:45'),
    workDays: z.array(z.number().int().min(0).max(6)).max(7).default([1, 2, 3, 4, 5]),
    requireActivityForAutoSubmit: z.boolean().default(true),
    respectRemainingEstimate: z.boolean().default(true),
    defaultAdjustEstimate: z.enum(['auto', 'leave', 'new']).default('auto'),
    fixedTasks: z.array(fixedTaskSchema).max(20).default([]),
    fallbackTaskKey: z.string().trim().default(''),
    skipDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(366).default([]),
    gitAuthor: z.string().trim().max(200).default(''),
  })
  .superRefine((value, ctx) => {
    value.workBlocks.forEach((block, index) => {
      if (block.end <= block.start) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Khung giờ kết thúc phải sau giờ bắt đầu',
          path: ['workBlocks', index, 'end'],
        })
      }
    })
    if (value.fallbackTaskKey && !ISSUE_KEY_RE.test(value.fallbackTaskKey)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'fallbackTaskKey không hợp lệ', path: ['fallbackTaskKey'] })
    }
    if (/[\r\n]/.test(value.gitAuthor)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'gitAuthor không hợp lệ', path: ['gitAuthor'] })
    }
    const days = new Set(value.workDays)
    if (days.size !== value.workDays.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'workDays bị trùng', path: ['workDays'] })
    }
  })

export type DailyConfig = z.infer<typeof dailyConfigSchema>

export function defaultDailyConfig(): DailyConfig {
  return dailyConfigSchema.parse({})
}

function configPath(): string {
  return path.join(getConfig().dataDir, 'daily-logwork.config.json')
}

export async function readDailyConfig(): Promise<DailyConfig> {
  const raw = await readJsonFile(configPath())
  if (raw == null) return defaultDailyConfig()
  const parsed = dailyConfigSchema.safeParse(raw)
  if (!parsed.success) {
    throw new ApiError(400, 'daily-logwork.config.json không hợp lệ', parsed.error.flatten())
  }
  return parsed.data
}

export async function writeDailyConfig(input: unknown): Promise<DailyConfig> {
  const parsed = dailyConfigSchema.safeParse(input)
  if (!parsed.success) {
    throw new ApiError(400, 'Cấu hình daily logwork không hợp lệ', parsed.error.flatten())
  }
  const config = parsed.data
  await withFileLock('daily-config', async () => {
    await writeJsonAtomic(configPath(), config)
  })
  return config
}
