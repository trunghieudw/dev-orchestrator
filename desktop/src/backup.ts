import fs from 'node:fs'
import path from 'node:path'

export type BackupUpgradeResult = {
  created: boolean
  reason: 'backed_up' | 'unchanged' | 'missing_version' | 'no_data'
  backupDir: string | null
  pruned: string[]
}

function formatBackupStamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('')
}

function sanitizeVersionTag(version: string): string {
  return version.trim().replace(/^v/i, '').replace(/[^a-zA-Z0-9._-]/g, '_')
}

function copyDirectoryClean(srcDir: string, dstDir: string): number {
  let copied = 0
  fs.mkdirSync(dstDir, { recursive: true })
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.endsWith('.tmp')) continue
    const srcPath = path.join(srcDir, entry.name)
    const dstPath = path.join(dstDir, entry.name)
    if (entry.isDirectory()) {
      copied += copyDirectoryClean(srcPath, dstPath)
    } else {
      fs.copyFileSync(srcPath, dstPath)
      copied += 1
    }
  }
  return copied
}

export function pruneOldBackups(backupsRoot: string, maxBackups = 5): string[] {
  if (!fs.existsSync(backupsRoot)) return []
  const keep = Math.max(1, maxBackups)
  const dirs = fs
    .readdirSync(backupsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('pre-v'))
    .map((entry) => {
      const fullPath = path.join(backupsRoot, entry.name)
      const stat = fs.statSync(fullPath)
      return { name: entry.name, fullPath, mtimeMs: stat.mtimeMs }
    })
    .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))

  const pruned: string[] = []
  while (dirs.length > keep) {
    const oldest = dirs.shift()
    if (!oldest) break
    fs.rmSync(oldest.fullPath, { recursive: true, force: true })
    pruned.push(oldest.name)
  }
  return pruned
}

/**
 * Snapshots `<homeDir>/data/` before upgrading to a new version and keeps at most `maxBackups` snapshots.
 */
export function backupDataBeforeUpgrade(
  homeDir: string,
  fromVersion: string,
  toVersion: string,
  options?: { now?: Date; maxBackups?: number },
): BackupUpgradeResult {
  const prev = fromVersion.trim()
  const next = toVersion.trim()
  if (!prev || !next) {
    return { created: false, reason: 'missing_version', backupDir: null, pruned: [] }
  }
  if (prev === next) {
    return { created: false, reason: 'unchanged', backupDir: null, pruned: [] }
  }

  const dataDir = path.join(homeDir, 'data')
  if (!fs.existsSync(dataDir)) {
    return { created: false, reason: 'no_data', backupDir: null, pruned: [] }
  }

  const stamp = formatBackupStamp(options?.now ?? new Date())
  const backupsRoot = path.join(homeDir, 'backups')
  let candidateName = `pre-v${sanitizeVersionTag(next)}-${stamp}`
  let backupDir = path.join(backupsRoot, candidateName)
  let suffix = 1
  while (fs.existsSync(backupDir)) {
    backupDir = path.join(backupsRoot, `${candidateName}-${suffix}`)
    suffix += 1
  }

  const copiedCount = copyDirectoryClean(dataDir, backupDir)
  if (copiedCount === 0) {
    fs.rmSync(backupDir, { recursive: true, force: true })
    return { created: false, reason: 'no_data', backupDir: null, pruned: [] }
  }

  fs.writeFileSync(
    path.join(backupDir, 'backup-meta.json'),
    `${JSON.stringify({ fromVersion: prev, toVersion: next, createdAt: (options?.now ?? new Date()).toISOString() }, null, 2)}\n`,
    'utf8',
  )

  const pruned = pruneOldBackups(backupsRoot, options?.maxBackups ?? 5)
  return { created: true, reason: 'backed_up', backupDir, pruned }
}
