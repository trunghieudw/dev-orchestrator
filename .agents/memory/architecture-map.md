# Architecture Map — Dev Orchestrator

Verified against codebase at `v1.2.5`.

## 1. Monorepo Workspaces
- **`server/`** — Express `4.21` + TypeScript `5.7` (`strict: true`), Zod `3.24`, Axios `1.7`, Turndown + GFM. Entrypoints: `server/src/index.ts` (binds `127.0.0.1`, default port `3456`), `server/src/app.ts` (`createApp()`, API 404 isolation, Single-Server static hosting for `client/dist`).
- **`client/`** — React `18.3` + Vite `6.0` + Tailwind CSS `3.4` + `lucide-react`. Entrypoints: `client/src/main.tsx`, `client/src/App.tsx`, `client/src/index.css`.
- **`desktop/`** — Electron `35.7.5` + `electron-builder` + `electron-updater`. Runs bundled `server` (`index.cjs` prepared by `scripts/prepare-desktop-server.mjs`), System Tray, Quick Note global hotkey (`Ctrl+Alt+N`), native notifications, and auto-updater.
- **`scripts/`** — Build stamp (`generate-build-info.mjs`), Zero-Leak verifier (`verify-zero-leak.mjs`), desktop server bundler (`prepare-desktop-server.mjs`), demo & showcase (`start-demo.mjs`, `capture-showcase.mjs`), Authenticode signing & release (`sign-and-hash.ps1`, `release-win.ps1`).
- **`site/`** — Monochrome GitHub Pages landing & download site (pre-baked `latest-release.json`).

## 2. Backend Map (`server/src/`)

### Routes (`server/src/routes/`)
| Route File | Domain |
|---|---|
| `health.route.ts` | Health check, `/api/about`, diagnostics, version metadata |
| `setup.route.ts` | Onboarding status, save `.env` + `workspace.config.json`, hot-reload PAT |
| `jira.route.ts` | Inbox JQL, issue context, attachments, transitions, comments, worklogs (`POST`/`PUT`/`DELETE`), assignable users |
| `sync.route.ts` | SSE `/api/events/stream`, `/api/sync/jira/{status,config,trigger,visibility}`, notification inbox |
| `taskpack.route.ts` | Export `spec.md` + `kickoff-prompt.md`, Confluence fetch, pasted images |
| `git.route.ts` | Repo inspection, safe branch creation (`baseBranch`), conflict check (`git merge-tree`), commits, branch cleanup |
| `api-test.route.ts` | Swagger diff discovery, Local/Staging envs, auth token fetch, HTTP proxy, Postman v2.1 import/export |
| `worklog.route.ts` | Issue timers & single-task worklog helpers |
| `daily-logwork.route.ts` | 9h allocator, batch submit, undo, history, post-worklog handoff |
| `daily-report.route.ts` | Morning report aggregation, triage, drafts |
| `report.route.ts` | Sprint report & 52-week activity heatmap |
| `notes.route.ts` | Dev Notes v2 CRUD, FTS search, `.md` export, checklists/timers/reminders |
| `task-audit.route.ts` | Done task 4-point sign-off & live `git fetch` staging ancestry check |
| `wip-snapshot.route.ts` | Multi-repo WIP stash + branch + timer snapshots |
| `shutdown.route.ts` | End-of-day readiness check & next-workday checkpoint note |
| `leader.route.ts` | Leader Cockpit: `/mypermissions`, Team Hub, BA Triage, 9h compliance, standup/EOD digest |

### Persisted Files & `SUPPORTED_SCHEMA_VERSIONS` (`server/src/utils/storage-guard.ts`)
All stored under `%USERPROFILE%\.dev-orchestrator\` (`DEV_ORCHESTRATOR_HOME`):

| File | Location | `schemaVersion` | Notes |
|---|---|---|---|
| `.env` | `<home>/.env` | N/A | Secrets & `PORT`, `ALLOW_SELF_SIGNED_SSL` |
| `workspace.config.json` | `<home>/workspace.config.json` | **2** | Jira/Confluence URLs, repos (optional `baseBranch`), Leader/team config |
| `dev-notes.json` | `<home>/data/dev-notes.json` | **2** | Execution Notebook v2 (+ 1-way `.md` export in `data/notes/{daybook,tasks,playbook}/`) |
| `desktop-settings.json` | `<home>/data/desktop-settings.json` | **2** | Electron tray, auto-launch, Quick Capture `Ctrl+Alt+N` hotkey |
| `api-environments.json` | `<home>/data/` | **1** | Local/Staging API Test environments |
| `api-tests/<KEY>.json` | `<home>/data/api-tests/` | **1** | Per-task API test suites & last runs |
| `daily-logwork.config.json` | `<home>/data/` | **1** | Work blocks, 9h target, auto-scheduler |
| `daily-logwork-history.json` | `<home>/data/` | **1** | Batch logwork runs (max 100) for undo |
| `daily-report.config.json` | `<home>/data/` | **1** | Reporter prefix, team/module names, Confluence URL |
| `daily-report-drafts.json` | `<home>/data/` | **1** | Per-date drafts (pruned after 14 days) |
| `jira-sync.config.json` | `<home>/data/` | **1** | Enabled, `intervalSec` (`60`/`180`/`300`), desktop notifications, DND, event types |
| `jira-notifications.json` | `<home>/data/` | **1** | In-app notification bell inbox (max 100) |
| `scheduler-state.json` | `<home>/data/` | **1** | Auto-logwork scheduler state |
| `setup-state.json` | `<home>/data/` | **1** | Onboarding completion state |
| `timers.json` | `<home>/data/` | **1** | Task work timers |
| `wip-snapshots.json` | `<home>/data/` | **1** | Emergency context-switch snapshots |

### Key Backend Utilities (`server/src/utils/`)
- `json-file.ts`: `withFileLock`, `writeJsonAtomic`, `writeTextAtomic`
- `storage-guard.ts`: `SUPPORTED_SCHEMA_VERSIONS`, `assertSchemaNotNewer`, `auditStorageSchemas` (`409 SCHEMA_VERSION_TOO_NEW`)
- `http.ts`: `redactSecrets()`
- `secret-guard.ts`: 2-level secret detection & mandatory export redaction
- `active-submissions.ts`: tracks active Jira writes so desktop updater defers restarts
- `jira-time.ts`: `ensureJiraDcTimestamp` (`+0700` normalization)
- `git-ref.ts` & `git-conflict.ts`: `resolveRepoBaseBranch()`, `isValidBaseRef()`, `git merge-tree` parsing
- `build-info.ts` & `version-floor.ts`: build stamp & SemVer compatibility floor
- `demo/demo.middleware.ts` & `demo-fixtures.ts`: clean `ACME-1042` Demo Mode

## 3. Frontend Map (`client/src/`)
- **Core State & Hooks:**
  - `contexts/NotesContext.tsx`: unified state shared by `DevNotesPage`, `FloatingNoteAssistant`, `TaskNotesBox`, and `QuickCaptureWindowShell`.
  - `hooks/useJiraLiveSync.ts`: SSE `EventSource('/api/events/stream')`, silent refresh, focus trigger (25s throttle), draft-preserving reload banner.
  - `hooks/useDesktopBridge.ts`: typed bridge over `window.devOrchestratorDesktop`.
- **Major Views & Modals (`client/src/components/`):**
  - Shell: `AppLayout`, `Sidebar`, `CommandPalette`, `NotificationInboxPanel`, `LiveSyncBanner`, `StorageGuardScreen`, `WelcomeOnboardingView`, `ConnectWizard`.
  - Daily & Workspace: `OverviewPage`, `TaskInbox`, `TaskPackBuilder`, `ApiTestPanel`, `WorklogPanel`, `TaskAuditPanel`, `ConflictCheckModal`, `GitResultModal`, `DailyReportPage`, `DailyLogworkPage`, `ReportSprintPage`, `ActivityHeatmapCard`.
  - Notes & Interruptions: `DevNotesPage`, `FloatingNoteAssistant` (warm paper `#FFFDF8`), `QuickCaptureWindowShell`, `TaskNotesBox`, `PinnedNotesStrip`, `ContextSwitchModal`, `ShutdownCheckModal`.
  - Leader & Updates: `LeaderBoardPage`, `LeaderDispatchDrawer`, `TeamLogworkComplianceView`, `LeaderStandupDigestModal`, `LeaderSettingsSection`, `AboutModal`, `UpdateChangelogModal`, `AutoConfigSettingsPage`, `JiraSyncSettingsSection`.
  - Design Primitives: `StatusBadge`, `SelectDropdown`, `SlidingTabs`, `DatePicker`, `ConfirmModal`, `DevNotesIcon`.

## 4. Desktop Shell Map (`desktop/src/`)
- `main.ts`: window lifecycle, Boot Watchdog, embedded server startup, frameless Quick Note window (`Ctrl+Alt+N`), IPC handlers, visibility POST to local server.
- `preload.ts`: hardened minimal bridge (`contextIsolation: true`, `nodeIntegration: false`).
- `server-runner.ts`: spawns/monitors bundled `index.cjs`.
- `updater.ts`: `DesktopUpdater` (`stable` | `beta`), version-floor check, concurrent check coalescing, `deferred-busy`, `installLaterOnQuit`.
- `backup.ts`: automatic `data/` backup before upgrades.
- `jira-notify.ts`: native Windows toast builder & coalescing (`>3` events -> summary toast).
- `tray.ts`: System Tray menu & DND toggle.
- `settings.ts` & `version-floor.ts`: `desktop-settings.json` v2 & SemVer floor check.
