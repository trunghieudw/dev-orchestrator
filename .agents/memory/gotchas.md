# Engineering Gotchas & Verification Recipes

Hard-won lessons and platform-specific traps in **Dev Orchestrator**.

---

## 1. Test Registration Trap (Silent Skip)
- **Symptom:** You write a brand-new `*.test.ts` file, run `npm test`, everything passes—because your new test never executed!
- **Cause:** `server/package.json`, `client/package.json`, and `desktop/package.json` explicitly list every test file in `scripts.test`.
- **Fix:** Always append the new test file path to the corresponding workspace `package.json` `scripts.test` and verify the total test count increases.

## 2. Schema Version Drift (`v1` vs `v2`)
- **Trap:** Assuming all JSON files are `schemaVersion: 1`.
- **Reality (`server/src/utils/storage-guard.ts`):**
  - `v2`: `workspace.config.json`, `dev-notes.json`, `desktop-settings.json`
  - `v1`: all other `data/*.json` files
- **Rule:** Whenever bumping a file's schema version or adding a new `data/*.json` file, update `SUPPORTED_SCHEMA_VERSIONS` in `storage-guard.ts`, write backward-compatible migration/read logic, and update `storage-guard.test.ts`.

## 3. Zero-Leak Patterns & Local Secret Scanning
- `scripts/verify-zero-leak.mjs` checks:
  - `.env.example` (all sensitive keys must exist and be empty) and `workspace.config.example.json` (must not contain personal drive paths, OS user-profile paths with usernames, or any real secret from local `.env` / `~/.dev-orchestrator/.env`).
  - Tracked Git files (`git ls-files`) for `.env`, `workspace.config.json`, `data/*`, `*.pfx`, `*.p12`, `*.cer`, `*.postman_collection.json`.
  - Compiled `server/dist`, `client/dist`, `desktop/dist`, `desktop/resources` for leaked local secrets or `data/` folders.
- Even in Markdown docs and `.agents/memory/`, never write real personal drive paths, OS user-home paths containing usernames, or company URLs. Use `%USERPROFILE%\.dev-orchestrator\`, `ACME-1042`, `jira.example.com`.

## 4. Jira Data Center Quirks
- **Worklog Timestamps (`DO-026`):** Jira DC expects `+0700` offset format (not `Z` or `+07:00`). Always route worklog timestamps through `ensureJiraDcTimestamp` (`server/src/utils/jira-time.ts`).
- **Live Sync Self-Echo:** Any new Jira write path MUST call `recordLocalMutation()` so Live Sync does not toast the user for their own action.
- **External QA Handoff JQL:** `WAS IN` clauses can return HTTP `400` on some Jira DC configs—keep the `400` fallback intact in `leader-board.service.ts`.
- **Base Branch Validation:** Repo `baseBranch` values must pass `isValidBaseRef()` (rejects `-x`, `a..b`, `~`, `^`, `@{}`). A bare name like `develop` uses local `develop` if present, otherwise resolves to `origin/develop`.

## 5. Desktop Updater Race Conditions
- `DesktopUpdater.checkForUpdates()` must await the async `desktop-version-floor.json` check before returning state, coalesce concurrent checks, and never reset `downloading`/`downloaded` back to `checking`.
- Never call `quitAndInstall` while `activeSubmissions` is non-empty or before a download has finished (`safeQuitAndInstall()`).

## 6. Windows & PowerShell 5.1 Quirks
- **No `&&` / `||` in PowerShell 5.1:** Chain commands with `;` and check `$LASTEXITCODE`.
- **Multi-line Commits:** PowerShell 5.1 can split multi-line `-m` strings. Write longer commit messages to a temp file and commit with `git commit -S -F <file>`.
- **Signed Commits Required:** Every commit to `main` must be SSH-signed (`git commit -S`) so GitHub marks it **Verified**.
- **Test Isolation on Windows:** Always clean up `fs.mkdtemp` directories in `afterEach`/`after` and never touch real `%USERPROFILE%\.dev-orchestrator\`.

## 7. TypeScript Build Parity (`server/`)
- `server/tsconfig.json` checks all files including `*.test.ts` (`tsc --noEmit`).
- `server/tsconfig.build.json` excludes `*.test.ts` when emitting `server/dist/`.
- Running `npm run build -w server` runs both `tsc --noEmit` and `tsc -p tsconfig.build.json`.

## 8. Standard Verification Commands
Run from repo root:
```powershell
npm test
npm run build
npm run desktop:build
npm run verify:zero-leak
```
Clean Machine Test (does not touch real user home):
```powershell
$cleanHome = Join-Path $env:TEMP "dev-orch-clean-test"
New-Item -ItemType Directory -Force -Path $cleanHome | Out-Null
$env:DEV_ORCHESTRATOR_HOME = $cleanHome
npm start
```
