import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { reloadConfig } from '../config'
import { getActiveSubmissionsCount } from '../utils/active-submissions'
import { createDefaultWorkflowPolicy } from '../utils/workflow-policy'
import {
  createFollowupRootCauseTicket,
  inspectThreeWayBackport,
  savePostMortemToPlaybook,
} from './hotfix.service'

function gitSync(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  }).trim()
}

describe('hotfix.service (DO-075, DO-076)', () => {
  const tempDirs: string[] = []
  const prevHome = process.env.DEV_ORCHESTRATOR_HOME

  afterEach(() => {
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome
    reloadConfig({ homeDir: prevHome, overrideEnv: true, migrateLegacy: false })
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('inspectThreeWayBackport detects direct merge (ancestor), cherry-pick by issueKey, and missing branches in a real temp Git repo', async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix-backport-'))
    tempDirs.push(repoDir)

    gitSync(repoDir, ['init', '-b', 'production'])
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'v1\n', 'utf8')
    gitSync(repoDir, ['add', '.'])
    gitSync(repoDir, ['commit', '-m', 'chore: initial prod'])

    // Branch staging and develop from initial prod
    gitSync(repoDir, ['branch', 'staging'])
    gitSync(repoDir, ['branch', 'develop'])

    // Commit hotfix on production
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'v1-hotfix\n', 'utf8')
    gitSync(repoDir, ['add', '.'])
    gitSync(repoDir, ['commit', '-m', 'fix(ACME-1099): emergency null guard'])
    const hotfixSha = gitSync(repoDir, ['rev-parse', 'HEAD'])

    // Cherry-pick onto diverged staging (guaranteed different parent & SHA, same ACME-1099 message!)
    gitSync(repoDir, ['checkout', 'staging'])
    fs.writeFileSync(path.join(repoDir, 'staging-only.txt'), 'stg\n', 'utf8')
    gitSync(repoDir, ['add', '.'])
    gitSync(repoDir, ['commit', '-m', 'chore: staging diverged commit'])
    gitSync(repoDir, ['cherry-pick', hotfixSha])
    // Leave develop WITHOUT the hotfix commit!
    gitSync(repoDir, ['checkout', 'production'])

    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }
    const inspected = await inspectThreeWayBackport(
      {
        repoPath: repoDir,
        commitHash: hotfixSha,
        issueKey: 'ACME-1099',
      },
      {
        readPolicy: () => policy,
        resolveGitLabRuntimeFn: () => ({
          configured: false,
          baseUrl: '',
          pat: '',
          allowSelfSignedSsl: true,
          host: null,
        }),
      },
    )

    assert.equal(inspected.complete3Way, false)
    const prod = inspected.branches.find((b) => b.key === 'production')
    const stg = inspected.branches.find((b) => b.key === 'staging')
    const dev = inspected.branches.find((b) => b.key === 'develop')

    assert.equal(prod?.merged, true)
    assert.equal(prod?.detectionMethod, 'ancestor')
    assert.equal(stg?.merged, true)
    assert.equal(stg?.detectionMethod, 'cherry_pick_key')
    assert.equal(dev?.merged, false)
    assert.equal(dev?.detectionMethod, 'none')
  })

  it('createFollowupRootCauseTicket wraps withActiveSubmission, redacts secrets, calls recordLocalMutation and handles Partial Success on link failure', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix-followup-'))
    tempDirs.push(tmpHome)
    fs.mkdirSync(path.join(tmpHome, 'data'), { recursive: true })
    fs.writeFileSync(path.join(tmpHome, '.env'), 'PORT=3456\nALLOW_SELF_SIGNED_SSL=true\n', 'utf8')
    fs.writeFileSync(
      path.join(tmpHome, 'workspace.config.json'),
      JSON.stringify({
        schemaVersion: 2,
        jiraBaseUrl: 'https://jira.example.com',
        confluenceBaseUrl: 'https://confluence.example.com',
        aiTasksRoot: path.join(tmpHome, '.ai', 'tasks'),
        defaultBaseBranch: 'origin/staging',
        repos: [{ id: 'be', name: 'acme-core-api', path: path.join(tmpHome, 'be'), matchKeywords: ['[BE]'] }],
      }),
      'utf8',
    )
    process.env.DEV_ORCHESTRATOR_HOME = tmpHome
    reloadConfig({ homeDir: tmpHome, overrideEnv: true, migrateLegacy: false })

    let activeDuringCreate = 0
    let sentSummary = ''
    let sentDescription = ''
    const mutations: string[] = []
    let invalidated = 0

    const res = await createFollowupRootCauseTicket(
      {
        hotfixIssueKey: 'ACME-1099',
        summary: 'Root cause for ACME-1099 glpat-test00000000000',
        description: 'Investigate lock contention with Bearer secret-token-8888',
        linkToHotfix: true,
      },
      {
        getJiraBaseUrl: () => 'https://jira.example.com',
        createJiraIssueFn: async (fields) => {
          activeDuringCreate = getActiveSubmissionsCount()
          sentSummary = String(fields.summary ?? '')
          sentDescription = String(fields.description ?? '')
          return { status: 201, data: { key: 'ACME-1120' } }
        },
        linkJiraIssuesFn: async () => {
          throw new Error('Missing LINK_ISSUES permission')
        },
        recordMutation: (key) => mutations.push(key),
        invalidateCache: () => {
          invalidated += 1
        },
        runtimeSecrets: () => [],
      },
    )

    assert.equal(getActiveSubmissionsCount(), 0)
    assert.equal(activeDuringCreate >= 1, true)
    assert.equal(res.ok, true)
    assert.equal(res.partialSuccess, true)
    assert.equal(res.createdKey, 'ACME-1120')
    assert.equal(res.linked, false)
    assert.match(res.linkWarning ?? '', /LINK_ISSUES/)
    assert.equal(sentSummary.includes('glpat-test00000000000'), false)
    assert.equal(sentDescription.includes('secret-token-8888'), false)
    assert.equal(mutations.includes('ACME-1099'), true)
    assert.equal(mutations.includes('ACME-1120'), true)
    assert.equal(invalidated, 1)
  })

  it('savePostMortemToPlaybook writes a redacted playbook note with 1-way markdown export', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hotfix-pm-'))
    tempDirs.push(tmpHome)
    fs.mkdirSync(path.join(tmpHome, 'data'), { recursive: true })
    fs.writeFileSync(path.join(tmpHome, '.env'), 'PORT=3456\nALLOW_SELF_SIGNED_SSL=true\n', 'utf8')
    fs.writeFileSync(
      path.join(tmpHome, 'workspace.config.json'),
      JSON.stringify({
        schemaVersion: 2,
        jiraBaseUrl: 'https://jira.example.com',
        confluenceBaseUrl: 'https://confluence.example.com',
        aiTasksRoot: path.join(tmpHome, '.ai', 'tasks'),
        defaultBaseBranch: 'origin/staging',
        repos: [{ id: 'be', name: 'acme-core-api', path: path.join(tmpHome, 'be'), matchKeywords: ['[BE]'] }],
      }),
      'utf8',
    )
    process.env.DEV_ORCHESTRATOR_HOME = tmpHome
    reloadConfig({ homeDir: tmpHome, overrideEnv: true, migrateLegacy: false })

    const res = await savePostMortemToPlaybook(
      {
        hotfixIssueKey: 'ACME-1099',
        summary: 'Emergency checkout null guard',
        hotfixMeta: {
          reason: 'Missing null guard glpat-test00000000000',
          impact: 'PROD checkout errors',
          linkedBug: 'ACME-1098',
          expeditedReason: 'Blocking sales',
        },
        followupIssueKey: 'ACME-1120',
      },
      {
        getManifest: () => null,
        runtimeSecrets: () => [],
      },
    )

    assert.equal(res.ok, true)
    assert.ok(res.noteId)
    assert.ok(res.mdRelativePath && res.mdRelativePath.includes('playbook'))
    assert.equal(res.markdown.includes('glpat-test00000000000'), false)
    const exportedFile = path.join(tmpHome, 'data', 'notes', res.mdRelativePath!)
    assert.equal(fs.existsSync(exportedFile), true)
    const exportedContent = fs.readFileSync(exportedFile, 'utf8')
    assert.equal(exportedContent.includes('glpat-test00000000000'), false)
    assert.match(exportedContent, /ACME-1120/)
  })
})
