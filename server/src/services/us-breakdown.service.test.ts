import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { getActiveSubmissionsCount } from '../utils/active-submissions'
import { createBulkSubtasks, getSubtaskCreateMeta } from './jira.service'
import { markBreakdownSyncApplied, readBreakdownSyncState, saveBreakdownPromptFile } from './taskpack.service'

describe('US Breakdown service (getSubtaskCreateMeta & createBulkSubtasks)', () => {
  it('resolves Jira DC 9+ split createmeta, inherited fields, and existing subtasks', async () => {
    const meta = await getSubtaskCreateMeta('ACME-1042', {
      getParentIssue: async () => ({
        key: 'ACME-1042',
        fields: {
          summary: '[US] Batch Inventory Receipt',
          project: { key: 'ACME' },
          issuetype: { name: 'Story', subtask: false },
          priority: { name: 'High' },
          components: [{ name: 'Inventory' }, { name: 'API' }],
          subtasks: [
            {
              key: 'ACME-1051',
              fields: {
                summary: '[FE] Existing modal',
                status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
                issuetype: { name: 'Sub-task', subtask: true },
              },
            },
          ],
        },
      }),
      checkCreatePermission: async () => true,
      fetchCreateMetaSplitTypes: async () => [
        { id: '10001', name: 'Story', subtask: false },
        { id: '10003', name: 'Sub-task', subtask: true },
      ],
      fetchCreateMetaSplitFields: async () => ({
        timetracking: { required: false, name: 'Time Tracking' },
        components: { required: false, name: 'Components', allowedValues: [{ name: 'Inventory' }, { name: 'Web' }] },
        priority: { required: false, name: 'Priority', allowedValues: [{ name: 'High' }, { name: 'Medium' }] },
      }),
      buildIssueUrl: (key) => `https://jira.example.com/browse/${key}`,
    })

    assert.equal(meta.canCreate, true)
    assert.equal(meta.defaultIssueTypeId, '10003')
    assert.deepEqual(meta.inheritedComponents, ['Inventory', 'API'])
    assert.equal(meta.inheritedPriority, 'High')
    assert.equal(meta.supportsTimetracking, true)
    assert.equal(meta.existingSubtasks.length, 1)
    assert.equal(meta.existingSubtasks[0]?.key, 'ACME-1051')
    assert.equal(meta.warning, null)
  })

  it('blocks creating subtasks when parent issue is already a Sub-task', async () => {
    const meta = await getSubtaskCreateMeta('ACME-1051', {
      getParentIssue: async () => ({
        key: 'ACME-1051',
        fields: {
          summary: '[FE] Already subtask',
          project: { key: 'ACME' },
          issuetype: { name: 'Sub-task', subtask: true },
        },
      }),
    })
    assert.equal(meta.canCreate, false)
    assert.match(meta.warning ?? '', /vốn đã là Sub-task/)
  })

  it('creates subtasks sequentially with timetracking fallback, partial-failure safety, and mutation recording', async () => {
    const createCalls: Array<Record<string, unknown>> = []
    const estimateCalls: Array<{ key: string; seconds: number }> = []
    const recordedKeys: string[] = []
    const observedActiveCounts: number[] = []
    let seq = 1060

    assert.equal(getActiveSubmissionsCount(), 0)

    const result = await createBulkSubtasks(
      'ACME-1042',
      {
        inheritComponents: true,
        inheritPriority: true,
        items: [
          {
            summary: '[BE] Create receipt endpoint',
            description: 'Auth header: Bearer secret-demo-123456',
            originalEstimate: '3h',
            assignee: { name: 'alex.le' },
          },
          {
            summary: '[FE] Add table validation',
            description: 'UI validation rules',
            originalEstimate: '2h',
          },
          {
            summary: '[DB] Broken item triggering Jira 400',
            description: 'Will fail on Jira',
          },
        ],
      },
      {
        getParentIssue: async () => ({
          key: 'ACME-1042',
          fields: {
            summary: '[US] Batch Inventory Receipt',
            project: { key: 'ACME' },
            issuetype: { name: 'Story', subtask: false },
            priority: { name: 'High' },
            components: [{ name: 'Inventory' }],
            subtasks: [],
          },
        }),
        checkCreatePermission: async () => true,
        fetchCreateMetaSplitTypes: async () => [{ id: '10003', name: 'Sub-task', subtask: true }],
        fetchCreateMetaSplitFields: async () => ({
          timetracking: { required: false, name: 'Time Tracking' },
        }),
        runtimeSecrets: () => [],
        buildIssueUrl: (key) => `https://jira.example.com/browse/${key}`,
        recordMutation: (key) => {
          recordedKeys.push(key)
        },
        setEstimate: async (key, seconds) => {
          estimateCalls.push({ key, seconds })
          return `${Math.round(seconds / 3600)}h`
        },
        createIssue: async (fields) => {
          observedActiveCounts.push(getActiveSubmissionsCount())
          createCalls.push(fields)
          if (String(fields.summary).includes('Broken item')) {
            return { status: 400, data: { errors: { customfield_999: 'Custom field required' } } }
          }
          // First call with timetracking fails with screen error -> triggers automatic retry without timetracking
          if (fields.timetracking) {
            return {
              status: 400,
              data: { errors: { timetracking: "Field 'timetracking' cannot be set. It is not on the appropriate screen." } },
            }
          }
          const key = `ACME-${seq++}`
          return { status: 201, data: { key } }
        },
      },
    )

    assert.equal(result.total, 3)
    assert.equal(result.createdCount, 2)
    assert.equal(result.failedCount, 1)
    assert.equal(result.results[0]?.ok, true)
    assert.equal(result.results[0]?.key, 'ACME-1060')
    assert.equal(result.results[0]?.estimateApplied, '3h')
    assert.equal(result.results[1]?.ok, true)
    assert.equal(result.results[1]?.key, 'ACME-1061')
    assert.equal(result.results[1]?.estimateApplied, '2h')
    assert.equal(result.results[2]?.ok, false)
    assert.match(result.results[2]?.error ?? '', /customfield_999/)

    // Secret guard redacted the bearer token before sending to Jira
    assert.equal(String(createCalls[0]?.description).includes('secret-demo-123456'), false)
    // Fallback applied estimates via PUT after creation
    assert.deepEqual(estimateCalls, [
      { key: 'ACME-1060', seconds: 10800 },
      { key: 'ACME-1061', seconds: 7200 },
    ])
    // Recorded created keys + parent US mutation & held activeSubmissions lock during creation (ADR-003)
    assert.deepEqual(recordedKeys, ['ACME-1060', 'ACME-1061', 'ACME-1042'])
    assert.ok(observedActiveCounts.length >= 3)
    assert.equal(observedActiveCounts.every((count) => count >= 1), true)
    assert.equal(getActiveSubmissionsCount(), 0)
  })

  it('saves US-keyed breakdown-prompt.md, reads breakdown-subtasks.json, and tracks applied contentHash idempotently', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-breakdown-prompt-'))
    try {
      const res = await saveBreakdownPromptFile(
        {
          folderKey: 'ACME-1040',
          issueKey: 'ACME-1042',
          promptMarkdown: '# Breakdown ACME-1042\nToken: Bearer secret-prompt-token-888',
        },
        { tasksRootOverride: tmpRoot },
      )
      assert.equal(res.ok, true)
      assert.equal(res.secretsRedacted, true)
      assert.match(res.promptPath, /ACME-1042-breakdown-prompt\.md$/)
      assert.match(res.resultPath, /ACME-1042-breakdown-subtasks\.json$/)
      assert.match(res.agentCommand, /ACME-1042-breakdown-prompt\.md/)
      assert.match(res.agentCommand, /ACME-1042-breakdown-subtasks\.json/)

      const content = await fs.readFile(res.promptPath, 'utf8')
      assert.equal(content.includes('secret-prompt-token-888'), false)
      assert.match(content, /# Breakdown ACME-1042/)

      // Before AI Agent writes result JSON
      const before = readBreakdownSyncState(
        { folderKey: 'ACME-1040', issueKey: 'ACME-1042' },
        { tasksRootOverride: tmpRoot },
      )
      assert.equal(before.promptExists, true)
      assert.equal(before.exists, false)
      assert.equal(before.alreadyApplied, false)

      // Simulate AI Agent writing breakdown JSON into .ai/tasks/ACME-1040/ACME-1042-breakdown-subtasks.json
      const agentJson = JSON.stringify({
        parentKey: 'ACME-1042',
        subtasks: [{ scope: 'BE', summary: '[BE] Add receipt endpoint', originalEstimate: '3h' }],
      })
      await fs.writeFile(res.resultPath, agentJson, 'utf8')

      const detected = readBreakdownSyncState(
        { folderKey: 'ACME-1040', issueKey: 'ACME-1042' },
        { tasksRootOverride: tmpRoot },
      )
      assert.equal(detected.exists, true)
      assert.equal(detected.rawText, agentJson)
      assert.ok(detected.contentHash && detected.contentHash.length === 64)
      assert.equal(detected.alreadyApplied, false)

      // Mark applied after Jira creation -> prevents auto-recreating duplicates on next poll
      await markBreakdownSyncApplied(
        {
          folderKey: 'ACME-1040',
          issueKey: 'ACME-1042',
          contentHash: detected.contentHash!,
          createdKeys: ['ACME-1060'],
        },
        { tasksRootOverride: tmpRoot },
      )

      const afterApplied = readBreakdownSyncState(
        { folderKey: 'ACME-1040', issueKey: 'ACME-1042' },
        { tasksRootOverride: tmpRoot },
      )
      assert.equal(afterApplied.alreadyApplied, true)
      assert.deepEqual(afterApplied.appliedKeys, ['ACME-1060'])
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('allows getSubtaskCreateMeta and createBulkSubtasks for Task parent while still blocking Sub-task parent', async () => {
    const taskMeta = await getSubtaskCreateMeta('ACME-1044', {
      getParentIssue: async () => ({
        key: 'ACME-1044',
        fields: {
          summary: 'Implement audit log Task',
          project: { key: 'ACME' },
          issuetype: { name: 'Task', subtask: false },
          components: [{ name: 'API' }],
          priority: { name: 'Medium' },
          subtasks: [],
        },
      }),
      getDailyTargetHours: async () => 9,
      checkCreatePermission: async () => true,
      fetchCreateMetaSplitTypes: async () => [{ id: '10003', name: 'Sub-task', subtask: true }],
      fetchCreateMetaSplitFields: async () => ({ summary: { required: true } }),
    })
    assert.equal(taskMeta.canCreate, true)
    assert.equal(taskMeta.parentIssueType, 'Task')
    assert.equal(taskMeta.defaultIssueTypeId, '10003')

    const subtaskParentMeta = await getSubtaskCreateMeta('ACME-1051', {
      getParentIssue: async () => ({
        key: 'ACME-1051',
        fields: {
          summary: 'Existing sub-task',
          project: { key: 'ACME' },
          issuetype: { name: 'Sub-task', subtask: true },
          subtasks: [],
        },
      }),
      getDailyTargetHours: async () => 9,
    })
    assert.equal(subtaskParentMeta.canCreate, false)
    assert.match(subtaskParentMeta.warning ?? '', /Sub-task lồng bên trong Sub-task/)

    const bulk = await createBulkSubtasks(
      'ACME-1044',
      { items: [{ summary: '[BE] Task child subtask', originalEstimate: '2h' }] },
      {
        getParentIssue: async () => ({
          key: 'ACME-1044',
          fields: {
            summary: 'Implement audit log Task',
            project: { key: 'ACME' },
            issuetype: { name: 'Task', subtask: false },
            subtasks: [],
          },
        }),
        getDailyTargetHours: async () => 9,
        checkCreatePermission: async () => true,
        fetchCreateMetaSplitTypes: async () => [{ id: '10003', name: 'Sub-task', subtask: true }],
        fetchCreateMetaSplitFields: async () => ({ summary: { required: true } }),
        createIssue: async () => ({ status: 201, data: { key: 'ACME-1071' } }),
        recordMutation: () => {},
        buildIssueUrl: (k) => `https://jira.example.com/browse/${k}`,
      },
    )
    assert.equal(bulk.createdCount, 1)
    assert.equal(bulk.results[0]?.key, 'ACME-1071')
  })
})
