import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '../config'
import { redactText } from './secret-guard'
import { safeTaskDir } from './task-graph'

export type VerificationVerdict = 'PASS' | 'PARTIAL' | 'BLOCKED' | 'MISSING'

export type ParsedVerificationReport = {
  verdict: VerificationVerdict
  checks: {
    build: boolean
    test: boolean
    runtime: boolean
    edgeCases: boolean
  }
  uiNotTested: boolean
  summaryExcerpt?: string
}

export type TaskAiArtifactsSnapshot = {
  folderKey: string
  hasVerificationReport: boolean
  hasHandover: boolean
  verification: ParsedVerificationReport
  screenshotCount: number
  assetCount: number
  totalVisualProofCount: number
  signature: string
  mtimeMs: number | null
  locked: boolean
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i

function isIgnorableFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'EBUSY' || code === 'EPERM' || code === 'ENOENT' || code === 'EACCES'
}

function parseFrontmatterStatus(raw: string): VerificationVerdict | null {
  const fmMatch = /^---\r?\n([\s\S]*?)(?:\r?\n---|$)/.exec(raw)
  const hay = fmMatch?.[1] ?? raw.slice(0, 500)
  const statusMatch = /^\s*(?:status|verdict)\s*:\s*["']?([A-Za-z_-]+)["']?/im.exec(hay)
  if (!statusMatch?.[1]) return null
  const norm = statusMatch[1].trim().toUpperCase()
  if (norm === 'PASS' || norm === 'PASSED' || norm === 'OK' || norm === 'DONE') return 'PASS'
  if (norm === 'PARTIAL' || norm === 'WARN' || norm === 'WARNING') return 'PARTIAL'
  if (norm === 'BLOCKED' || norm === 'FAIL' || norm === 'FAILED') return 'BLOCKED'
  return null
}

function sectionHasPass(raw: string, pattern: RegExp): boolean {
  const match = pattern.exec(raw)
  if (!match) return false
  const tail = raw.slice(match.index, match.index + 420)
  if (/\b(?:PASS|PASSED|OK|ĐẠT)\b/i.test(tail) || /-\s*\[[xX]\]/.test(tail)) return true
  return false
}

/**
 * Pure parser đọc `verification-report.md` (chịu được file cắt dở do AI Agent đang ghi).
 * Luôn lọc `summaryExcerpt` qua `secret-guard.ts`.
 */
export function parseVerificationReportMarkdown(raw: string): ParsedVerificationReport {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) {
    return {
      verdict: 'MISSING',
      checks: { build: false, test: false, runtime: false, edgeCases: false },
      uiNotTested: false,
    }
  }

  let verdict = parseFrontmatterStatus(trimmed)
  if (!verdict) {
    if (/\bBLOCKED\b/i.test(trimmed)) verdict = 'BLOCKED'
    else if (/\bPARTIAL\b/i.test(trimmed)) verdict = 'PARTIAL'
    else if (/-\s*\[\s\]/.test(trimmed)) verdict = 'PARTIAL'
    else if (/\bPASS\b/i.test(trimmed) || /-\s*\[[xX]\]/.test(trimmed)) verdict = 'PASS'
    else verdict = 'PARTIAL'
  }

  const checks = {
    build: sectionHasPass(trimmed, /(?:^|\n)(?:#+\s*.*build.*|\|\s*build)/i),
    test: sectionHasPass(trimmed, /(?:^|\n)(?:#+\s*.*(?:unit\s*)?test.*|\|\s*(?:unit\s*)?test)/i),
    runtime: sectionHasPass(trimmed, /(?:^|\n)(?:#+\s*.*(?:runtime|healthcheck|start|emulator).*|\|\s*runtime)/i),
    edgeCases: sectionHasPass(trimmed, /(?:^|\n)(?:#+\s*.*(?:edge\s*case|negative).*|\|\s*edge)/i),
  }

  const uiNotTested = /chưa\s+(?:thử|test)\s+giao\s+diện|ui\s+not\s+tested|tier\s*4b.*(?:skipped|pending|partial)/i.test(
    trimmed,
  )

  const bodyLines = trimmed
    .replace(/^---\r?\n[\s\S]*?(?:\r?\n---|\s*$)/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line !== '---')
  const rawExcerpt = bodyLines.slice(0, 3).join(' · ').slice(0, 260)
  const summaryExcerpt = rawExcerpt
    ? redactText(rawExcerpt, { includeEmailsAndPaths: true }).trim()
    : undefined

  return {
    verdict,
    checks,
    uiNotTested,
    ...(summaryExcerpt ? { summaryExcerpt } : {}),
  }
}

function countLevelOneImages(dirPath: string): { count: number; maxMtimeMs: number } {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    let count = 0
    let maxMtimeMs = 0
    for (const entry of entries) {
      if (!entry.isFile() || !IMAGE_EXT_RE.test(entry.name)) continue
      count += 1
      try {
        const st = fs.statSync(path.join(dirPath, entry.name))
        if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs
      } catch (err) {
        if (!isIgnorableFsError(err)) throw err
      }
    }
    return { count, maxMtimeMs }
  } catch (err) {
    if (isIgnorableFsError(err)) return { count: 0, maxMtimeMs: 0 }
    return { count: 0, maxMtimeMs: 0 }
  }
}

/**
 * Đọc artifacts AI trong `.ai/tasks/<folderKey>` qua `safeTaskDir` (chống path traversal).
 * Bỏ qua êm `EBUSY` / `EPERM` / `ENOENT` khi poll ngầm trên Windows.
 */
export function readTaskAiArtifacts(
  folderKey: string,
  opts?: { tasksRootOverride?: string },
): TaskAiArtifactsSnapshot {
  const cleanKey = (folderKey ?? '').trim().toUpperCase()
  const tasksRoot = path.resolve(opts?.tasksRootOverride ?? getConfig().aiTasksRoot)

  let taskDir = ''
  try {
    taskDir = safeTaskDir(tasksRoot, cleanKey).dir
  } catch {
    return {
      folderKey: cleanKey,
      hasVerificationReport: false,
      hasHandover: false,
      verification: {
        verdict: 'MISSING',
        checks: { build: false, test: false, runtime: false, edgeCases: false },
        uiNotTested: false,
      },
      screenshotCount: 0,
      assetCount: 0,
      totalVisualProofCount: 0,
      signature: 'invalid-path',
      mtimeMs: null,
      locked: false,
    }
  }

  let hasVerificationReport = false
  let hasHandover = false
  let locked = false
  let maxMtimeMs = 0
  let verification: ParsedVerificationReport = {
    verdict: 'MISSING',
    checks: { build: false, test: false, runtime: false, edgeCases: false },
    uiNotTested: false,
  }

  const verPath = path.join(taskDir, 'verification-report.md')
  try {
    const stat = fs.statSync(verPath)
    hasVerificationReport = stat.isFile()
    if (hasVerificationReport) {
      maxMtimeMs = Math.max(maxMtimeMs, stat.mtimeMs)
      const raw = fs.readFileSync(verPath, 'utf8')
      verification = parseVerificationReportMarkdown(raw)
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code === 'EBUSY' || code === 'EPERM') {
      locked = true
    } else if (!isIgnorableFsError(err)) {
      locked = true
    }
  }

  const handoverPath = path.join(taskDir, 'handover.md')
  try {
    const stat = fs.statSync(handoverPath)
    if (stat.isFile()) {
      hasHandover = true
      maxMtimeMs = Math.max(maxMtimeMs, stat.mtimeMs)
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code === 'EBUSY' || code === 'EPERM') locked = true
  }

  const shots = countLevelOneImages(path.join(taskDir, 'screenshots'))
  const assets = countLevelOneImages(path.join(taskDir, 'assets'))
  maxMtimeMs = Math.max(maxMtimeMs, shots.maxMtimeMs, assets.maxMtimeMs)

  const totalVisualProofCount = shots.count + assets.count
  const signature = [
    hasVerificationReport ? verification.verdict : 'M',
    hasHandover ? 'H1' : 'H0',
    `S${shots.count}`,
    `A${assets.count}`,
    `T${Math.floor(maxMtimeMs)}`,
    locked ? 'L1' : 'L0',
  ].join('|')

  return {
    folderKey: cleanKey,
    hasVerificationReport,
    hasHandover,
    verification,
    screenshotCount: shots.count,
    assetCount: assets.count,
    totalVisualProofCount,
    signature,
    mtimeMs: maxMtimeMs > 0 ? maxMtimeMs : null,
    locked,
  }
}
