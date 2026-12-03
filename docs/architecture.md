# Architecture

**Dev Orchestrator** is a local-first TypeScript monorepo (`server/` + `client/`) designed to run on a single workstation with zero cloud backend and zero telemetry.

---

## 1. Runtime Modes & Single-Server Topology

The HTTP server entrypoint ([server/src/index.ts](../server/src/index.ts)) creates the Express application via `createApp()` ([server/src/app.ts](../server/src/app.ts)) and binds strictly to loopback **`127.0.0.1`** (default port `3456`).

- **Version Middleware & `/api/about`:** Every `/api/*` response includes `X-Dev-Orchestrator-Version`. `GET /api/about` returns build metadata, `runtimeMode`, `nodeVersion`, and `appHomeDir`.
- **API 404 Isolation:** Any unmatched request under `/api/*` terminates with a JSON `404` (`{ error: 'API route không tồn tại', detail: null, status: 404 }`) so API errors never fall through to SPA HTML.
- **Single-Server Mode (`npm start`):** When `client/dist/index.html` exists (and running compiled `server/dist/index.js` or `CLIENT_DIST_DIR` / `NODE_ENV=production`), Express mounts `express.static(clientDistDir, { index: false })` and serves `index.html` for all non-API `GET` routes.
- **Dev Mode (`npm run dev`):** Concurrently runs `tsx watch src/index.ts` (`http://127.0.0.1:3456`) and Vite (`http://127.0.0.1:5173`, proxying `/api` to `:3456`).

```text
Browser / Desktop Shell
   │
   ▼  http://127.0.0.1:3456
Express (server/src/app.ts)
   ├── /api/*        ──► Zod-validated routers ──► Services ──► Jira / Confluence / Git / Target APIs
   ├── /api/* (miss) ──► JSON 404
   └── /*            ──► client/dist/index.html (Single-Server Mode)
```

---

## 2. User-Home Storage & `schemaVersion: 1`

Configuration and runtime data are decoupled from the Git workspace via `resolveAppHomeDir()` and `ensureUserHomeInitialized()` ([server/src/config.ts](../server/src/config.ts)):

```text
%USERPROFILE%\.dev-orchestrator\   (overridable via DEV_ORCHESTRATOR_HOME)
├── .env                           # PORT, JIRA_PAT, CONFLUENCE_PAT, POSTMAN_API_KEY, ALLOW_SELF_SIGNED_SSL
├── workspace.config.json          # Jira/Confluence URLs, aiTasksRoot, defaultBaseBranch, repos (schemaVersion: 1)
└── data/
    ├── api-environments.json      # Local/Staging API Test environments & tokens
    ├── api-tests/<KEY>.json       # Per-task API test suites & last runs
    ├── daily-logwork.config.json  # Work blocks, daily target hours, auto scheduler settings
    ├── daily-logwork-history.json # Batch logwork runs (max 100) for undo & history
    ├── daily-report.config.json   # Reporter prefix, team/module names, Confluence report URL
    ├── daily-report-drafts.json   # Per-date morning report drafts (pruned after 14 days)
    ├── dev-notes.json             # Floating & full Dev Notes, checklists, reminders, timers
    ├── scheduler-state.json       # Daily auto-logwork scheduler state
    ├── setup-state.json           # Onboarding completion state
    ├── timers.json                # Task work timers
    └── wip-snapshots.json         # Emergency context-switch snapshots
```

### Legacy Migration & Persistence Guarantees
- **One-Time Non-Destructive Migration:** On startup, if legacy `.env`, `workspace.config.json`, or `data/` exist inside the repository root and are missing in `homeDir`, `ensureUserHomeInitialized()` copies missing files without overwriting any existing file in `homeDir`.
- **Clean First-Run Initialization:** On a clean machine with no `workspace.config.json`, `defaultWorkspaceConfig()` writes a clean `schemaVersion: 1` template so Welcome Onboarding opens cleanly.
- **Atomic Writes & File Locks:** `server/src/utils/json-file.ts` provides `withFileLock(key, fn)` (in-process async mutex per resource) and `writeJsonAtomic` / `writeTextAtomic` (writes `<target>.<pid>.<ts>.tmp`, then `fs.rename` with `copyFile` + `unlink` fallback on Windows).

---

## 3. Hot-Reload PAT & Secret Redaction

- Saving onboarding or connection settings via `POST /api/setup/save` (`server/src/services/setup.service.ts`) updates `.env` (preserving comments and unrelated keys via `upsertEnvText()`), updates `workspace.config.json`, refreshes `process.env`, calls `reloadConfig({ overrideEnv: true })`, and invalidates the cached activity report (`invalidateActivityCache()`).
- `buildSetupStatus()` returns only boolean flags (`hasJiraPat`, `hasConfluencePat`) and masked previews (`maskSecret()` → `••••xxxx`).
- Error handling in `app.ts` and `server/src/utils/http.ts` passes messages and HTTP failure payloads through `redactSecrets()`.

---

## 4. Core Backend Services (`server/src/services/`)

| Service | Responsibility |
|---|---|
| `jira.service.ts` | Jira Data Center REST client (`createPatClient`), task inbox JQL, issue context, attachments, worklogs, transitions, auto-estimate, reporter handoff |
| `confluence.service.ts` | Fetches Confluence `export_view` HTML and converts to Markdown via `turndown` + `turndown-plugin-gfm` (`utils/markdown.ts`) |
| `taskpack.service.ts` | Renders `spec.md` & `kickoff-prompt.md` (with dynamic HTML build stamp), downloads Jira attachments & decodes `Ctrl+V` images into `assets/` |
| `git.service.ts` | Argument-array `execFile('git', args)` wrapper: repo inspection, safe branch creation (`feature\|bugfix\|hotfix/<KEY>-<slug>`), daily commit scan, read-only conflict simulation (`git merge-tree`), safe branch deletion (`git branch -d`) |
| `api-test.service.ts` | Swagger diff discovery (`parseSwaggerAndMatchDiff`), Local/Staging environment & token fetch, HTTP proxy (`ALLOW_SELF_SIGNED_SSL`), cURL/Postman v2.1 import & sanitized export, optional Postman Cloud sync |
| `daily-logwork.service.ts` & `daily-allocate.ts` | Allocates 9h workday plan across work blocks, executes batch worklogs, supports undo (`deleteWorklog`) & post-worklog handoff |
| `daily-report.service.ts` | Aggregates yesterday (Jira Done + Git commits + worklogs + notes) and open triage groups; persists drafts |
| `task-audit.service.ts` | Audits Done issues across 4 checks (Staging merge, Logwork, QA Handoff, API Test) and runs live `git fetch` staging verification |
| `notes.service.ts`, `timer.service.ts`, `scheduler.service.ts` | Persistent Dev Notes with timers/reminders, issue timers, and 30-second background scheduler tick |
| `wip-snapshot.service.ts` & `shutdown.service.ts` | Multi-repo WIP stash + branch + timer snapshots, and end-of-day readiness check + next-workday checkpoint note |
| `activity.service.ts` | Computes 52-week activity heatmap, streaks, and daily repo/notes breakdown |

---

## 5. Build Stamp Flow

Running `npm run build` compiles TypeScript (`server/dist/`), builds the Vite bundle (`client/dist/`), and runs `scripts/generate-build-info.mjs` to emit `server/dist/build-info.json` (`app`, `version`, `author`, `handle`, `repositoryUrl`, `commitSha`, `commitFullSha`, `branch`, `builtAt`, `channel`). At runtime, `server/src/utils/build-info.ts` caches `build-info.json` or falls back cleanly to root `package.json` when running unbuilt in dev mode.
