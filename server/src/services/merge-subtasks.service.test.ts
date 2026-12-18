import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { getActiveSubmissionsCount } from '../utils/active-submissions'
import { executeMergeExistingSubtasks, previewMergeExistingSubtasks } from './jira.service'

describe('merge existing Sub-tasks service', () => {
  it('previews selected Sub-tasks, recommends target with worklog, and sums estimates', async () => {
    const preview = await previewMergeExistingSubtasks('ACME-1042', ['ACME-1051', 'ACME-1052'], {
      buildIssueUrl: (key) => `https://jira.example.com/browse/${key}`,
      runtimeSecrets: () => [],
      fetchIssuePermissions: async () => ({ canEdit: true, canTransition: true }),
      fetchTransitions: async () => [
        { id: '31', name: 'Done', toName: 'Done', toCategory: 'done' },
        { id: '41', name: 'Cancel', toName: 'Cancelled', toCategory: 'done' },
      ],
      fetchIssueDetail: async (key) => {
        if (key === 'ACME-1051') {
          return {
            key: 'ACME-1051',
            fields: {
              summary: '[BE] Validate batch',
              description: 'Check batch duplicate',
              status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
              issuetype: { name: 'Sub-task', subtask: true },
              priority: { name: 'High' },
              parent: { key: 'ACME-1042' },
              components: [{ name: 'API' }],
              labels: ['be'],
              timetracking: { originalEstimate: '2h', originalEstimateSeconds: 7200, timeSpentSeconds: 3600 },
              worklog: { total: 1 },
              attachment: [],
            },
          }
        }
        return {
          key: 'ACME-1052',
          fields: {
            summary: '[BE] Save lot history',
            description: 'Persist audit log',
            status: { name: 'To Do', statusCategory: { key: 'new' } },
            issuetype: { name: 'Sub-task', subtask: true },
            priority: { name: 'Medium' },
            parent: { key: 'ACME-1042' },
            components: [{ name: 'Inventory' }],
            labels: ['audit'],
            timetracking: { originalEstimate: '1h 30m', originalEstimateSeconds: 5400, timeSpentSeconds: 0 },
            worklog: { total: 0 },
            attachment: [{ id: 1, filename: 'spec.png' }],
          },
        }
      },
    })

    assert.equal(preview.defaultTargetKey, 'ACME-1051')
    assert.equal(preview.totalOriginalEstimate, '3h 30m')
    assert.deepEqual(preview.combinedComponents, ['API', 'Inventory'])
    assert.deepEqual(preview.combinedLabels, ['be', 'audit'])
    assert.equal(preview.sources[0]?.suggestedCloseTransitionId, '41')
    assert.equal(preview.warnings.length, 2)
  })

  it('merges into an existing target with timetracking fallback, closes sources, comments, links, and holds activeSubmissions lock', async () => {
    const updateCalls: Array<{ key: string; fields: Record<string, unknown> }> = []
    const estimateCalls: Array<{ key: string; seconds: number }> = []
    const transitions: Array<{ key: string; id: string }> = []
    const comments: Array<{ key: string; body: string }> = []
    const links: Array<{ from: string; to: string }> = []
    const recorded: string[] = []
    const activeSnapshots: number[] = []

    const result = await executeMergeExistingSubtasks(
      'ACME-1042',
      {
        targetMode: 'existing',
        targetKey: 'ACME-1051',
        sourceKeys: ['ACME-1052'],
        mergedSummary: '[BE] Validate & save lot history',
        mergedDescription: 'Merged body Bearer secret-token-9999',
        mergedOriginalEstimate: '3h 30m',
        components: ['API', 'Inventory'],
        priority: 'High',
        closeSources: true,
        addCommentToSources: true,
        linkSources: true,
      },
      {
        buildIssueUrl: (key) => `https://jira.example.com/browse/${key}`,
        runtimeSecrets: () => [],
        recordMutation: (key) => {
          recorded.push(key)
        },
        updateIssue: async (key, fields) => {
          activeSnapshots.push(getActiveSubmissionsCount())
          updateCalls.push({ key, fields })
          if (fields.timetracking) {
            return {
              status: 400,
              data: { errors: { timetracking: "Field 'timetracking' cannot be set. It is not on the appropriate screen." } },
            }
          }
          return { status: 204, data: null }
        },
        setEstimate: async (key, seconds) => {
          estimateCalls.push({ key, seconds })
          return '3h 30m'
        },
        fetchTransitions: async () => [
          { id: '31', name: 'Done', toName: 'Done', toCategory: 'done' },
          { id: '41', name: 'Cancel', toName: 'Cancelled', toCategory: 'done' },
        ],
        transitionIssue: async (key, id) => {
          transitions.push({ key, id })
        },
        addComment: async (key, body) => {
          comments.push({ key, body })
        },
        linkIssues: async (from, to) => {
          links.push({ from, to })
        },
      },
    )

    assert.equal(result.ok, true)
    assert.equal(result.targetKey, 'ACME-1051')
    assert.equal(result.updatedTarget, true)
    assert.equal(result.estimateApplied, '3h 30m')
    assert.equal(updateCalls.length, 2)
    assert.equal(String(updateCalls[1]?.fields.description).includes('secret-token-9999'), false)
    assert.deepEqual(estimateCalls, [{ key: 'ACME-1051', seconds: 12600 }])
    assert.deepEqual(transitions, [{ key: 'ACME-1052', id: '41' }])
    assert.equal(comments.length, 1)
    assert.match(comments[0]!.body, /ACME-1051/)
    assert.deepEqual(links, [{ from: 'ACME-1052', to: 'ACME-1051' }])
    assert.equal(result.sourceResults[0]?.transitioned, true)
    assert.equal(result.sourceResults[0]?.targetStatusName, 'Cancelled')
    assert.equal(activeSnapshots.every((n) => n >= 1), true)
    assert.equal(getActiveSubmissionsCount(), 0)
    assert.deepEqual(recorded, ['ACME-1051', 'ACME-1052', 'ACME-1042'])
  })

  it('preserves remainingEstimate when existing target already has worklogs and warns on 1-day limit overflow', async () => {
    const preview = await previewMergeExistingSubtasks('ACME-1042', ['ACME-1051', 'ACME-1052'], {
      getDailyTargetHours: async () => 9,
      fetchIssuePermissions: async () => ({ canEdit: true, canTransition: true }),
      fetchTransitions: async () => [{ id: '41', name: 'Cancel', toName: 'Cancelled', toCategory: 'done' }],
      fetchIssueDetail: async (key) => ({
        key,
        fields: {
          summary: key === 'ACME-1051' ? '[BE] Part A' : '[BE] Part B',
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          issuetype: { name: 'Sub-task', subtask: true },
          parent: { key: 'ACME-1042' },
          timetracking:
            key === 'ACME-1051'
              ? { originalEstimate: '6h', originalEstimateSeconds: 6 * 3600, remainingEstimate: '4h', timeSpentSeconds: 7200 }
              : { originalEstimate: '4h', originalEstimateSeconds: 4 * 3600, remainingEstimate: '4h', timeSpentSeconds: 0 },
          worklog: { total: key === 'ACME-1051' ? 1 : 0 },
          attachment: [],
        },
      }),
    })

    assert.equal(preview.dailyTargetHours, 9)
    assert.equal(preview.exceedsOneDayLimit, true)
    assert.equal(preview.warnings.some((w) => w.includes('9h') && w.includes('2 Sub-task')), true)

    const updatedFieldsList: Array<Record<string, unknown>> = []
    const res = await executeMergeExistingSubtasks(
      'ACME-1042',
      {
        targetMode: 'existing',
        targetKey: 'ACME-1051',
        sourceKeys: ['ACME-1052'],
        mergedSummary: '[BE] Part A & Part B',
        mergedDescription: 'Combined',
        mergedOriginalEstimate: '10h',
        closeSources: true,
        addCommentToSources: true,
        linkSources: false,
      },
      {
        fetchIssueDetail: async () => ({
          key: 'ACME-1051',
          fields: {
            timetracking: { originalEstimate: '6h', remainingEstimate: '4h', timeSpentSeconds: 7200 },
            worklog: { total: 1 },
          },
        }),
        updateIssue: async (_key, fields) => {
          updatedFieldsList.push(fields)
          return { status: 204, data: null }
        },
        fetchTransitions: async () => [{ id: '41', name: 'Cancel', toName: 'Cancelled', toCategory: 'done' }],
        transitionIssue: async () => undefined,
        addComment: async () => undefined,
      },
    )

    assert.equal(res.ok, true)
    assert.deepEqual(updatedFieldsList[0]?.timetracking, {
      originalEstimate: '10h',
      remainingEstimate: '4h',
    })
  })

  it('continues closing sources when issue linking fails (HTTP 404/400) and supports partial transition failure', async () => {
    const recorded: string[] = []
    const transitioned: string[] = []

    const res = await executeMergeExistingSubtasks(
      'ACME-1042',
      {
        targetMode: 'existing',
        targetKey: 'ACME-1051',
        sourceKeys: ['ACME-1052', 'ACME-1053'],
        mergedSummary: '[BE] Consolidated',
        mergedDescription: 'Details',
        mergedOriginalEstimate: '4h',
        closeSources: true,
        addCommentToSources: true,
        linkSources: true,
      },
      {
        recordMutation: (key) => {
          recorded.push(key)
        },
        updateIssue: async () => ({ status: 204, data: null }),
        fetchTransitions: async () => [{ id: '41', name: 'Cancel', toName: 'Cancelled', toCategory: 'done' }],
        transitionIssue: async (key) => {
          if (key === 'ACME-1053') {
            throw new Error('Field resolution is required on transition')
          }
          transitioned.push(key)
        },
        addComment: async () => undefined,
        linkIssues: async () => {
          throw new Error('HTTP 404: Issue linking disabled or type Relates missing')
        },
      },
    )

    // ACME-1052 closed despite link error; ACME-1053 failed transition without aborting ACME-1052
    assert.equal(res.ok, false)
    assert.equal(res.updatedTarget, true)
    assert.deepEqual(transitioned, ['ACME-1052'])

    const r52 = res.sourceResults.find((r) => r.key === 'ACME-1052')
    const r53 = res.sourceResults.find((r) => r.key === 'ACME-1053')
    assert.equal(r52?.transitioned, true)
    assert.equal(r52?.linked, false)
    assert.equal(r52?.error, null)
    assert.match(r52?.warning ?? '', /Issue linking disabled/)

    assert.equal(r53?.transitioned, false)
    assert.equal(r53?.commented, true)
    assert.match(r53?.error ?? '', /resolution is required/)
    assert.ok(res.warnings.length >= 2)
    assert.deepEqual(recorded, ['ACME-1051', 'ACME-1052', 'ACME-1053', 'ACME-1042'])
  })

  it('creates a brand-new Target Sub-task when targetMode=new and aborts closing sources if target creation fails', async () => {
    const transitionedOnFail: string[] = []
    await assert.rejects(
      () =>
        executeMergeExistingSubtasks(
          'ACME-1042',
          {
            targetMode: 'new',
            sourceKeys: ['ACME-1051', 'ACME-1052'],
            mergedSummary: '[BE] Merged target',
            mergedDescription: 'Details',
          },
          {
            getParentIssue: async () => ({
              key: 'ACME-1042',
              fields: { summary: 'US', project: { key: 'ACME' }, issuetype: { name: 'Story', subtask: false } },
            }),
            checkCreatePermission: async () => true,
            fetchCreateMetaSplitTypes: async () => [{ id: '10003', name: 'Sub-task', subtask: true }],
            fetchCreateMetaSplitFields: async () => ({}),
            createIssue: async () => ({ status: 400, data: { errorMessages: ['Project locked'] } }),
            transitionIssue: async (k) => {
              transitionedOnFail.push(k)
            },
          },
        ),
      /Project locked/,
    )
    assert.deepEqual(transitionedOnFail, [])

    const transitionedOnSuccess: string[] = []
    const okRes = await executeMergeExistingSubtasks(
      'ACME-1042',
      {
        targetMode: 'new',
        sourceKeys: ['ACME-1051', 'ACME-1052'],
        mergedSummary: '[BE] Consolidated batch API',
        mergedDescription: 'Merged specs',
        mergedOriginalEstimate: '5h',
        closeSources: true,
        addCommentToSources: true,
        linkSources: false,
      },
      {
        getParentIssue: async () => ({
          key: 'ACME-1042',
          fields: {
            summary: 'US',
            project: { key: 'ACME' },
            issuetype: { name: 'Story', subtask: false },
            priority: { name: 'High' },
            components: [{ name: 'API' }],
          },
        }),
        checkCreatePermission: async () => true,
        fetchCreateMetaSplitTypes: async () => [{ id: '10003', name: 'Sub-task', subtask: true }],
        fetchCreateMetaSplitFields: async () => ({ timetracking: { required: false, name: 'Time Tracking' } }),
        createIssue: async () => ({ status: 201, data: { key: 'ACME-1070' } }),
        buildIssueUrl: (k) => `https://jira.example.com/browse/${k}`,
        fetchTransitions: async () => [{ id: '41', name: 'Cancel', toName: 'Cancelled', toCategory: 'done' }],
        transitionIssue: async (k) => {
          transitionedOnSuccess.push(k)
        },
        addComment: async () => undefined,
      },
    )

    assert.equal(okRes.targetCreated, true)
    assert.equal(okRes.targetKey, 'ACME-1070')
    assert.equal(okRes.estimateApplied, '5h')
    assert.deepEqual(transitionedOnSuccess, ['ACME-1051', 'ACME-1052'])
  })
})
