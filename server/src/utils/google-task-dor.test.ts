import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { evaluateGoogleTaskDoR } from './google-task-dor'

describe('google-task-dor 4-field gate (DO-027)', () => {
  it('passes 4/4 when dedicated dorFields are populated with a valid agentMode', () => {
    const res = evaluateGoogleTaskDoR({
      taskId: 'ACME-001',
      title: 'Optimize local cache',
      status: 'Ready',
      dorFields: {
        objectiveAndNonScope: 'Goal: Fast lookup. Non-Scope: No cloud DB.',
        targetFilesOrModules: 'server/src/cache.ts',
        acceptanceCriteriaAndEdgeCases: 'Lookup < 5ms; empty map safe.',
        agentMode: 'auto-safe',
      },
    })
    assert.equal(res.dorPassed, true)
    assert.equal(res.passedCount, 4)
    assert.deepEqual(res.missingFields, [])
    assert.equal(res.extracted.agentMode, 'auto-safe')
  })

  it('falls back to explicit tags in acNotes and headings in docSectionMarkdown', () => {
    const res = evaluateGoogleTaskDoR(
      {
        taskId: 'ACME-002',
        title: 'Filter tags',
        status: 'Ready',
        acNotes: '[Goal] Multi-tag filter\n[Non-Scope] No external sync\n[Mode] supervised-strict',
      },
      `## ACME-002\n\n### Target Files\nclient/src/Filter.tsx\n\n### Acceptance Criteria\n- Handles 0 tags cleanly`,
    )
    assert.equal(res.dorPassed, true)
    assert.equal(res.extracted.agentMode, 'supervised-strict')
    assert.match(res.extracted.targetFilesOrModules, /Filter\.tsx/)
  })

  it('reports exact missing fields and rejects blank agentMode or Non-Goal tasks', () => {
    const missingTwo = evaluateGoogleTaskDoR({
      taskId: 'ACME-003',
      title: 'Incomplete spec',
      status: 'Ready',
      acNotes: '[Goal] Alert on drift\n[Non-Scope] No auto-fix',
      dorFields: { agentMode: '' },
    })
    assert.equal(missingTwo.dorPassed, false)
    assert.deepEqual(missingTwo.missingFields, [
      'targetFilesOrModules',
      'acceptanceCriteriaAndEdgeCases',
      'agentMode',
    ])

    const nonGoal = evaluateGoogleTaskDoR({
      taskId: 'ACME-009',
      title: 'Chat bot',
      status: "Won't Do",
      dorFields: {
        objectiveAndNonScope: 'Goal / Non-Scope',
        targetFilesOrModules: 'src/a.ts',
        acceptanceCriteriaAndEdgeCases: 'AC',
        agentMode: 'Non-Goal',
      },
    })
    assert.equal(nonGoal.isNonGoal, true)
    assert.equal(nonGoal.dorPassed, false)
    assert.ok(nonGoal.missingFields.includes('agentMode'))
  })
})
