import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { assertSchemaNotNewer } from './storage-guard'

const queues = new Map<string, Promise<unknown>>()
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

export function withFileLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  queues.set(key, tail)
  void tail.finally(() => {
    if (queues.get(key) === tail) {
      queues.delete(key)
    }
  })
  return run
}

export async function readJsonFile(
  filePath: string,
  options?: { supportedVersion?: number },
): Promise<unknown | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown
    assertSchemaNotNewer(parsed, path.basename(filePath), options?.supportedVersion)
    return parsed
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function renameWithRetry(src: string, dst: string): Promise<boolean> {
  const delaysMs = [15, 35, 75]
  for (let attempt = 0; attempt <= delaysMs.length; attempt += 1) {
    try {
      await fs.rename(src, dst)
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (attempt < delaysMs.length && RETRYABLE_RENAME_CODES.has(code)) {
        await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]))
        continue
      }
      return false
    }
  }
  return false
}

export async function writeTextAtomic(filePath: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
  let renamed = false
  try {
    await fs.writeFile(tmp, text, 'utf8')
    renamed = await renameWithRetry(tmp, filePath)
    if (!renamed) {
      await fs.copyFile(tmp, filePath)
    }
  } finally {
    if (!renamed) {
      await fs.unlink(tmp).catch(() => undefined)
    }
  }
}

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const serialized = JSON.stringify(value, null, 2)
  if (serialized === undefined) {
    throw new TypeError(`Cannot serialize undefined JSON for ${path.basename(filePath)}`)
  }
  await writeTextAtomic(filePath, `${serialized}\n`)
}
