import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createApp } from '../app'
import { reloadConfig } from '../config'
import { resetBuildInfoCache } from './build-info'
import {
  buildDiagnosticsBundle,
  clearDiagnosticLogsForTests,
  getRecentDiagnosticLogs,
  recordDiagnosticLog,
  redactSensitiveText,
} from './diagnostics'

const tempDirs: string[] = []
const prevHome = process.env.DEV_ORCHESTRATOR_HOME
const prevSkip = process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION
const prevJiraPat = process.env.JIRA_PAT
const prevConfluencePat = process.env.CONFLUENCE_PAT

afterEach(() => {
  clearDiagnosticLogsForTests()
  resetBuildInfoCache()

  if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
  else process.env.DEV_ORCHESTRATOR_HOME = prevHome

  if (prevSkip === undefined) delete process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION
  else process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION = prevSkip

  if (prevJiraPat === undefined) delete process.env.JIRA_PAT
  else process.env.JIRA_PAT = prevJiraPat

  if (prevConfluencePat === undefined) delete process.env.CONFLUENCE_PAT
  else process.env.CONFLUENCE_PAT = prevConfluencePat

  reloadConfig({ migrateLegacy: false })

  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('diagnostics', () => {
  it('ẩn PAT, Bearer/Cookie, email và đường dẫn người dùng trong chuỗi log', () => {
    const sample = [
      'Authorization: Bearer secret-bearer-token-9988',
      'Cookie: JSESSIONID=ABC123XYZ999; atlassian.xsrf.token=xsrf-secret-val',
      'User alex.internal@acme-corp.local failed with pat=top_secret_pat_1234',
      'Read file C:\\Users\\developer\\secret\\workspace.config.json failed',
    ].join('\n')

    const clean = redactSensitiveText(sample, ['top_secret_pat_1234', 'https://jira.internal.local'])
    assert.equal(clean.includes('secret-bearer-token-9988'), false)
    assert.equal(clean.includes('ABC123XYZ999'), false)
    assert.equal(clean.includes('xsrf-secret-val'), false)
    assert.equal(clean.includes('alex.internal@acme-corp.local'), false)
    assert.equal(clean.includes('top_secret_pat_1234'), false)
    assert.equal(clean.includes('developer'), false)
    assert.match(clean, /\[REDACTED_EMAIL\]/)
    assert.match(clean, /<USER_HOME>/)
  })

  it('ring buffer giữ tối đa 80 dòng log mới nhất', () => {
    clearDiagnosticLogsForTests()
    for (let i = 1; i <= 95; i += 1) {
      recordDiagnosticLog('info', 'test', `Event #${i}`)
    }
    const logs = getRecentDiagnosticLogs()
    assert.equal(logs.length, 80)
    assert.equal(logs[0]?.message, 'Event #16')
    assert.equal(logs[79]?.message, 'Event #95')
  })

  it('GET /api/diagnostics trả Cache-Control: no-store và không lộ secret từ .env/log', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-diag-'))
    tempDirs.push(home)
    fs.mkdirSync(path.join(home, 'data'), { recursive: true })
    fs.writeFileSync(
      path.join(home, '.env'),
      ['PORT=3099', 'JIRA_PAT=synthetic-jira-pat-445566', 'CONFLUENCE_PAT=synthetic-conf-pat-778899'].join('\n'),
      'utf8',
    )
    fs.writeFileSync(
      path.join(home, 'workspace.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        jiraBaseUrl: 'https://jira.internal-only.example',
        confluenceBaseUrl: 'https://wiki.internal-only.example',
        aiTasksRoot: 'D:/SecretWorkspace/ai-tasks',
        defaultBaseBranch: 'origin/staging',
        repos: [
          {
            id: 'be',
            name: 'acme-secret-repo',
            path: 'D:/SecretWorkspace/acme-secret-repo',
            matchKeywords: ['[BE]'],
          },
        ],
      }),
      'utf8',
    )

    process.env.DEV_ORCHESTRATOR_HOME = home
    process.env.DEV_ORCHESTRATOR_SKIP_LEGACY_MIGRATION = 'true'
    reloadConfig({ homeDir: home, overrideEnv: true, migrateLegacy: false })

    recordDiagnosticLog(
      'error',
      'jira',
      'Call https://jira.internal-only.example/rest/api/2/myself failed with token synthetic-jira-pat-445566',
    )

    const { bundle, markdown } = buildDiagnosticsBundle({ homeDir: home })
    assert.equal(bundle.storageGuard.ok, true)
    assert.equal(markdown.includes('synthetic-jira-pat-445566'), false)
    assert.equal(markdown.includes('synthetic-conf-pat-778899'), false)
    assert.equal(markdown.includes('jira.internal-only.example'), false)
    assert.equal(markdown.includes('acme-secret-repo'), false)

    const { app } = createApp()
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s))
    })

    try {
      const addr = server.address() as { port: number }
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/diagnostics`)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      const body = (await res.json()) as { markdown: string; bundle: { recentLogs: Array<{ message: string }> } }
      assert.equal(body.markdown.includes('synthetic-jira-pat-445566'), false)
      assert.equal(body.markdown.includes('jira.internal-only.example'), false)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
