import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { defaultDailyConfig } from './daily-config.service'
import {
  classifyTriageIssues,
  getMorningReport,
  pickAndStartIssue,
  readDailyReportDraft,
  setDailyReportDataDirForTests,
  writeDailyReportDraft,
} from './daily-report.service'
import type { ReportJiraIssue } from './jira.service'
import type { NoteView } from './notes.service'

function jiraIssue(overrides: Partial<ReportJiraIssue> & { key: string }): ReportJiraIssue {
  return {
    summary: `Summary for ${overrides.key}`,
    statusName: 'To Do',
    statusCategory: 'new',
    issueType: 'Story',
    priority: 'Medium',
    parentKey: null,
    parentSummary: null,
    originalEstimateSeconds: 3600,
    remainingEstimateSeconds: 3600,
    timeSpentSeconds: 0,
    updated: '2026-12-01T10:00:00.000+0700',
    jiraUrl: `https://jira.example.com/browse/${overrides.key}`,
    inActiveSprint: true,
    ...overrides,
  }
}

function noteView(overrides: Partial<NoteView> & { id: string; title: string }): NoteView {
  return {
    body: '',
    category: 'todo',
    status: 'todo',
    scope: 'daybook',
    kind: 'note',
    pinned: false,
    linkedIssueKey: null,
    targetMemberUsername: null,
    tags: [],
    checklist: [],
    trackedSeconds: 0,
    runningSince: null,
    remindAt: null,
    reminderFired: false,
    targetDate: '2026-12-01',
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
    completedAt: null,
    loggedToWorklog: false,
    queuedForWorklog: false,
    sortOrder: null,
    archived: false,
    gitContext: null,
    debugRecipe: null,
    secretWarnings: [],
    sensitiveRedacted: false,
    mdRelativePath: null,
    overdueDays: 0,
    displaySeconds: 0,
    running: false,
    ...overrides,
  }
}

let tempDir = ''

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'daily-report-test-'))
  setDailyReportDataDirForTests(tempDir)
})

afterEach(async () => {
  setDailyReportDataDirForTests(null)
  if (tempDir) {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

describe('daily-report.service', () => {
  it('merges DONE Jira + git commit without duplicating rows and keeps non-DONE git commits', async () => {
    const notes: NoteView[] = [
      noteView({
        id: 'n-done',
        title: 'Hỗ trợ check staging',
        status: 'done',
        targetDate: '2026-12-01',
        completedAt: '2026-12-01T10:00:00.000Z',
      }),
      noteView({
        id: 'n-wait',
        title: 'Chờ QC confirm case inventory batch',
        category: 'waiting',
        linkedIssueKey: 'ERP-8065',
        targetDate: '2026-12-02',
      }),
    ]

    const report = await getMorningReport(
      { reportDate: '2026-12-02' },
      {
        jiraBaseUrl: 'https://jira.example.com',
        readDailyConfig: async () => defaultDailyConfig(),
        getDailyCommitsByTask: async () => ({
          author: 'dev@example.com',
          errors: [],
          tasks: [
            {
              issueKey: 'ERP-8194',
              commitCount: 2,
              changedLines: 50,
              subjects: ['[ERP-8194] - Impl API', '[ERP-8194] - Fix edge'],
              suggestedComment: 'Impl API\nFix edge',
              weight: 250,
            },
            {
              issueKey: 'ERP-8065',
              commitCount: 1,
              changedLines: 10,
              subjects: ['[ERP-8065] - WIP grid'],
              suggestedComment: 'WIP grid',
              weight: 110,
            },
          ],
        }),
        getDailyRepoCommits: async () => ({
          author: 'dev@example.com',
          errors: [],
          byKey: {
            'ERP-8194': [
              { repo: 'backend-repo', hash: 'aaa1111', subject: '[ERP-8194] - Impl API' },
              { repo: 'backend-repo', hash: 'bbb2222', subject: '[ERP-8194] - Fix edge' },
            ],
            'ERP-8065': [
              { repo: 'frontend-repo', hash: 'ccc3333', subject: '[ERP-8065] - WIP grid' },
            ],
          },
        }),
        getYesterdayJiraIssues: async () => [
          jiraIssue({
            key: 'ERP-8194',
            summary: 'Đồng bộ inventory batch',
            statusName: 'Done',
            statusCategory: 'done',
          }),
          jiraIssue({
            key: 'ERP-7727',
            summary: 'Fix export inventory',
            statusName: 'CHỜ KIỂM',
            statusCategory: 'indeterminate',
          }),
        ],
        getMyWorklogsByDate: async () => ({
          date: '2026-12-01',
          alreadyLoggedSeconds: 3600,
          worklogs: [
            {
              id: 'wl-1',
              issueKey: 'ERP-9000',
              summary: 'Support meeting',
              remainingEstimateSeconds: null,
              author: {
                name: 'alex',
                key: 'alex',
                displayName: 'Alex',
                emailAddress: 'dev@example.com',
                accountId: null,
              },
              timeSpent: '1h',
              timeSpentSeconds: 3600,
              started: '2026-12-01T09:00:00.000+0700',
              created: '2026-12-01T09:00:00.000+0700',
              updated: '2026-12-01T09:00:00.000+0700',
              comment: 'Meeting',
            },
          ],
        }),
        getReportIssuesByKeys: async (keys) =>
          keys.map((key) =>
            jiraIssue({
              key,
              summary: key === 'ERP-8065' ? 'Điều chuyển nội bộ kho' : `Summary ${key}`,
              statusName: key === 'ERP-8065' ? 'In Progress' : 'Done',
              statusCategory: key === 'ERP-8065' ? 'indeterminate' : 'done',
            }),
          ),
        getOpenIssuesForTriage: async () => [
          jiraIssue({ key: 'ERP-8065', statusName: 'In Progress', statusCategory: 'indeterminate' }),
          jiraIssue({ key: 'ERP-8866', issueType: 'Bug', statusName: 'Open', statusCategory: 'new', priority: 'High' }),
        ],
        listNotes: async () => ({ notes, today: '2026-12-02' }),
      },
    )

    assert.equal(report.previousDate, '2026-12-01')

    const erp8194 = report.yesterdayItems.filter((item) => item.issueKey === 'ERP-8194')
    assert.equal(erp8194.length, 1, 'ERP-8194 must appear exactly once')
    assert.deepEqual(erp8194[0].sources, ['jira_done', 'git_commit'])
    assert.equal(erp8194[0].defaultIncluded, true)
    assert.equal(erp8194[0].commits.length, 2)

    const erp8065 = report.yesterdayItems.find((item) => item.issueKey === 'ERP-8065')
    assert.ok(erp8065, 'Non-DONE task with git commit yesterday must stay in yesterdayItems')
    assert.equal(erp8065.defaultIncluded, true)
    assert.equal(erp8065.statusName, 'In Progress')

    const erp7727 = report.yesterdayItems.find((item) => item.issueKey === 'ERP-7727')
    assert.ok(erp7727)
    assert.equal(erp7727.defaultIncluded, true)

    const worklogOnly = report.yesterdayItems.find((item) => item.issueKey === 'ERP-9000')
    assert.ok(worklogOnly)
    assert.deepEqual(worklogOnly.sources, ['worklog'])
    assert.equal(worklogOnly.defaultIncluded, false)

    assert.equal(report.yesterdayNotes.map((n) => n.id).join(','), 'n-done')
    assert.equal(report.waitingNotes.map((n) => n.id).join(','), 'n-wait')
  })

  it('classifies open issues into inProgress, bugsAndReopen, and todoSprint accurately', () => {
    const groups = classifyTriageIssues([
      jiraIssue({ key: 'ERP-1', statusName: 'In Progress', statusCategory: 'indeterminate' }),
      jiraIssue({ key: 'ERP-2', statusName: 'CHỜ KIỂM', statusCategory: 'indeterminate' }),
      jiraIssue({ key: 'ERP-3', statusName: 'RE-OPEN', statusCategory: 'indeterminate', issueType: 'Story' }),
      jiraIssue({ key: 'ERP-4', statusName: 'Open', statusCategory: 'new', issueType: 'Bug', priority: 'Highest' }),
      jiraIssue({ key: 'ERP-5', statusName: 'Open', statusCategory: 'new', inActiveSprint: false }),
      jiraIssue({ key: 'ERP-6', statusName: 'Open', statusCategory: 'new', inActiveSprint: true }),
    ])

    assert.deepEqual(
      groups.inProgress.map((item) => item.issueKey),
      ['ERP-1'],
    )
    assert.equal(groups.inProgress[0].defaultSelectedForToday, true)
    assert.deepEqual(
      groups.bugsAndReopen.map((item) => item.issueKey),
      ['ERP-3', 'ERP-4'],
    )
    assert.deepEqual(
      groups.todoSprint.map((item) => item.issueKey),
      ['ERP-6', 'ERP-5'],
    )
  })

  it('persists drafts per day and prunes drafts older than 14 days', async () => {
    await writeDailyReportDraft(
      {
        reportDate: '2026-11-10',
        yesterdayKeys: ['ERP-1'],
        yesterdayCustomLines: [],
        todayKeys: [],
        todayCustomLines: [],
        blockerText: '',
      },
      new Date('2026-12-02T08:00:00+07:00'),
    )
    await writeDailyReportDraft(
      {
        reportDate: '2026-12-02',
        yesterdayKeys: ['ERP-8194'],
        yesterdayCustomLines: ['Hỗ trợ QC'],
        todayKeys: ['ERP-8065'],
        todayCustomLines: [],
        blockerText: 'None',
      },
      new Date('2026-12-02T08:05:00+07:00'),
    )

    const oldDraft = await readDailyReportDraft('2026-11-10', new Date('2026-12-02T08:10:00+07:00'))
    const currentDraft = await readDailyReportDraft('2026-12-02', new Date('2026-12-02T08:10:00+07:00'))
    assert.equal(oldDraft, null)
    assert.deepEqual(currentDraft?.yesterdayKeys, ['ERP-8194'])
    assert.deepEqual(currentDraft?.todayKeys, ['ERP-8065'])

    const rawFile = JSON.parse(await fs.readFile(path.join(tempDir, 'daily-report-drafts.json'), 'utf8')) as {
      schemaVersion?: number
      drafts?: Record<string, unknown>
    }
    assert.equal(rawFile.schemaVersion, 1)
    assert.ok(rawFile.drafts?.['2026-12-02'])

    // Backward-compatible read of legacy { version: 1, drafts }
    await fs.writeFile(
      path.join(tempDir, 'daily-report-drafts.json'),
      JSON.stringify({
        version: 1,
        drafts: {
          '2026-12-02': {
            reportDate: '2026-12-02',
            yesterdayKeys: ['ACME-1042'],
            yesterdayCustomLines: [],
            todayKeys: [],
            todayCustomLines: [],
            blockerText: '',
            updatedAt: '2026-12-02T01:00:00.000Z',
          },
        },
      }),
      'utf8',
    )
    const legacyDraft = await readDailyReportDraft('2026-12-02', new Date('2026-12-02T08:10:00+07:00'))
    assert.deepEqual(legacyDraft?.yesterdayKeys, ['ACME-1042'])
  })

  it('auto-picks Start Progress / In Progress transition or returns availableTransitions when missing', async () => {
    let appliedId = ''
    const okResult = await pickAndStartIssue('ERP-8866', undefined, {
      getTransitions: async () => [
        { id: '11', name: 'Start Progress', toName: 'In Progress' },
        { id: '21', name: 'Done', toName: 'Done' },
      ],
      transitionIssue: async (_key, id) => {
        appliedId = id
      },
      getReportIssuesByKeys: async () => [
        jiraIssue({ key: 'ERP-8866', statusName: 'In Progress', statusCategory: 'indeterminate' }),
      ],
    })
    assert.equal(okResult.transitioned, true)
    assert.equal(appliedId, '11')
    assert.equal(okResult.issue?.statusName, 'In Progress')

    const fallbackResult = await pickAndStartIssue('ERP-8867', undefined, {
      getTransitions: async () => [
        { id: '31', name: 'Triage Dev', toName: 'Backlog Review' },
        { id: '41', name: 'Close Issue', toName: 'Closed' },
      ],
      transitionIssue: async () => {
        throw new Error('Should not transition automatically')
      },
    })
    assert.equal(fallbackResult.transitioned, false)
    assert.equal(fallbackResult.availableTransitions.length, 2)
  })
})
