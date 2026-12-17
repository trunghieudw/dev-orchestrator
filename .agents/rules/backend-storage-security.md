---
trigger: model_decision
description: Apply when editing backend code under server/ (routes, services, utils, storage, Jira, Confluence, Git, or tests).
---

# Backend, Storage & Security Rules (`server/`)

## 1. User-Home Storage & Schema Guard
- Resolve all runtime paths via `resolveAppHomeDir()` (`server/src/config.ts`); never read/write `.env`, `workspace.config.json`, or `data/*` relative to `process.cwd()` in production services.
- Every persisted JSON file MUST include `schemaVersion` and support backward-compatible reads of legacy unversioned files.
- Register every top-level `data/*.json` file in `SUPPORTED_SCHEMA_VERSIONS` (`server/src/utils/storage-guard.ts`). Current versions:
  - `v2`: `workspace.config.json`, `dev-notes.json`, `desktop-settings.json`
  - `v1`: all other tracked JSON files (`daily-logwork.config.json`, `daily-logwork-history.json`, `daily-report.config.json`, `daily-report-drafts.json`, `scheduler-state.json`, `setup-state.json`, `timers.json`, `wip-snapshots.json`, `api-environments.json`, `jira-sync.config.json`, `jira-notifications.json`)
- Call `assertSchemaNotNewer()` on reads so downgrade conflicts surface `409 SCHEMA_VERSION_TOO_NEW` without mutating or renaming files to `.bak`.
- Mutate disk state only through `withFileLock(key, fn)` + `writeJsonAtomic` / `writeTextAtomic` (`server/src/utils/json-file.ts`).

## 2. Secrets & Loopback Boundaries
- `server/src/index.ts` binds strictly to `127.0.0.1` — never `0.0.0.0`.
- Never return raw `JIRA_PAT`, `CONFLUENCE_PAT`, or `POSTMAN_API_KEY` from HTTP endpoints; use `maskSecret()` and `has*` flags.
- Pass outbound error messages, diagnostics, and sync statuses through `redactSecrets()` (`server/src/utils/http.ts`).
- Apply the 2-level Secret Guard (`server/src/utils/secret-guard.ts`) before exporting notes/content to Task Pack, Jira comments, Debug Recipes, or Diagnostics.

## 3. Jira, Git & Concurrency Invariants
- All Git calls in `server/src/services/git.service.ts` MUST use `execFile('git', args, { shell: false })`. Validate base branch refs with `isValidBaseRef()` (`server/src/utils/git-ref.ts`).
- Pre-push conflict checks MUST stay read-only (`git merge-tree`).
- Jira write paths in `jira.service.ts` MUST call `recordLocalMutation()` so Live Sync does not notify users of their own edits.
- Worklog mutations and direct handoffs MUST track in-flight operations via `activeSubmissions` (`server/src/utils/active-submissions.ts`) so desktop auto-update defers restart (`deferred-busy`).
- Normalize Jira Data Center worklog timestamps through `ensureJiraDcTimestamp` (`server/src/utils/jira-time.ts`) to preserve `+0700` compatibility.
- Keep unmatched `/api/*` requests returning JSON `404` (never SPA HTML).

## 4. Server Testing & TypeScript Parity
- Isolate every disk test in `fs.mkdtemp` with `DEV_ORCHESTRATOR_HOME` or test-dir setters and clean up in `afterEach`/`after`.
- **Add every new `*.test.ts` file to `scripts.test` in `server/package.json`** or it will be silently skipped.
- Keep both `server/tsconfig.json` (`tsc --noEmit`) and `server/tsconfig.build.json` (`strict: true`, excluding tests) green.
