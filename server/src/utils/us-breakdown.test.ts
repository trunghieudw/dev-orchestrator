import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildSubtaskCreateFields,
  extractSubtaskIssueTypes,
  formatJiraCreateError,
  inspectSubtaskCreateFields,
  isTimetrackingScreenError,
  jiraEstimateToSeconds,
  normalizeJiraEstimate,
  pickDefaultSubtaskIssueType,
} from './us-breakdown'

describe('us-breakdown utilities', () => {
  it('normalizes Jira estimate formats accurately', () => {
    assert.equal(normalizeJiraEstimate('2h'), '2h')
    assert.equal(normalizeJiraEstimate('1h 30m'), '1h 30m')
    assert.equal(normalizeJiraEstimate('1h30m'), '1h 30m')
    assert.equal(normalizeJiraEstimate('1.5h'), '1h 30m')
    assert.equal(normalizeJiraEstimate('0.5d'), '4h')
    assert.equal(normalizeJiraEstimate('45m'), '45m')
    assert.equal(normalizeJiraEstimate('3'), '3h')
    assert.equal(normalizeJiraEstimate(2.5), '2h 30m')
    assert.equal(normalizeJiraEstimate(''), null)
    assert.equal(normalizeJiraEstimate('invalid text'), null)
    assert.equal(normalizeJiraEstimate('-2h'), null)
  })

  it('converts Jira estimate strings to seconds', () => {
    assert.equal(jiraEstimateToSeconds('2h'), 7200)
    assert.equal(jiraEstimateToSeconds('1h 30m'), 5400)
    assert.equal(jiraEstimateToSeconds('1d'), 28800)
    assert.equal(jiraEstimateToSeconds('nope'), null)
  })

  it('extracts and picks default Sub-task issue type cleanly', () => {
    const types = extractSubtaskIssueTypes([
      { id: '10001', name: 'Story', subtask: false },
      { id: '10002', name: 'Bug', subtask: false },
      { id: '10004', name: 'Technical Sub-task', subtask: true },
      { id: '10003', name: 'Sub-task', subtask: true },
    ])
    assert.deepEqual(
      types.map((t) => t.id),
      ['10004', '10003'],
    )
    const picked = pickDefaultSubtaskIssueType(types)
    assert.equal(picked?.id, '10003')
    assert.equal(picked?.name, 'Sub-task')
  })

  it('inspects createmeta fields for timetracking and required custom fields', () => {
    const meta = inspectSubtaskCreateFields({
      summary: { required: true, name: 'Summary' },
      timetracking: { required: false, name: 'Time Tracking' },
      components: { required: false, name: 'Component/s', allowedValues: [{ name: 'API' }, { name: 'Web' }] },
      priority: { required: false, name: 'Priority', allowedValues: [{ name: 'High' }, { name: 'Medium' }] },
      customfield_10500: { required: true, name: 'Environment', hasDefaultValue: false },
      customfield_10501: { required: true, name: 'Team', hasDefaultValue: true },
    })
    assert.equal(meta.supportsTimetracking, true)
    assert.deepEqual(meta.availableComponents, ['API', 'Web'])
    assert.deepEqual(meta.availablePriorities, ['High', 'Medium'])
    assert.deepEqual(meta.requiredCustomFields, [{ key: 'customfield_10500', name: 'Environment' }])
  })

  it('builds Jira DC create fields with inherited Components/Priority and Secret Guard redaction', () => {
    const built = buildSubtaskCreateFields({
      projectKey: 'ACME',
      parentKey: 'ACME-1042',
      issueTypeId: '10003',
      item: {
        summary: '[BE] Add validation Bearer super-secret-token-9999',
        description: 'Use password=myRealPassword123 to test',
        originalEstimate: '1.5h',
        assignee: { name: 'alex.le' },
        labels: ['be api', 'sprint 1'],
      },
      inheritedComponents: ['Inventory', 'API'],
      inheritedPriority: 'High',
      includeTimetracking: true,
      runtimeSecrets: ['myRealPassword123'],
    })

    assert.equal(built.normalizedEstimate, '1h 30m')
    assert.equal(built.redactedSummary.includes('super-secret-token-9999'), false)
    assert.equal(String(built.fields.description).includes('myRealPassword123'), false)
    assert.deepEqual(built.fields.project, { key: 'ACME' })
    assert.deepEqual(built.fields.parent, { key: 'ACME-1042' })
    assert.deepEqual(built.fields.issuetype, { id: '10003' })
    assert.deepEqual(built.fields.components, [{ name: 'Inventory' }, { name: 'API' }])
    assert.deepEqual(built.fields.priority, { name: 'High' })
    assert.deepEqual(built.fields.assignee, { name: 'alex.le' })
    assert.deepEqual(built.fields.labels, ['be-api', 'sprint-1'])
    assert.deepEqual(built.fields.timetracking, { originalEstimate: '1h 30m' })
  })

  it('detects timetracking screen error and formats Jira validation errors', () => {
    assert.equal(
      isTimetrackingScreenError({ errors: { timetracking: "Field 'timetracking' cannot be set. It is not on the appropriate screen." } }, ''),
      true,
    )
    assert.equal(isTimetrackingScreenError({ errors: { summary: 'Summary is required' } }, ''), false)
    assert.equal(
      formatJiraCreateError(400, { errorMessages: ['Bad request'], errors: { customfield_101: 'Required field' } }, 'fallback'),
      'Bad request · customfield_101: Required field',
    )
  })
})
