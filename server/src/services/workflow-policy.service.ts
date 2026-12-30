import fs from 'node:fs'
import path from 'node:path'
import { getConfig } from '../config'
import { withFileLock, writeJsonAtomic } from '../utils/json-file'
import { assertSchemaNotNewer } from '../utils/storage-guard'
import {
  createDefaultWorkflowPolicy,
  validateWorkflowPolicy,
  type WorkflowPolicy,
  type WorkflowPolicyInput,
} from '../utils/workflow-policy'

let workflowPolicyFileOverride: string | null = null

export function setWorkflowPolicyFileForTests(filePath: string | null): void {
  workflowPolicyFileOverride = filePath
}

export function resolveWorkflowPolicyPath(explicitFilePath?: string): string {
  if (explicitFilePath) return path.resolve(explicitFilePath)
  if (workflowPolicyFileOverride) return path.resolve(workflowPolicyFileOverride)
  return path.join(getConfig().dataDir, 'workflow-policy.json')
}

export function readWorkflowPolicy(explicitFilePath?: string): WorkflowPolicy {
  const filePath = resolveWorkflowPolicyPath(explicitFilePath)
  if (!fs.existsSync(filePath)) {
    return createDefaultWorkflowPolicy()
  }
  const rawText = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    return createDefaultWorkflowPolicy()
  }
  // Propagate SchemaVersionTooNewError to enforce downgrade protection.
  assertSchemaNotNewer(parsed, 'workflow-policy.json')
  try {
    return validateWorkflowPolicy(parsed)
  } catch {
    return createDefaultWorkflowPolicy()
  }
}

export async function saveWorkflowPolicy(
  patch: WorkflowPolicyInput | WorkflowPolicy,
  explicitFilePath?: string,
): Promise<WorkflowPolicy> {
  const filePath = resolveWorkflowPolicyPath(explicitFilePath)
  return withFileLock('workflow-policy', async () => {
    const current = readWorkflowPolicy(filePath)
    const next = validateWorkflowPolicy(patch, current)
    next.updatedAt = new Date().toISOString()
    await writeJsonAtomic(filePath, next)
    return next
  })
}

export async function resetWorkflowPolicy(explicitFilePath?: string): Promise<WorkflowPolicy> {
  const filePath = resolveWorkflowPolicyPath(explicitFilePath)
  return withFileLock('workflow-policy', async () => {
    readWorkflowPolicy(filePath)
    const defaults = createDefaultWorkflowPolicy()
    defaults.updatedAt = new Date().toISOString()
    await writeJsonAtomic(filePath, defaults)
    return defaults
  })
}
