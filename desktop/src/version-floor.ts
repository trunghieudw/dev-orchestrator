export type DesktopVersionFloorStatus = 'ok' | 'manual_upgrade_required' | 'unsupported'

export type DesktopVersionFloorContract = {
  schemaVersion: number
  minSupportedVersion: string
  minAutoUpdateVersion: string
  enforcedAt: string
  reason: string
  downloadUrl: string
}

export type EffectiveVersionFloorResult = {
  source: 'remote' | 'local'
  status: DesktopVersionFloorStatus
  currentVersion: string
  minSupportedVersion: string
  minAutoUpdateVersion: string
  reason: string
  downloadUrl: string
}

export const DEFAULT_REMOTE_VERSION_FLOOR_URL =
  'https://raw.githubusercontent.com/trunghieudw/dev-orchestrator/main/desktop-version-floor.json'

const SEMVER_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

type ParsedSemver = {
  major: number
  minor: number
  patch: number
  prerelease: Array<number | string>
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
    const leftStr = String(left)
    const rightStr = String(right)
    return leftStr < rightStr ? -1 : 1
  }

  return 0
}

function isValidHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function parseRemoteVersionFloor(raw: unknown): DesktopVersionFloorContract | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>

  const minSupportedVersion =
    typeof record.minSupportedVersion === 'string' ? record.minSupportedVersion.trim() : ''
  const minAutoUpdateVersion =
    typeof record.minAutoUpdateVersion === 'string' ? record.minAutoUpdateVersion.trim() : ''
  if (!SEMVER_RE.test(minSupportedVersion) || !SEMVER_RE.test(minAutoUpdateVersion)) {
    return null
  }
  if (!isValidHttpsUrl(record.downloadUrl)) {
    return null
  }

  return {
    schemaVersion: typeof record.schemaVersion === 'number' && Number.isInteger(record.schemaVersion) ? record.schemaVersion : 1,
    minSupportedVersion,
    minAutoUpdateVersion,
    enforcedAt: typeof record.enforcedAt === 'string' ? record.enforcedAt.trim() : '',
    reason: typeof record.reason === 'string' ? record.reason.trim() : '',
    downloadUrl: record.downloadUrl.trim(),
  }
}

export function evaluateDesktopVersionFloor(
  currentVersion: string,
  floor: DesktopVersionFloorContract,
  source: 'remote' | 'local',
): EffectiveVersionFloorResult {
  const normalizedCurrent = currentVersion.trim() || '0.0.0'
  let status: DesktopVersionFloorStatus = 'ok'

  if (compareSemver(normalizedCurrent, floor.minSupportedVersion) < 0) {
    status = 'unsupported'
  } else if (compareSemver(normalizedCurrent, floor.minAutoUpdateVersion) < 0) {
    status = 'manual_upgrade_required'
  }

  return {
    source,
    status,
    currentVersion: normalizedCurrent,
    minSupportedVersion: floor.minSupportedVersion,
    minAutoUpdateVersion: floor.minAutoUpdateVersion,
    reason: floor.reason,
    downloadUrl: floor.downloadUrl,
  }
}

type LocalAboutFloorPayload = {
  versionFloor?: {
    status?: unknown
    currentVersion?: unknown
    minSupportedVersion?: unknown
    minAutoUpdateVersion?: unknown
    reason?: unknown
    downloadUrl?: unknown
  }
}

export async function fetchEffectiveVersionFloor(
  port: number,
  currentVersion: string,
  options?: {
    remoteUrl?: string
    timeoutMs?: number
    fetchImpl?: typeof fetch
  },
): Promise<EffectiveVersionFloorResult | null> {
  const fetchFn = options?.fetchImpl ?? fetch
  const timeoutMs = options?.timeoutMs ?? 4000
  const remoteUrl =
    options?.remoteUrl?.trim() ||
    process.env.DEV_ORCHESTRATOR_VERSION_FLOOR_URL?.trim() ||
    DEFAULT_REMOTE_VERSION_FLOOR_URL

  if (isValidHttpsUrl(remoteUrl)) {
    try {
      const res = await fetchFn(remoteUrl, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.ok) {
        const json = (await res.json()) as unknown
        const parsed = parseRemoteVersionFloor(json)
        if (parsed) {
          return evaluateDesktopVersionFloor(currentVersion, parsed, 'remote')
        }
      }
    } catch {
      // Fall back to local /api/about contract when offline or remote is unavailable.
    }
  }

  try {
    const localRes = await fetchFn(`http://127.0.0.1:${port}/api/about`, {
      signal: AbortSignal.timeout(Math.min(timeoutMs, 3000)),
    })
    if (!localRes.ok) return null
    const about = (await localRes.json()) as LocalAboutFloorPayload
    const localFloor = about?.versionFloor
    if (!localFloor) return null

    const parsedContract = parseRemoteVersionFloor(localFloor)
    if (parsedContract) {
      return evaluateDesktopVersionFloor(currentVersion, parsedContract, 'local')
    }

    const status = localFloor.status
    if (status === 'ok' || status === 'manual_upgrade_required' || status === 'unsupported') {
      return {
        source: 'local',
        status,
        currentVersion: currentVersion.trim() || '0.0.0',
        minSupportedVersion:
          typeof localFloor.minSupportedVersion === 'string' ? localFloor.minSupportedVersion : '1.0.0',
        minAutoUpdateVersion:
          typeof localFloor.minAutoUpdateVersion === 'string' ? localFloor.minAutoUpdateVersion : '1.0.0',
        reason: typeof localFloor.reason === 'string' ? localFloor.reason : '',
        downloadUrl: isValidHttpsUrl(localFloor.downloadUrl)
          ? localFloor.downloadUrl.trim()
          : 'https://github.com/trunghieudw/dev-orchestrator/releases/latest',
      }
    }
  } catch {
    // Ignore when local server is not reachable yet.
  }

  return null
}
