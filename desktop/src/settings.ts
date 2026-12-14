import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DESKTOP_SETTINGS_SCHEMA_VERSION = 2
export const DEFAULT_QUICK_CAPTURE_HOTKEY = 'CommandOrControl+Alt+N'
export const ALLOWED_QUICK_CAPTURE_HOTKEYS = [
  'CommandOrControl+Alt+N',
  'Alt+Shift+N',
  'CommandOrControl+Shift+J',
  'CommandOrControl+Alt+Space',
] as const

export type UpdateChannel = 'stable' | 'beta'

export type DesktopSettings = {
  schemaVersion: number
  autoLaunch: boolean
  startHidden: boolean
  updateChannel: UpdateChannel
  lastBootedVersion: string
  justUpdatedFromVersion: string | null
  quickCaptureEnabled: boolean
  quickCaptureHotkey: string
}

export class DesktopSchemaTooNewError extends Error {
  readonly code = 'SCHEMA_VERSION_TOO_NEW'
  readonly fileName = 'desktop-settings.json'
  readonly foundVersion: number
  readonly supportedVersion: number

  constructor(foundVersion: number, supportedVersion = DESKTOP_SETTINGS_SCHEMA_VERSION) {
    super(
      `File "desktop-settings.json" sử dụng schemaVersion=${foundVersion} mới hơn bản hỗ trợ (v${supportedVersion}).`,
    )
    this.name = 'DesktopSchemaTooNewError'
    this.foundVersion = foundVersion
    this.supportedVersion = supportedVersion
  }
}

export function resolveDesktopHomeDir(override?: string): string {
  const direct = override?.trim()
  if (direct) return path.resolve(direct)
  const fromEnv = process.env.DEV_ORCHESTRATOR_HOME?.trim()
  if (fromEnv) return path.resolve(fromEnv)
  return path.join(os.homedir(), '.dev-orchestrator')
}

export function getDesktopSettingsPath(homeDir?: string): string {
  return path.join(resolveDesktopHomeDir(homeDir), 'data', 'desktop-settings.json')
}

const ACCELERATOR_RE = /^(?:(?:CommandOrControl|CmdOrCtrl|Ctrl|Alt|Option|Shift|Super)\+){1,3}[A-Za-z0-9]$|^(?:(?:CommandOrControl|CmdOrCtrl|Ctrl|Alt|Option|Shift|Super)\+){1,3}(?:Space|Enter|Tab|Up|Down|Left|Right|F[1-9]|F1[0-2])$/i

export function normalizeQuickCaptureHotkey(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_QUICK_CAPTURE_HOTKEY
  const trimmed = raw.trim()
  if (!trimmed) return DEFAULT_QUICK_CAPTURE_HOTKEY
  if (!ACCELERATOR_RE.test(trimmed)) return DEFAULT_QUICK_CAPTURE_HOTKEY
  return trimmed
}

export function defaultDesktopSettings(): DesktopSettings {
  return {
    schemaVersion: DESKTOP_SETTINGS_SCHEMA_VERSION,
    autoLaunch: false,
    startHidden: false,
    updateChannel: 'stable',
    lastBootedVersion: '',
    justUpdatedFromVersion: null,
    quickCaptureEnabled: true,
    quickCaptureHotkey: DEFAULT_QUICK_CAPTURE_HOTKEY,
  }
}

export function readDesktopSettings(homeDir?: string): DesktopSettings {
  const filePath = getDesktopSettingsPath(homeDir)
  if (!fs.existsSync(filePath)) {
    return defaultDesktopSettings()
  }

  let parsed: unknown
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
    parsed = JSON.parse(raw)
  } catch {
    return defaultDesktopSettings()
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return defaultDesktopSettings()
  }

  const record = parsed as Record<string, unknown>
  if (typeof record.schemaVersion === 'number' && record.schemaVersion > DESKTOP_SETTINGS_SCHEMA_VERSION) {
    throw new DesktopSchemaTooNewError(record.schemaVersion)
  }

  return {
    schemaVersion: DESKTOP_SETTINGS_SCHEMA_VERSION,
    autoLaunch: Boolean(record.autoLaunch),
    startHidden: Boolean(record.startHidden),
    updateChannel: record.updateChannel === 'beta' ? 'beta' : 'stable',
    lastBootedVersion: typeof record.lastBootedVersion === 'string' ? record.lastBootedVersion.trim() : '',
    justUpdatedFromVersion:
      typeof record.justUpdatedFromVersion === 'string' && record.justUpdatedFromVersion.trim()
        ? record.justUpdatedFromVersion.trim()
        : null,
    quickCaptureEnabled: typeof record.quickCaptureEnabled === 'boolean' ? record.quickCaptureEnabled : true,
    quickCaptureHotkey: normalizeQuickCaptureHotkey(record.quickCaptureHotkey),
  }
}

export function writeDesktopSettings(
  patch: Partial<Omit<DesktopSettings, 'schemaVersion'>>,
  homeDir?: string,
): DesktopSettings {
  const current = readDesktopSettings(homeDir)
  const next: DesktopSettings = {
    schemaVersion: DESKTOP_SETTINGS_SCHEMA_VERSION,
    autoLaunch: patch.autoLaunch ?? current.autoLaunch,
    startHidden: patch.startHidden ?? current.startHidden,
    updateChannel:
      patch.updateChannel === 'beta' || patch.updateChannel === 'stable'
        ? patch.updateChannel
        : current.updateChannel,
    lastBootedVersion:
      typeof patch.lastBootedVersion === 'string' ? patch.lastBootedVersion.trim() : current.lastBootedVersion,
    justUpdatedFromVersion:
      patch.justUpdatedFromVersion === undefined
        ? current.justUpdatedFromVersion
        : typeof patch.justUpdatedFromVersion === 'string' && patch.justUpdatedFromVersion.trim()
          ? patch.justUpdatedFromVersion.trim()
          : null,
    quickCaptureEnabled:
      typeof patch.quickCaptureEnabled === 'boolean' ? patch.quickCaptureEnabled : current.quickCaptureEnabled,
    quickCaptureHotkey:
      patch.quickCaptureHotkey !== undefined
        ? normalizeQuickCaptureHotkey(patch.quickCaptureHotkey)
        : current.quickCaptureHotkey,
  }

  const filePath = getDesktopSettingsPath(homeDir)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  try {
    fs.renameSync(tmpPath, filePath)
  } catch {
    fs.copyFileSync(tmpPath, filePath)
    fs.rmSync(tmpPath, { force: true })
  }
  return next
}
