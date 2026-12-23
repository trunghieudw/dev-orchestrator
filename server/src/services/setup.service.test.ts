import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { resetConfigCacheForTests } from '../config'
import {
  getSetupStatus,
  maskSecret,
  saveGitLabSetup,
  saveReposRuntime,
  saveSetup,
  setSetupRootForTests,
  testConfluenceSetup,
  testGitLabSetup,
  testJiraSetup,
  upsertEnvText,
} from './setup.service'
import { detectRepoRuntime } from './repo-runtime.service'

const WORKSPACE_SAMPLE = {
  jiraBaseUrl: 'https://jira.example.local',
  confluenceBaseUrl: 'https://confluence.example.local',
  aiTasksRoot: '/tmp/workspace/.ai/tasks',
  defaultBaseBranch: 'origin/staging',
  repos: [
    {
      id: 'be',
      name: 'sample-be',
      path: '/tmp/workspace/sample-be',
      matchKeywords: ['[BE]'],
    },
  ],
}

describe('setup.service', () => {
  const savedEnv = {
    DEV_ORCHESTRATOR_HOME: process.env.DEV_ORCHESTRATOR_HOME,
    JIRA_PAT: process.env.JIRA_PAT,
    CONFLUENCE_PAT: process.env.CONFLUENCE_PAT,
    GITLAB_PAT: process.env.GITLAB_PAT,
    GITLAB_BASE_URL: process.env.GITLAB_BASE_URL,
    ALLOW_SELF_SIGNED_SSL: process.env.ALLOW_SELF_SIGNED_SSL,
  }
  const tempDirs: string[] = []

  afterEach(async () => {
    setSetupRootForTests(null)
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    resetConfigCacheForTests()
    await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
  })

  it('upsertEnvText preserves comments, unrelated keys, and updates or appends target keys', () => {
    const original = ['# Local configuration', 'PORT=3456', 'JIRA_PAT=', 'CUSTOM_FLAG=keep_me', ''].join('\r\n')
    const updated = upsertEnvText(original, {
      JIRA_PAT: 'pat-secret-9999',
      CONFLUENCE_PAT: 'conf secret #1',
      ALLOW_SELF_SIGNED_SSL: 'true',
    })

    assert.equal(updated.includes('\r\n'), true)
    assert.equal(updated.includes('# Local configuration'), true)
    assert.equal(updated.includes('PORT=3456'), true)
    assert.equal(updated.includes('CUSTOM_FLAG=keep_me'), true)
    assert.equal(updated.includes('JIRA_PAT=pat-secret-9999'), true)
    assert.equal(updated.includes('CONFLUENCE_PAT="conf secret #1"'), true)
    assert.equal(updated.includes('ALLOW_SELF_SIGNED_SSL=true'), true)
  })

  it('maskSecret masks tokens safely without leaking raw secret', () => {
    assert.equal(maskSecret(''), null)
    assert.equal(maskSecret('abc'), '••••')
    assert.equal(maskSecret('abcd1234xyz9'), '••••xyz9')
  })

  it('reports needsOnboarding based on JIRA_PAT and hot-reloads config cleanly on saveSetup', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-service-'))
    tempDirs.push(dir)
    setSetupRootForTests(dir)

    await fs.writeFile(path.join(dir, '.env'), 'PORT=3456\nJIRA_PAT=\nCONFLUENCE_PAT=\nALLOW_SELF_SIGNED_SSL=true\n', 'utf8')
    await fs.writeFile(path.join(dir, 'workspace.config.json'), JSON.stringify(WORKSPACE_SAMPLE, null, 2), 'utf8')

    process.env.JIRA_PAT = ''
    process.env.CONFLUENCE_PAT = ''
    process.env.ALLOW_SELF_SIGNED_SSL = 'true'

    const initial = await getSetupStatus()
    assert.equal(initial.needsOnboarding, true)
    assert.equal(initial.onboardingCompleted, false)
    assert.equal(initial.hasJiraPat, false)
    assert.equal(initial.maskedJiraPat, null)

    const saved = await saveSetup({
      jiraBaseUrl: 'https://jira.updated.local/',
      jiraPat: 'test_jira_token_5678',
      confluenceBaseUrl: 'https://confluence.updated.local/',
      confluencePat: 'test_conf_token_4321',
      allowSelfSignedSsl: false,
    })

    assert.equal(saved.needsOnboarding, false)
    assert.equal(saved.onboardingCompleted, true)
    assert.equal(saved.hasJiraPat, true)
    assert.equal(saved.maskedJiraPat, '••••5678')
    assert.equal(saved.hasConfluencePat, true)
    assert.equal(saved.maskedConfluencePat, '••••4321')
    assert.equal(saved.allowSelfSignedSsl, false)
    assert.equal(saved.jiraBaseUrl, 'https://jira.updated.local')

    const persistedEnv = await fs.readFile(path.join(dir, '.env'), 'utf8')
    assert.equal(persistedEnv.includes('PORT=3456'), true)
    assert.equal(persistedEnv.includes('JIRA_PAT=test_jira_token_5678'), true)
    assert.equal(persistedEnv.includes('ALLOW_SELF_SIGNED_SSL=false'), true)

    // Saving again without supplying jiraPat keeps the previously saved PAT
    const secondSave = await saveSetup({
      jiraBaseUrl: 'https://jira.updated.local',
      jiraPat: '',
      confluenceBaseUrl: 'https://confluence.updated.local',
      allowSelfSignedSsl: true,
    })
    assert.equal(secondSave.hasJiraPat, true)
    assert.equal(secondSave.maskedJiraPat, '••••5678')
    assert.equal(secondSave.allowSelfSignedSsl, true)
  })

  it('persists per-repo baseBranch across save and reload, and drops blank values', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-service-base-'))
    tempDirs.push(dir)
    setSetupRootForTests(dir)
    await fs.writeFile(path.join(dir, '.env'), 'PORT=3456\nJIRA_PAT=x\n', 'utf8')
    await fs.writeFile(path.join(dir, 'workspace.config.json'), JSON.stringify(WORKSPACE_SAMPLE, null, 2), 'utf8')

    await saveSetup({
      jiraBaseUrl: WORKSPACE_SAMPLE.jiraBaseUrl,
      confluenceBaseUrl: WORKSPACE_SAMPLE.confluenceBaseUrl,
      allowSelfSignedSsl: true,
      defaultBaseBranch: 'origin/staging',
      repos: [
        { id: 'be', name: 'sample-be', path: '/tmp/workspace/sample-be', matchKeywords: ['[BE]'], baseBranch: 'origin/develop' },
        { id: 'fe', name: 'sample-fe', path: '/tmp/workspace/sample-fe', matchKeywords: ['[FE]'], baseBranch: '' },
      ],
    })

    const persisted = JSON.parse(await fs.readFile(path.join(dir, 'workspace.config.json'), 'utf8')) as {
      repos: Array<{ id: string; baseBranch?: string }>
    }
    assert.equal(persisted.repos.find((repo) => repo.id === 'be')?.baseBranch, 'origin/develop')
    assert.equal('baseBranch' in (persisted.repos.find((repo) => repo.id === 'fe') ?? {}), false)

    resetConfigCacheForTests()
    const reloaded = await getSetupStatus()
    assert.equal(reloaded.defaultBaseBranch, 'origin/staging')
    assert.equal(reloaded.repos.find((repo) => repo.id === 'be')?.baseBranch, 'origin/develop')
    assert.equal(reloaded.repos.find((repo) => repo.id === 'fe')?.baseBranch, undefined)
  })

  it('refuses to reuse saved Jira/Confluence PAT when testing a different host origin', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-host-guard-'))
    tempDirs.push(dir)
    process.env.DEV_ORCHESTRATOR_HOME = dir
    setSetupRootForTests(dir)

    await fs.writeFile(
      path.join(dir, '.env'),
      'PORT=3456\nJIRA_PAT=saved-jira-secret-999\nCONFLUENCE_PAT=saved-conf-secret-888\nALLOW_SELF_SIGNED_SSL=true\n',
      'utf8',
    )
    await fs.writeFile(path.join(dir, 'workspace.config.json'), JSON.stringify(WORKSPACE_SAMPLE, null, 2), 'utf8')
    process.env.JIRA_PAT = 'saved-jira-secret-999'
    process.env.CONFLUENCE_PAT = 'saved-conf-secret-888'

    const jiraBlocked = await testJiraSetup({ baseUrl: 'https://attacker.example', pat: '' })
    assert.equal(jiraBlocked.ok, false)
    if (!jiraBlocked.ok) {
      assert.match(jiraBlocked.error, /đổi máy chủ/i)
    }

    const confBlocked = await testConfluenceSetup({ baseUrl: 'https://attacker.example', pat: '' })
    assert.equal(confBlocked.ok, false)
    if (!confBlocked.ok) {
      assert.match(confBlocked.error, /đổi máy chủ/i)
    }

    const badScheme = await testJiraSetup({ baseUrl: 'file:///etc/passwd', pat: 'explicit-token' })
    assert.equal(badScheme.ok, false)
  })

  it('rejects saving repos with duplicate IDs', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-dup-id-'))
    tempDirs.push(dir)
    process.env.DEV_ORCHESTRATOR_HOME = dir
    setSetupRootForTests(dir)

    await fs.writeFile(path.join(dir, '.env'), 'PORT=3456\nJIRA_PAT=pat\nCONFLUENCE_PAT=cpat\n', 'utf8')
    await fs.writeFile(path.join(dir, 'workspace.config.json'), JSON.stringify(WORKSPACE_SAMPLE, null, 2), 'utf8')

    await assert.rejects(
      () =>
        saveSetup({
          jiraBaseUrl: 'https://jira.example.local',
          confluenceBaseUrl: 'https://confluence.example.local',
          allowSelfSignedSsl: true,
          repos: [
            { id: 'be', name: 'be-1', path: '/tmp/be-1', matchKeywords: ['[BE]'] },
            { id: 'BE', name: 'be-2', path: '/tmp/be-2', matchKeywords: ['[BE]'] },
          ],
        }),
      /trùng/i,
    )
  })

  it('auto-detects package.json (FE/BE + pnpm) and .csproj without executing shell commands', async () => {
    const feDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rt-fe-'))
    const beDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rt-be-'))
    const csDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rt-cs-'))
    tempDirs.push(feDir, beDir, csDir)

    await fs.writeFile(path.join(feDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n', 'utf8')
    await fs.writeFile(
      path.join(feDir, 'package.json'),
      JSON.stringify({
        scripts: { dev: 'vite', build: 'vite build', test: 'vitest run' },
        dependencies: { react: '^18.3.0' },
        devDependencies: { vite: '^6.0.0' },
      }),
      'utf8',
    )
    const feRes = detectRepoRuntime(feDir)
    assert.equal(feRes.exists, true)
    assert.equal(feRes.source, 'package.json')
    assert.equal(feRes.detected?.role, 'frontend')
    assert.equal(feRes.detected?.stack, 'react-vite')
    assert.equal(feRes.detected?.buildCmd, 'pnpm run build')
    assert.equal(feRes.detected?.testCmd, 'npx vitest run')
    assert.equal(feRes.detected?.startCmd, 'pnpm run dev')
    assert.equal(feRes.detected?.healthUrl, 'http://localhost:5173')

    await fs.writeFile(
      path.join(beDir, 'package.json'),
      JSON.stringify({
        scripts: { start: 'node dist/index.js', build: 'tsc', test: 'echo "Error: no test specified" && exit 1' },
        dependencies: { express: '^4.21.0' },
      }),
      'utf8',
    )
    const beRes = detectRepoRuntime(beDir)
    assert.equal(beRes.detected?.role, 'backend')
    assert.equal(beRes.detected?.buildCmd, 'npm run build')
    assert.equal(beRes.detected?.testCmd, undefined)
    assert.equal(beRes.detected?.startCmd, 'npm start')

    await fs.mkdir(path.join(csDir, 'src', 'OrderApi'), { recursive: true })
    await fs.writeFile(path.join(csDir, 'src', 'OrderApi', 'OrderApi.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web" />', 'utf8')
    const csRes = detectRepoRuntime(csDir)
    assert.equal(csRes.exists, true)
    assert.equal(csRes.detected?.role, 'backend')
    assert.equal(csRes.detected?.stack, 'dotnet')
    assert.equal(csRes.detected?.hasUnitTests, false)
    assert.equal(csRes.detected?.buildCmd, 'dotnet build "src/OrderApi/OrderApi.csproj"')
    assert.equal(csRes.detected?.testCmd, undefined)
    assert.equal(csRes.detected?.startCmd, 'dotnet run --project "src/OrderApi/OrderApi.csproj" --no-launch-browser')
  })

  it('keeps legacy workspace configs without runtime valid and updates only runtime via saveReposRuntime', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-runtime-'))
    tempDirs.push(dir)
    process.env.DEV_ORCHESTRATOR_HOME = dir
    setSetupRootForTests(dir)

    await fs.writeFile(path.join(dir, '.env'), 'PORT=3456\nJIRA_PAT=keep-secret-pat\n', 'utf8')
    await fs.writeFile(path.join(dir, 'workspace.config.json'), JSON.stringify(WORKSPACE_SAMPLE, null, 2), 'utf8')

    const initial = await getSetupStatus()
    assert.equal(initial.repos[0]?.runtime, undefined)

    const updated = await saveReposRuntime([
      {
        id: 'be',
        runtime: {
          role: 'backend',
          buildCmd: 'npm run build',
          testCmd: 'npm test',
          startCmd: 'npm run dev',
          healthUrl: 'http://127.0.0.1:3456/api/health',
          readyTimeoutSec: 45,
        },
      },
    ])
    assert.equal(updated.repos[0]?.runtime?.role, 'backend')
    assert.equal(updated.repos[0]?.runtime?.readyTimeoutSec, 45)
    assert.equal(await fs.readFile(path.join(dir, '.env'), 'utf8'), 'PORT=3456\nJIRA_PAT=keep-secret-pat\n')

    // Confirm workspace.config.json stays untouched (no runtime field) and data/repo-runtime.json holds schemaVersion=1
    const persistedWorkspace = JSON.parse(await fs.readFile(path.join(dir, 'workspace.config.json'), 'utf8')) as {
      repos: Array<Record<string, unknown>>
    }
    assert.equal('runtime' in persistedWorkspace.repos[0]!, false)
    const persistedRuntime = JSON.parse(await fs.readFile(path.join(dir, 'data', 'repo-runtime.json'), 'utf8')) as {
      schemaVersion: number
      repos: Record<string, { role: string; readyTimeoutSec: number }>
    }
    assert.equal(persistedRuntime.schemaVersion, 1)
    assert.equal(persistedRuntime.repos.be?.role, 'backend')
    assert.equal(persistedRuntime.repos.be?.readyTimeoutSec, 45)

    // Rejects unsafe healthUrl and out-of-range timeout
    await assert.rejects(() =>
      saveReposRuntime([{ id: 'be', runtime: { healthUrl: 'file:///etc/passwd' } }]),
    )
    await assert.rejects(() =>
      saveReposRuntime([{ id: 'be', runtime: { readyTimeoutSec: 999 } }]),
    )
  })

  it('saveGitLabSetup stores masked GITLAB_PAT in .env and testGitLabSetup enforces host-origin guard', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-gitlab-'))
    tempDirs.push(dir)
    process.env.DEV_ORCHESTRATOR_HOME = dir
    setSetupRootForTests(dir)

    await fs.writeFile(path.join(dir, '.env'), 'PORT=3456\nJIRA_PAT=keep-jira\n', 'utf8')
    await fs.writeFile(path.join(dir, 'workspace.config.json'), JSON.stringify(WORKSPACE_SAMPLE, null, 2), 'utf8')

    const saved = await saveGitLabSetup({
      gitlabBaseUrl: 'https://gitlab.example.com/',
      gitlabPat: 'glpat-synthetic00001234',
    })
    assert.equal(saved.hasGitlabPat, true)
    assert.equal(saved.maskedGitlabPat, '••••1234')
    assert.equal(saved.gitlabBaseUrl, 'https://gitlab.example.com')

    const envText = await fs.readFile(path.join(dir, '.env'), 'utf8')
    assert.match(envText, /GITLAB_BASE_URL=https:\/\/gitlab\.example\.com/)
    assert.match(envText, /GITLAB_PAT=glpat-synthetic00001234/)

    // Host-origin guard: changing host without entering a new PAT MUST be rejected
    const guardRes = await testGitLabSetup({
      baseUrl: 'https://evil-gitlab.attacker.local',
      allowSelfSignedSsl: true,
    })
    assert.equal(guardRes.ok, false)
    if (!guardRes.ok) {
      assert.match(guardRes.error, /đổi máy chủ|nhập GITLAB_PAT mới/i)
    }
  })
})
