# Architecture

**Dev Orchestrator** is a local-first TypeScript monorepo (`server/` + `client/`, plus the optional Electron shell in `desktop/`) designed to run on a single workstation with zero cloud backend and zero telemetry.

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
├── workspace.config.json          # Jira/Confluence URLs, aiTasksRoot, defaultBaseBranch, repos[].baseBranch? (schemaVersion: 1)
└── data/
    ├── api-environments.json      # Local/Staging API Test environments & tokens
    ├── api-tests/<KEY>.json       # Per-task API test suites & last runs
    ├── daily-logwork.config.json  # Work blocks, daily target hours, auto scheduler settings
    ├── daily-logwork-history.json # Batch logwork runs (max 100) for undo & history
    ├── daily-report.config.json   # Reporter prefix, team/module names, Confluence report URL
    ├── daily-report-drafts.json   # Per-date morning report drafts (pruned after 14 days)
    ├── dev-notes.json             # Floating & full Dev Notes, checklists, reminders, timers
    ├── jira-sync.config.json      # Live Sync: enabled, intervalSec 60/180/300, desktopNotifications, dnd, notifyEventTypes
    ├── scheduler-state.json       # Daily auto-logwork scheduler state
    ├── setup-state.json           # Onboarding completion state
    ├── timers.json                # Task work timers
    └── wip-snapshots.json         # Emergency context-switch snapshots
```

### Legacy Migration & Persistence Guarantees
- **One-Time Non-Destructive Migration:** On startup, if legacy `.env`, `workspace.config.json`, or `data/` exist inside the repository root and are missing in `homeDir`, `ensureUserHomeInitialized()` copies missing files without overwriting any existing file in `homeDir`.
- **Clean First-Run Initialization:** On a clean machine with no `workspace.config.json`, `defaultWorkspaceConfig()` writes a clean `schemaVersion: 1` template so Welcome Onboarding opens cleanly.
- **Per-Repo Base Branch:** Each entry in `repos[]` may set an optional `baseBranch` (for example `origin/develop` for the backend and `origin/staging` for the frontend). When it is missing or blank, the repo uses the workspace-wide `defaultBaseBranch`. `resolveRepoBaseBranch()` ([server/src/utils/git-ref.ts](../server/src/utils/git-ref.ts)) picks the value. The base branch is used when `POST /api/git/create-branches` runs `git checkout -b <task-branch> <base>` and for the `behindBaseCount` warning. A request item may override it for one checkout with `baseBranch`. Values must pass `isValidBaseRef()`, which rejects option-like (`-x`), range (`a..b`), and revision (`~`, `^`, `@{}`) syntax. A name without the `origin/` prefix (for example `develop`) is used as written when a local branch of that name exists; otherwise it resolves to `origin/<name>`. If neither exists after `git fetch origin`, the repo reports a clear error and no branch is created. Conflict Check, task commits/diff, and the Quick Task Audit staging checks still use `defaultBaseBranch`. The field is optional, so existing configs keep `schemaVersion: 1` and need no migration.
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
| `jira-sync.service.ts` & `jira-sync-config.service.ts` | Jira Live Sync poller (baseline + delta JQL, snapshot diff, backoff) and `jira-sync.config.json` read/patch (see section 5) |
| `event-hub.ts` | In-process pub/sub for `jira:sync-events` / `jira:sync-status`, consumed by the SSE stream (`routes/sync.route.ts`) |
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

## 5. Jira Live Sync (Polling + SSE)

```text
JiraSyncService (poll loop) ──► Jira REST search (PAT)
   │ snapshot diff → JiraSyncEventsPayload
   ▼
EventHub ──► GET /api/events/stream (SSE, ": ping" every 25s)
               │
               ▼
client useJiraLiveSync ──► silent inbox/badge refresh + "updated on Jira" banner
   │  window.devOrchestratorDesktop.notifyJiraSync()
   ▼
desktop main ──► Electron Notification ──click──► desktop:open-issue ──► renderer opens issueKey
```

**Server poller** (`jira-sync.service.ts`, started from `index.ts`):

- The first poll loads a baseline (`assignee` or `watcher = currentUser()`) and sends no notifications. Later polls run a delta JQL `updated >= "-Nm"`, a relative window that covers the previous poll start plus a 60s clock-skew buffer, so Jira's profile time zone does not matter.
- Each changed issue is diffed against its snapshot into 4 event types: `status_changed`, `assigned_to_me`, `comment_added`, `issue_updated`. Every changed key goes into `issueKeys` for a silent refresh. `notify` is set from `notifyEventTypes`.
- Jira write paths in `jira.service.ts` call `recordLocalMutation()` so changes made from the app are not reported back to the user.
- When there are more than 3 notifiable events, the payload sets `coalesced: true` with a single `summary`; the full `events` list is still sent.
- 429 / network / 5xx errors trigger exponential backoff (max 10 min) that honors `Retry-After`. While the window is hidden the cadence slows to 180–300s.
- Polling pauses in Demo Mode (state `demo`), when disabled, when `JIRA_PAT` is missing, or when the Storage Guard finds a newer `schemaVersion`. Status and logs pass through `redactSecrets()` and never contain the PAT or the Jira URL.

**REST endpoints** (`routes/sync.route.ts`): `GET /api/sync/jira/status`, `GET`/`PUT /api/sync/jira/config` (partial patch, `intervalSec` only 60/180/300), `POST /api/sync/jira/trigger` (server throttle 1 per 15s), `POST /api/sync/jira/visibility` (`{ visible: boolean }`). The SSE stream first sends `retry: 5000` and the current `jira:sync-status`.

**Client:** the `useJiraLiveSync` hook opens `EventSource('/api/events/stream')`, reconnects after drops and closes on unmount. On `focus` / `visibilitychange` it posts visibility (in the browser only; inside the desktop shell the main process owns the visibility POST) and, on regaining focus, a manual trigger throttled to 25s on the client. A `jira:sync-events` frame silently refreshes the inbox and sidebar badges. If the open issue changed, a slim banner offers **Tải lại** (`refreshOpenContext`), which never discards drafts in `TaskPackBuilder` or Dev Notes. Settings → **Đồng bộ Jira & Thông báo** edits the config (enabled, interval, Windows notifications, event types, DND) and broadcasts `dev-orchestrator:jira-sync-config` so the hook stays current. Demo Mode shows no false connection errors.

**Desktop shell** (`contextIsolation: true`, `nodeIntegration: false`): the preload exposes a minimal bridge. `desktop:jira-sync-notify` (validated payload) shows an Electron `Notification` only when the window is unfocused or hidden in the tray and `desktopNotifications && !dnd`. Single events show as `<ISSUE_KEY> • <event type>` with the change message as the body (at most 3 toasts); coalesced payloads show one summary toast. Clicking a toast calls `show()` + `focus()` and sends `desktop:open-issue` (a coalesced toast for several issues only focuses the window). On tray hide/show and minimize/restore the main process sends `desktop:window-visibility` to the renderer and also POSTs `/api/sync/jira/visibility` itself (loopback, no `Origin` header, only after the embedded server passes its health check), so the server cadence stays accurate while the window is fully hidden.

---

## 6. Build Stamp Flow

Running `npm run build` compiles TypeScript (`server/dist/`), builds the Vite bundle (`client/dist/`), and runs `scripts/generate-build-info.mjs` to emit `server/dist/build-info.json` (`app`, `version`, `author`, `handle`, `repositoryUrl`, `commitSha`, `commitFullSha`, `branch`, `builtAt`, `channel`). At runtime, `server/src/utils/build-info.ts` caches `build-info.json` or falls back cleanly to root `package.json` when running unbuilt in dev mode.
