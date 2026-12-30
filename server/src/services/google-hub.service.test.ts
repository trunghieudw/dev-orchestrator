import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { reloadConfig } from '../config'
import { getActiveSubmissionsCount } from '../utils/active-submissions'
import {
  readGoogleBridgeConfig,
  saveGoogleBridgeConfig,
  setCurrentWorkspaceProviderBinding,
} from './google-bridge-config.service'
import { GoogleHubService } from './google-hub.service'
import { GoogleOAuthService, type StoredGoogleTokens } from './google-oauth.service'

describe('GoogleHubService & GoogleOAuthService (DO-019, DO-027, DO-028)', () => {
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

  function setupTempWorkspace() {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-hub-home-'))
    const tasksRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'google-hub-tasks-'))
    tempDirs.push(homeDir, tasksRoot)
    fs.mkdirSync(path.join(homeDir, 'data'), { recursive: true })
    process.env.DEV_ORCHESTRATOR_HOME = homeDir
    reloadConfig({ homeDir, overrideEnv: true, migrateLegacy: false })
    return { homeDir, tasksRoot }
  }

  it('caches backlog for 60s, preserves ## Execution Notes on pull-spec, and protects formula columns + Partial Success on sync-result', async () => {
    const { homeDir, tasksRoot } = setupTempWorkspace()

    await saveGoogleBridgeConfig(
      {
        enabled: true,
        oauthClientId: 'demo-client-id.apps.googleusercontent.com',
        sheets: {
          spreadsheetId: 'demo-backlog-sheet-id',
          sheetTabName: 'Backlog',
          headerRow: 1,
        },
        docs: {
          specDocId: 'demo-spec-doc-id',
          appendProgressLog: true,
        },
      },
      homeDir,
    )
    await setCurrentWorkspaceProviderBinding('google_workspace', {
      homeDirOverride: homeDir,
      workspaceRootHash: 'test-ws-hash',
    })

    let nowMs = 1_700_000_000_000
    let sheetGetCalls = 0
    const writeCalls: Array<{ url: string; body: unknown; activeDuringWrite: number }> = []
    let failDocsAppendOnce = true

    const mockFetch: typeof fetch = async (inputUrl, init) => {
      const url = String(inputUrl)
      const method = (init?.method ?? 'GET').toUpperCase()

      if (method === 'GET' && url.includes('/spreadsheets/demo-backlog-sheet-id/values/')) {
        sheetGetCalls += 1
        return new Response(
          JSON.stringify({
            values: [
              ['TaskID', 'Title', 'Status', 'Priority', 'Branch', 'Notes', 'DocRef', 'AgentMode'],
              [
                'ACME-001',
                'Fast local cache',
                'Ready',
                '95',
                '',
                '[Goal] Cache speed\n[Non-Scope] No cloud DB\n[Files] src/cache.ts\n[AC] < 5ms',
                'ACME-001',
                'auto-safe',
              ],
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (method === 'GET' && url.includes('/documents/demo-spec-doc-id')) {
        return new Response(
          JSON.stringify({
            title: 'Demo Spec',
            body: {
              content: [
                {
                  endIndex: 40,
                  paragraph: {
                    paragraphStyle: { namedStyleType: 'HEADING_2' },
                    elements: [{ textRun: { content: 'ACME-001 — Fast local cache\n' } }],
                  },
                },
                {
                  endIndex: 90,
                  paragraph: {
                    elements: [{ textRun: { content: 'Detailed implementation spec from Docs.\n' } }],
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      if (method === 'POST') {
        const parsedBody = init?.body ? (JSON.parse(String(init.body)) as unknown) : null
        writeCalls.push({
          url,
          body: parsedBody,
          activeDuringWrite: getActiveSubmissionsCount(),
        })
        if (url.includes(':batchUpdate') && url.includes('/documents/') && failDocsAppendOnce) {
          failDocsAppendOnce = false
          return new Response(JSON.stringify({ error: { message: 'Docs temporary 503' } }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ totalUpdatedCells: 3 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }

      return new Response('Not found', { status: 404 })
    }

    const hub = new GoogleHubService({
      now: () => nowMs,
      homeDirOverride: homeDir,
      tasksRootOverride: tasksRoot,
      runtimeSecretsOverride: [],
      fetchFn: mockFetch,
      getAccessToken: async () => 'mock-access-token',
      getBindingOverride: () => ({
        workspaceRootHash: 'test-ws-hash',
        provider: 'google_workspace',
        updatedAt: new Date(nowMs).toISOString(),
      }),
    })

    // 1. RAM cache TTL 60s
    const firstList = await hub.listBacklog()
    assert.equal(firstList.cached, false)
    assert.equal(firstList.tasks.length, 1)
    assert.equal(firstList.tasks[0]?.dor.dorPassed, true)
    assert.equal(sheetGetCalls, 1)

    nowMs += 30_000
    const secondList = await hub.listBacklog()
    assert.equal(secondList.cached, true)
    assert.equal(sheetGetCalls, 1)

    nowMs += 35_000
    const thirdList = await hub.listBacklog()
    assert.equal(thirdList.cached, false)
    assert.equal(sheetGetCalls, 2)

    // 2. Pull Spec preserves existing ## Execution Notes
    const existingTaskDir = path.join(tasksRoot, 'ACME-001')
    fs.mkdirSync(existingTaskDir, { recursive: true })
    fs.writeFileSync(
      path.join(existingTaskDir, 'spec.md'),
      '# Old Spec\n\n## Execution Notes\n\n- Giữ nguyên ghi chú tay quan trọng của dev!\n',
      'utf8',
    )

    const pulled = await hub.pullTaskSpecToTaskPack('ACME-001')
    assert.equal(pulled.preservedExecutionNotes, true)
    assert.match(pulled.specMarkdown, /Detailed implementation spec from Docs/)
    assert.match(pulled.specMarkdown, /Giữ nguyên ghi chú tay quan trọng của dev!/)

    // 3. Dry-Run Preview performs ZERO write calls, redacts Bearer token & neutralizes formula
    const dry = await hub.syncTaskResult(
      'ACME-001',
      {
        status: 'Testing',
        branchPrTag: 'feat/acme-001 (#9)',
        acNotes: '=SUM(A1:A5) Authorization: Bearer secret_leak_token_999999',
        progressSummary: 'All tests green',
      },
      { dryRun: true },
    )
    assert.equal(dry.dryRun, true)
    assert.equal(writeCalls.length, 0)
    assert.ok(dry.redactedCount >= 1)
    const notesDiff = dry.cellDiffs.find((c) => c.field === 'acNotes')
    assert.ok(notesDiff)
    assert.equal(notesDiff.nextValue.startsWith("'="), true)
    assert.equal(notesDiff.nextValue.includes('secret_leak_token_999999'), false)
    // Formula column D (priorityScore) is NEVER touched
    assert.equal(dry.cellDiffs.some((c) => c.column === 'D'), false)

    // 4. Execute with Partial Success (Sheets succeeds with RAW + withActiveSubmission, Docs fails once)
    const partialExec = await hub.syncTaskResult(
      'ACME-001',
      {
        status: 'Testing',
        branchPrTag: 'feat/acme-001 (#9)',
        acNotes: 'Clean result',
        progressSummary: 'All tests green',
      },
      { dryRun: false },
    )
    assert.equal(partialExec.ok, false)
    assert.equal(partialExec.partialSuccess, true)
    assert.equal(partialExec.steps.find((s) => s.id === 'sheets_update')?.status, 'succeeded')
    assert.equal(partialExec.steps.find((s) => s.id === 'docs_append')?.status, 'failed')

    // Verify RAW valueInputOption & activeSubmissions > 0 during write
    const sheetWrite = writeCalls.find((w) => w.url.includes('/spreadsheets/'))
    assert.ok(sheetWrite)
    assert.equal(sheetWrite.activeDuringWrite >= 1, true)
    assert.equal((sheetWrite.body as { valueInputOption: string }).valueInputOption, 'RAW')

    // Retry ONLY docs_append using skipStepIds: ['sheets_update']
    const retryExec = await hub.syncTaskResult(
      'ACME-001',
      {
        status: 'Testing',
        branchPrTag: 'feat/acme-001 (#9)',
        acNotes: 'Clean result',
        progressSummary: 'All tests green',
        skipStepIds: ['sheets_update'],
      },
      { dryRun: false },
    )
    assert.equal(retryExec.ok, true)
    assert.equal(retryExec.steps.find((s) => s.id === 'sheets_update')?.status, 'skipped')
    assert.equal(retryExec.steps.find((s) => s.id === 'docs_append')?.status, 'succeeded')
  })

  it('marks needsReconnect: true cleanly when Google OAuth refresh returns invalid_grant', async () => {
    const { homeDir } = setupTempWorkspace()
    await saveGoogleBridgeConfig(
      {
        enabled: true,
        oauthClientId: 'demo-client-id.apps.googleusercontent.com',
      },
      homeDir,
    )

    let vaultStore: StoredGoogleTokens | null = {
      schemaVersion: 1,
      accessToken: 'expired-access-token',
      refreshToken: 'revoked-refresh-token',
      expiresAt: '2026-12-20T00:00:00.000Z',
      connectedAt: '2026-12-13T00:00:00.000Z',
      email: 'user@example.com',
      scopes: ['openid', 'email'],
    }

    const oauth = new GoogleOAuthService({
      homeDirOverride: homeDir,
      now: () => Date.parse('2026-12-29T12:00:00.000Z'),
      vault: {
        mode: async () => 'dpapi',
        read: async () => vaultStore,
        write: async (next) => {
          vaultStore = next
        },
        clear: async () => {
          vaultStore = null
        },
      },
      fetchFn: async () =>
        new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
    })

    await assert.rejects(
      () => oauth.getValidAccessToken(),
      (err: unknown) => err instanceof Error && /invalid_grant/.test(err.message),
    )

    const cfgAfter = readGoogleBridgeConfig(homeDir)
    assert.equal(cfgAfter.authMeta.needsReconnect, true)
    assert.equal(vaultStore, null)
  })
})
