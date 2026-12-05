# AGENTS.md — Engineering Rules for AI Coding Agents

This file defines non-negotiable engineering, security, and verification rules for AI coding agents (Cursor, Claude, Antigravity, Copilot, etc.) working on **Dev Orchestrator**.

---

## 1. Repository Layout

```text
dev-orchestrator/
├── assets/
│   ├── brand/            # Brand logos, icons, og-images & preview kit
│   └── screenshots/      # Clean demo screenshots & capture guide (ACME-1042)
├── client/               # React 18 + Vite + Tailwind CSS frontend (Grok Monochrome UI)
├── server/               # Express + TypeScript backend (API + Single-Server static host)
├── scripts/              # Build stamp, Zero-Leak check, Authenticode signing & SHA-256
├── docs/                 # Architecture, development, documentation map & STATUS
└── .github/              # GitHub Actions CI & issue/PR templates
```

---

## 2. Zero-Leak & Security Invariants

1. **No Company Data in Repo:** Never commit real Jira/Confluence URLs, company/project names, personal drive paths (`E:/...`, `C:/Users/...` with usernames), `.env`, `workspace.config.json`, `data/`, `.pfx`/`.p12`/`.cer`, or exported `*.postman_collection.json`.
2. **Isolated User Home (`%USERPROFILE%\.dev-orchestrator\`):**
   - All runtime config and user data live in `resolveAppHomeDir()` (`server/src/config.ts`), which respects `process.env.DEV_ORCHESTRATOR_HOME` and defaults to `path.join(os.homedir(), '.dev-orchestrator')`.
   - Never read or write `.env`, `workspace.config.json`, or `data/*.json` relative to `process.cwd()` in production services.
3. **Loopback Only:** `server/src/index.ts` MUST bind exclusively to `'127.0.0.1'`. Never change it to `'0.0.0.0'`.
4. **Never Expose Raw Secrets:**
   - Never return `JIRA_PAT`, `CONFLUENCE_PAT`, or `POSTMAN_API_KEY` from any HTTP endpoint. Use `maskSecret()` (`••••xxxx`) and boolean `has*` flags (`server/src/services/setup.service.ts`).
   - Always pass outbound errors and logs through `redactSecrets()` (`server/src/utils/http.ts`).

---

## 3. Git & Subprocess Safety

- **No Shell Interpolation:** All Git commands in `server/src/services/git.service.ts` MUST invoke `execFile('git', args, { shell: false })` (or equivalent argument-array execution). Never construct shell strings with `exec()` or `&&` / `;`.
- **Read-Only Conflict Checks:** Pre-push conflict detection MUST use read-only `git merge-tree` (`git.service.ts`) and never mutate the user's working tree, index, or checked-out branch.

---

## 4. Persistence, `schemaVersion` & Atomic Writes

1. **`schemaVersion` Required:** Every persisted JSON file in `data/` (`dev-notes.json`, `timers.json`, `daily-logwork.config.json`, `daily-logwork-history.json`, `daily-report.config.json`, `daily-report-drafts.json`, `scheduler-state.json`, `setup-state.json`, `wip-snapshots.json`, `api-environments.json`, `jira-sync.config.json`, `api-tests/*.json`) MUST include `schemaVersion: CURRENT_SCHEMA_VERSION` (`1`) and handle backward-compatible reading of legacy unversioned arrays/objects without crashing. New top-level `data/` files MUST also be registered in `SUPPORTED_SCHEMA_VERSIONS` (`server/src/utils/storage-guard.ts`), as `jira-sync.config.json` is.
2. **Atomic Writes:** Always use `writeJsonAtomic` / `writeTextAtomic` + `withFileLock` (`server/src/utils/json-file.ts`) when mutating files on disk so sudden power loss cannot corrupt user JSON state.

---

## 5. Test Isolation Rules

- **Never Touch Real `%USERPROFILE%\.dev-orchestrator\` in Tests:** Any test reading or writing config, `.env`, or `data/` MUST create a temporary directory (`fs.mkdtemp`) and isolate via `DEV_ORCHESTRATOR_HOME`, `loadConfig({ rootDir, homeDir, migrateLegacy: false })`, `setNotesFileForTests`, `setDailyReportDataDirForTests`, `setWipSnapshotsFileForTests`, or `dataDirOverride`, and delete the temp directory in `afterEach`/`after`.
- **TypeScript Build Parity:** Keep `server/tsconfig.json` and `server/tsconfig.build.json` passing cleanly with `strict: true` and `tsc --noEmit`. Note that test files are excluded from `server/dist/` via `tsconfig.build.json`.

---

## 6. Mandatory Verification Gate

Before concluding **any** code or documentation task, run all three checks from the repository root and confirm they exit `0`:

```bash
npm test
npm run build
npm run verify:zero-leak
```
