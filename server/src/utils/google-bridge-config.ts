import { z } from 'zod'
import type { WorkspaceProviderBinding } from '../providers/workspace-provider'
import { SUPPORTED_SCHEMA_VERSION } from './storage-guard'

export const GOOGLE_BRIDGE_SCHEMA_VERSION = SUPPORTED_SCHEMA_VERSION
export const WORKSPACE_PROVIDERS_SCHEMA_VERSION = SUPPORTED_SCHEMA_VERSION

const COLUMN_LETTER_RE = /^[A-Za-z]{1,2}$/
const OPTIONAL_COLUMN_LETTER_RE = /^(?:[A-Za-z]{1,2})?$/
const SAFE_RESOURCE_ID_RE = /^[A-Za-z0-9_-]{0,160}$/

function colSchema(defaultCol: string) {
  return z
    .string()
    .trim()
    .transform((val) => val.toUpperCase())
    .refine((val) => COLUMN_LETTER_RE.test(val), {
      message: 'Cột Sheets phải là chữ cái từ A đến ZZ',
    })
    .default(defaultCol)
}

function optionalColSchema(defaultCol = '') {
  return z
    .string()
    .trim()
    .transform((val) => val.toUpperCase())
    .refine((val) => OPTIONAL_COLUMN_LETTER_RE.test(val), {
      message: 'Cột DoR tùy chọn phải để trống hoặc là chữ cái từ A đến ZZ',
    })
    .default(defaultCol)
}

export const googleSheetsMappingSchema = z.object({
  spreadsheetId: z
    .string()
    .trim()
    .max(160)
    .refine((val) => SAFE_RESOURCE_ID_RE.test(val), {
      message: 'Spreadsheet ID chỉ gồm chữ, số, dấu gạch ngang và gạch dưới',
    })
    .default(''),
  sheetTabName: z.string().trim().min(1, 'Tên tab trang tính không được để trống').max(100).default('Backlog'),
  headerRow: z.number().int().min(1).max(20).default(1),
  columns: z
    .object({
      taskId: colSchema('A'),
      title: colSchema('B'),
      status: colSchema('C'),
      priorityScore: colSchema('D'),
      branchPrTag: colSchema('E'),
      acNotes: colSchema('F'),
      docSectionRef: optionalColSchema('G'),
    })
    .default({}),
  dorColumns: z
    .object({
      objectiveAndNonScope: optionalColSchema(''),
      targetFilesOrModules: optionalColSchema(''),
      acceptanceCriteriaAndEdgeCases: optionalColSchema(''),
      agentMode: optionalColSchema('H'),
    })
    .default({}),
})

export const googleDocsConfigSchema = z.object({
  specDocId: z
    .string()
    .trim()
    .max(160)
    .refine((val) => SAFE_RESOURCE_ID_RE.test(val), {
      message: 'Google Doc ID chỉ gồm chữ, số, dấu gạch ngang và gạch dưới',
    })
    .default(''),
  appendProgressLog: z.boolean().default(true),
})

export const googleSanitizerConfigSchema = z.object({
  strictBlockOnResidualSecret: z.boolean().default(true),
  blockedPatterns: z
    .array(z.string().trim().min(1).max(120))
    .max(50)
    .default([]),
})

export const googleAuthMetaSchema = z.object({
  email: z.string().trim().max(200).nullable().default(null),
  scopes: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  connectedAt: z.string().trim().max(64).nullable().default(null),
  expiresAt: z.string().trim().max(64).nullable().default(null),
  needsReconnect: z.boolean().default(false),
})

export const googleBridgeConfigSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  enabled: z.boolean().default(false),
  oauthClientId: z.string().trim().max(240).default(''),
  appModeHint: z.enum(['testing', 'production']).default('testing'),
  sheets: googleSheetsMappingSchema.default({}),
  docs: googleDocsConfigSchema.default({}),
  sanitizer: googleSanitizerConfigSchema.default({}),
  authMeta: googleAuthMetaSchema.default({}),
  updatedAt: z.string().trim().max(64).optional(),
})

export type GoogleBridgeConfig = z.infer<typeof googleBridgeConfigSchema>

export type GoogleBridgeConfigPatch = {
  enabled?: boolean
  oauthClientId?: string
  oauthClientSecret?: string
  clearOauthClientSecret?: boolean
  appModeHint?: 'testing' | 'production'
  sheets?: Partial<Omit<GoogleBridgeConfig['sheets'], 'columns' | 'dorColumns'>> & {
    columns?: Partial<GoogleBridgeConfig['sheets']['columns']>
    dorColumns?: Partial<GoogleBridgeConfig['sheets']['dorColumns']>
  }
  docs?: Partial<GoogleBridgeConfig['docs']>
  sanitizer?: Partial<GoogleBridgeConfig['sanitizer']>
}

export const workspaceProviderBindingSchema = z.object({
  workspaceRootHash: z.string().trim().min(1).max(80),
  provider: z.enum(['atlassian', 'google_workspace']).default('atlassian'),
  updatedAt: z.string().trim().min(1).max(64),
})

export const workspaceProvidersFileSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  bindings: z.record(z.string(), workspaceProviderBindingSchema).default({}),
})

export type WorkspaceProvidersFile = z.infer<typeof workspaceProvidersFileSchema>

export function createDefaultGoogleBridgeConfig(): GoogleBridgeConfig {
  return googleBridgeConfigSchema.parse({})
}

export function createDefaultWorkspaceProviderBinding(workspaceRootHash: string): WorkspaceProviderBinding {
  return {
    workspaceRootHash,
    provider: 'atlassian',
    updatedAt: new Date().toISOString(),
  }
}

export function mergeGoogleBridgeConfig(
  base: GoogleBridgeConfig,
  patch: GoogleBridgeConfigPatch,
): GoogleBridgeConfig {
  const merged = {
    schemaVersion: 1 as const,
    enabled: patch.enabled ?? base.enabled,
    oauthClientId: patch.oauthClientId !== undefined ? patch.oauthClientId.trim() : base.oauthClientId,
    appModeHint: patch.appModeHint ?? base.appModeHint,
    sheets: {
      ...base.sheets,
      ...(patch.sheets ?? {}),
      columns: {
        ...base.sheets.columns,
        ...(patch.sheets?.columns ?? {}),
      },
      dorColumns: {
        ...base.sheets.dorColumns,
        ...(patch.sheets?.dorColumns ?? {}),
      },
    },
    docs: {
      ...base.docs,
      ...(patch.docs ?? {}),
    },
    sanitizer: {
      ...base.sanitizer,
      ...(patch.sanitizer ?? {}),
    },
    authMeta: base.authMeta,
    updatedAt: new Date().toISOString(),
  }
  return googleBridgeConfigSchema.parse(merged)
}
