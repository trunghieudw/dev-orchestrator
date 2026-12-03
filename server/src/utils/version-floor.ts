import fs from 'node:fs'
import path from 'node:path'

export type VersionFloorStatus = 'ok' | 'manual_upgrade_required' | 'unsupported'

export type VersionFloorContract = {
  schemaVersion: number
  minSupportedVersion: string
  minAutoUpdateVersion: string
  enforcedAt: string
  reason: string
  downloadUrl: string
}

export type VersionFloorEvaluation = {
  status: VersionFloorStatus
  currentVersion: string
  minSupportedVersion: string
  minAutoUpdateVersion: string
  enforcedAt: string
  reason: string
  downloadUrl: string
}

type ParsedSemver = {
  major: number
  minor: number
  patch: number
  prerelease: Array<number | string>
}

const DEFAULT_VERSION_FLOOR: VersionFloorContract = {
  schemaVersion: 1,
  minSupportedVersion: '1.0.0',
  minAutoUpdateVersion: '1.0.0',
  enforcedAt: '2026-12-03',
  reason: 'Chuẩn dữ liệu v1.0.0.',
  downloadUrl: 'https://github.com/trunghieudw/dev-orchestrator/releases/latest',
}

function parseSemver(raw: string): ParsedSemver {
  const cleaned = raw.trim().replace(/^v/i, '').split('+')[0] ?? ''
  const dashIndex = cleaned.indexOf('-')
  const corePart = dashIndex >= 0 ? cleaned.slice(0, dashIndex) : cleaned
  const prePart = dashIndex >= 0 ? cleaned.slice(dashIndex + 1) : ''

  const [majRaw = '0', minRaw = '0', patRaw = '0'] = corePart.split('.')
  const major = Number.parseInt(majRaw, 10)
  const minor = Number.parseInt(minRaw, 10)
  const patch = Number.parseInt(patRaw, 10)

  const prerelease: Array<number | string> = prePart
    ? prePart
        .split('.')
        .filter((part) => part.length > 0)
        .map((part) => (/^\d+$/.test(part) ? Number.parseInt(part, 10) : part))
    : []

  return {
    major: Number.isFinite(major) ? major : 0,
    minor: Number.isFinite(minor) ? minor : 0,
    patch: Number.isFinite(patch) ? patch : 0,
    prerelease,
  }
}

/**
 * Compares two SemVer 2.0.0 version strings.
 * Returns -1 when a < b, 0 when equal, and 1 when a > b.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a)
  const pb = parseSemver(b)

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1

  const aPre = pa.prerelease
  const bPre = pb.prerelease
  if (aPre.length === 0 && bPre.length === 0) return 0
  if (aPre.length === 0) return 1
  if (bPre.length === 0) return -1

  const maxLen = Math.max(aPre.length, bPre.length)
  for (let i = 0; i < maxLen; i += 1) {
    const left = aPre[i]
    const right = bPre[i]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left === right) continue

    const leftIsNum = typeof left === 'number'
    const rightIsNum = typeof right === 'number'
    if (leftIsNum && rightIsNum) return left < right ? -1 : 1
    if (leftIsNum && !rightIsNum) return -1
    if (!leftIsNum && rightIsNum) return 1
    return String(left).localeCompare(String(right)) < 0 ? -1 : 1
  }

  return 0
}

function resolveContractCandidates(explicitPath?: string): string[] {
  if (explicitPath) return [explicitPath]
  const envPath = process.env.DEV_ORCHESTRATOR_VERSION_FLOOR_FILE?.trim()
  const candidates = [
    envPath || '',
    path.resolve(__dirname, 'desktop-version-floor.json'),
    path.resolve(__dirname, '..', 'desktop-version-floor.json'),
    path.resolve(__dirname, '..', '..', 'desktop-version-floor.json'),
    path.resolve(__dirname, '..', '..', '..', 'desktop-version-floor.json'),
    path.resolve(process.cwd(), 'desktop-version-floor.json'),
  ].filter(Boolean)
  return Array.from(new Set(candidates))
}

export function loadVersionFloor(options?: { filePath?: string }): VersionFloorContract {
  const candidates = resolveContractCandidates(options?.filePath)
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    try {
      const raw = fs.readFileSync(candidate, 'utf8').replace(/^\uFEFF/, '')
      const parsed = JSON.parse(raw) as Partial<VersionFloorContract>
      if (!parsed || typeof parsed !== 'object') continue
      return {
        schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : DEFAULT_VERSION_FLOOR.schemaVersion,
        minSupportedVersion:
          typeof parsed.minSupportedVersion === 'string' && parsed.minSupportedVersion.trim()
            ? parsed.minSupportedVersion.trim()
            : DEFAULT_VERSION_FLOOR.minSupportedVersion,
        minAutoUpdateVersion:
          typeof parsed.minAutoUpdateVersion === 'string' && parsed.minAutoUpdateVersion.trim()
            ? parsed.minAutoUpdateVersion.trim()
            : DEFAULT_VERSION_FLOOR.minAutoUpdateVersion,
        enforcedAt:
          typeof parsed.enforcedAt === 'string' && parsed.enforcedAt.trim()
            ? parsed.enforcedAt.trim()
            : DEFAULT_VERSION_FLOOR.enforcedAt,
        reason: typeof parsed.reason === 'string' ? parsed.reason : DEFAULT_VERSION_FLOOR.reason,
        downloadUrl:
          typeof parsed.downloadUrl === 'string' && parsed.downloadUrl.trim()
            ? parsed.downloadUrl.trim()
            : DEFAULT_VERSION_FLOOR.downloadUrl,
      }
    } catch {
      // Fall through to next candidate or default contract.
    }
  }
  return { ...DEFAULT_VERSION_FLOOR }
}

export function evaluateVersionFloor(
  currentVersion: string,
  floor: VersionFloorContract = loadVersionFloor(),
): VersionFloorEvaluation {
  const normalizedCurrent = currentVersion.trim() || '0.0.0'
  let status: VersionFloorStatus = 'ok'

  if (compareSemver(normalizedCurrent, floor.minSupportedVersion) < 0) {
    status = 'unsupported'
  } else if (compareSemver(normalizedCurrent, floor.minAutoUpdateVersion) < 0) {
    status = 'manual_upgrade_required'
  }

  return {
    status,
    currentVersion: normalizedCurrent,
    minSupportedVersion: floor.minSupportedVersion,
    minAutoUpdateVersion: floor.minAutoUpdateVersion,
    enforcedAt: floor.enforcedAt,
    reason: floor.reason,
    downloadUrl: floor.downloadUrl,
  }
}
