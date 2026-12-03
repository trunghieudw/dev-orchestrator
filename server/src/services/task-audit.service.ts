import fs from 'node:fs'
import path from 'node:path'
import { getConfig, normalizeIssueKey } from '../config'
import { ApiError } from '../utils/http'
import {
  canSafelyDeleteBranch,
  evaluateApiTestCheck,
  evaluateLogworkCheck,
  evaluateQaCheck,
  evaluateStagingCheck,
  isJiraDoneStatus,
  type AuditRange,
  type TaskAuditChecks,
} from '../utils/task-audit'
import { getTaskApiSuite } from './api-test.service'
import {
  inspectTaskInStaging,
  safeDeleteLocalBranch,
  type AuditLocalBranch,
  type AuditRepoStagingInfo,
  type TaskStagingInspection,
} from './git.service'
import {
  getDoneTasksForAudit,
  getIssueAuditMeta,
  getTaskContext,
  type DoneAuditJiraIssue,
} from './jira.service'

export type TaskAuditSummary = {
  key: string
  summary: string
  statusName: string
  statusCategory: 'todo' | 'inprogress' | 'done' | 'unknown'
  issueType: string
  updated: string | null
  url: string
  parentKey: string | null
  parentSummary: string | null
  assigneeDisplayName: string | null
  timeSpentSeconds: number
  originalEstimateSeconds: number | null
  estimateLabel: string | null
  checks: TaskAuditChecks
}

export type AuditBranchView = AuditLocalBranch & {
  canDeleteBranch: boolean
  deleteBlockedReason: string | null
}

export type AuditRepoDetail = Omit<AuditRepoStagingInfo, 'localBranches'> & {
  localBranches: AuditBranchView[]
}

export type TaskAuditDetail = TaskAuditSummary & {
  checkedAt: string
  fetched: boolean
  targetBranch: string
  isDoneOnJira: boolean
  hasMergedBranchInStaging: boolean
  repos: AuditRepoDetail[]
  taskPack: {
    folderKey: string
    dirPath: string
    specPath: string | null
    kickoffPath: string | null
    collectionPath: string | null
  }
  links: {
    jiraUrl: string
    confluenceUrls: Array<{ url: string; title?: string }>
    figmaUrls: string[]
    postmanUrl: string | null
  }
  apiTestSummary: {
    totalCases: number
    passedCases: number
    failedCases: number
    unrunCases: number
    hasCases: boolean
  }
}

function resolveLocalTaskPack(folderKey: string, taskKey: string, suiteExportPath: string | null) {
  const root = path.resolve(getConfig().aiTasksRoot)
  const dirPath = path.resolve(root, folderKey)
  const specCandidate = path.join(dirPath, 'spec.md')
  const kickoffCandidate = path.join(dirPath, 'kickoff-prompt.md')
  const collectionCandidate = path.join(dirPath, 'api-tests', `${taskKey}.postman_collection.json`)

  return {
    folderKey,
    dirPath,
    specPath: fs.existsSync(specCandidate) ? specCandidate : null,
    kickoffPath: fs.existsSync(kickoffCandidate) ? kickoffCandidate : null,
    collectionPath:
      suiteExportPath && fs.existsSync(suiteExportPath)
        ? suiteExportPath
        : fs.existsSync(collectionCandidate)
          ? collectionCandidate
          : null,
  }
}

function buildChecksFromParts(
  issue: DoneAuditJiraIssue,
  currentUser: { name?: string | null; displayName?: string | null; emailAddress?: string | null } | null,
  staging: TaskStagingInspection,
  apiSuite: Awaited<ReturnType<typeof getTaskApiSuite>>,
): TaskAuditChecks {
  const allBranches = staging.repos.flatMap((repo) => repo.localBranches)
  return {
    staging: evaluateStagingCheck({
      targetBranch: staging.targetBranch,
      stagingCommitCount: staging.totalStagingCommits,
      localBranches: allBranches,
      localUnmergedCommits: staging.totalUnmergedLocalCommits,
    }),
    logwork: evaluateLogworkCheck({
      timeSpentSeconds: issue.timeSpentSeconds,
      originalEstimateSeconds: issue.originalEstimateSeconds,
    }),
    qa: evaluateQaCheck({
      statusName: issue.statusName,
      statusCategory: issue.statusCategory,
      comments: issue.comments,
      currentUser,
    }),
    apiTest: evaluateApiTestCheck(apiSuite),
  }
}

export async function listDoneTasksAudit(
  range: AuditRange = '7d',
  q?: string,
): Promise<{ range: AuditRange; total: number; items: TaskAuditSummary[] }> {
  const { issues, currentUser } = await getDoneTasksForAudit(range, q)

  const items: TaskAuditSummary[] = await Promise.all(
    issues.map(async (issue): Promise<TaskAuditSummary> => {
      const [staging, apiSuite] = await Promise.all([
        inspectTaskInStaging(issue.key, { fetch: false, includeFiles: false }),
        getTaskApiSuite(issue.key).catch(() => ({
          taskKey: issue.key,
          updatedAt: new Date().toISOString(),
          postmanUrl: '',
          exportedCollectionPath: null,
          cases: [],
        })),
      ])

      return {
        key: issue.key,
        summary: issue.summary,
        statusName: issue.statusName,
        statusCategory: issue.statusCategory,
        issueType: issue.issueType,
        updated: issue.updated,
        url: issue.url,
        parentKey: issue.parentKey,
        parentSummary: issue.parentSummary,
        assigneeDisplayName: issue.assigneeDisplayName,
        timeSpentSeconds: issue.timeSpentSeconds,
        originalEstimateSeconds: issue.originalEstimateSeconds,
        estimateLabel: issue.estimateLabel,
        checks: buildChecksFromParts(issue, currentUser, staging, apiSuite),
      }
    }),
  )

  return {
    range,
    total: items.length,
    items,
  }
}

export async function getTaskAuditDetail(
  rawKey: string,
  options: { fetch?: boolean } = {},
): Promise<TaskAuditDetail> {
  const taskKey = normalizeIssueKey(rawKey)
  const [{ issue, currentUser }, staging, apiSuite, context] = await Promise.all([
    getIssueAuditMeta(taskKey),
    inspectTaskInStaging(taskKey, { fetch: Boolean(options.fetch), includeFiles: true }),
    getTaskApiSuite(taskKey).catch(() => ({
      taskKey,
      updatedAt: new Date().toISOString(),
      postmanUrl: '',
      exportedCollectionPath: null,
      cases: [],
    })),
    getTaskContext(taskKey).catch(() => null),
  ])

  const isDoneOnJira = isJiraDoneStatus(issue.statusName, issue.statusCategory)
  const checks = buildChecksFromParts(issue, currentUser, staging, apiSuite)

  const repos: AuditRepoDetail[] = staging.repos.map((repo) => ({
    ...repo,
    localBranches: repo.localBranches.map((branch) => {
      const check = canSafelyDeleteBranch({
        isDoneOnJira,
        isMergedToStaging: branch.isMergedToStaging,
        isCurrentBranch: branch.isCurrent,
        isDefaultBranch: branch.isDefaultBranch,
        branchName: branch.name,
      })
      return {
        ...branch,
        canDeleteBranch: check.allowed,
        deleteBlockedReason: check.reason ?? null,
      }
    }),
  }))

  const hasMergedBranchInStaging =
    staging.totalStagingCommits > 0 ||
    staging.repos.some((repo) => repo.localBranches.some((branch) => branch.isMergedToStaging))

  const folderKey = context?.folderKey || issue.parentKey || taskKey
  const taskPack = resolveLocalTaskPack(folderKey, taskKey, apiSuite.exportedCollectionPath)

  const confluenceUrls = (context?.confluencePages ?? []).map((doc) => ({
    url: doc.url,
    title: doc.title || undefined,
  }))
  const figmaUrls = context?.figmaUrls ?? []

  const totalCases = apiSuite.cases.length
  const ranCases = apiSuite.cases.filter((c) => Boolean(c.lastRun))
  const passedCases = ranCases.filter((c) => c.lastRun?.ok).length
  const failedCases = ranCases.filter((c) => c.lastRun && !c.lastRun.ok).length

  return {
    key: issue.key,
    summary: issue.summary,
    statusName: issue.statusName,
    statusCategory: issue.statusCategory,
    issueType: issue.issueType,
    updated: issue.updated,
    url: issue.url,
    parentKey: issue.parentKey,
    parentSummary: issue.parentSummary,
    assigneeDisplayName: issue.assigneeDisplayName,
    timeSpentSeconds: issue.timeSpentSeconds,
    originalEstimateSeconds: issue.originalEstimateSeconds,
    estimateLabel: issue.estimateLabel,
    checks,
    checkedAt: staging.checkedAt,
    fetched: staging.fetched,
    targetBranch: staging.targetBranch,
    isDoneOnJira,
    hasMergedBranchInStaging,
    repos,
    taskPack,
    links: {
      jiraUrl: issue.url,
      confluenceUrls,
      figmaUrls,
      postmanUrl: apiSuite.postmanUrl || null,
    },
    apiTestSummary: {
      totalCases,
      passedCases,
      failedCases,
      unrunCases: totalCases - ranCases.length,
      hasCases: totalCases > 0,
    },
  }
}

export async function cleanupTaskLocalBranch(
  rawKey: string,
  input: { repoId: string; branchName: string },
): Promise<{ ok: true; message: string; audit: TaskAuditDetail }> {
  const taskKey = normalizeIssueKey(rawKey)
  const detail = await getTaskAuditDetail(taskKey, { fetch: false })
  const repo = detail.repos.find((item) => item.repoId === input.repoId)
  if (!repo) throw new ApiError(404, `Không tìm thấy repo "${input.repoId}"`)

  const branch = repo.localBranches.find((item) => item.name === input.branchName)
  if (!branch) {
    throw new ApiError(404, `Không tìm thấy nhánh local "${input.branchName}" gắn với ${taskKey}`)
  }

  const safety = canSafelyDeleteBranch({
    isDoneOnJira: detail.isDoneOnJira,
    isMergedToStaging: branch.isMergedToStaging,
    isCurrentBranch: branch.isCurrent,
    isDefaultBranch: branch.isDefaultBranch,
    branchName: branch.name,
  })
  if (!safety.allowed) {
    throw new ApiError(409, safety.reason || 'Không đủ điều kiện xóa nhánh an toàn')
  }

  const deleted = await safeDeleteLocalBranch(input.repoId, branch.name)
  const refreshed = await getTaskAuditDetail(taskKey, { fetch: false })
  return {
    ok: true,
    message: deleted.message,
    audit: refreshed,
  }
}
