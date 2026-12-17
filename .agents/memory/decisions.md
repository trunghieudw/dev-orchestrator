# Architectural Decision Records (ADRs)

Key design decisions made in **Dev Orchestrator** and the rationale behind them. Consult before altering core architecture.

---

## ADR-001: Isolated User-Home Storage (`%USERPROFILE%\.dev-orchestrator\`)
- **Decision:** All secrets (`.env`), workspace paths (`workspace.config.json`), and runtime JSON state (`data/`) live outside the Git repository via `resolveAppHomeDir()`, overridable by `DEV_ORCHESTRATOR_HOME`.
- **Why:** Prevents accidental leaks of company Jira/Confluence URLs or PATs into Git commits or compiled `dist/` bundles, and allows seamless app upgrades/reinstalls without losing user data.

## ADR-002: Single-Server Loopback Topology (`127.0.0.1`)
- **Decision:** Express binds strictly to `127.0.0.1` (never `0.0.0.0`), serving both `/api/*` (with JSON `404` isolation) and compiled `client/dist/` SPA static files.
- **Why:** Protects local PATs, personal notes, and local Git repositories from LAN exposure while eliminating extra local proxy hops in production and Electron desktop mode.

## ADR-003: Downgrade Storage Guard (`409 SCHEMA_VERSION_TOO_NEW`)
- **Decision:** Every top-level JSON file carries `schemaVersion` registered in `SUPPORTED_SCHEMA_VERSIONS` (`server/src/utils/storage-guard.ts`). On reading a newer schema version, the server refuses writes with `409 SCHEMA_VERSION_TOO_NEW` instead of overwriting or renaming to `.bak`, and the UI shows `StorageGuardScreen` with 1-click in-app update/install-over.
- **Why:** Switching between `Beta` and `Stable` channels must never silently corrupt or discard newer user schemas.

## ADR-004: Atomic File Writes + In-Process Mutex
- **Decision:** Disk mutations use `withFileLock(key, fn)` and `writeJsonAtomic` / `writeTextAtomic` (`<target>.<pid>.<ts>.tmp` -> `fs.rename` with Windows `copyFile` + `unlink` fallback).
- **Why:** Prevents truncated/corrupted JSON files on Windows crashes, sudden power loss, or concurrent requests (e.g., background scheduler + user edit).

## ADR-005: No Shell Interpolation & Read-Only Conflict Checks for Git
- **Decision:** Every Git command executes via `execFile('git', args, { shell: false })`; branch/ref inputs pass `isValidBaseRef()`; pre-push conflict checks run read-only `git merge-tree`.
- **Why:** Eliminates command injection vectors from untrusted Jira keys/summaries/branch names and guarantees conflict checks never mutate the developer's working tree or staged index.

## ADR-006: Delta JQL Polling + Local SSE (Instead of Webhooks)
- **Decision:** Jira Live Sync polls Jira Data Center with relative delta JQL (`updated >= "-Nm"` + 60s skew buffer), suppresses self-triggered edits via `recordLocalMutation()`, and pushes diffs over `GET /api/events/stream` (SSE).
- **Why:** Works on locked-down corporate networks behind VPN/firewall with zero inbound webhook setup and zero dependence on Jira profile timezone configuration.

## ADR-007: Unified `DevNote` v2 + 1-Way Markdown Export + 2-Level Secret Guard
- **Decision:** `Dev Notes` and `Quick Note` share `NotesContext` and persist in `dev-notes.json` (`schemaVersion: 2`) while exporting 1-way YAML-frontmatter `.md` files to `data/notes/{daybook,tasks,playbook}/`. `secret-guard.ts` warns locally and mandates server-side redaction before any external export (Task Pack, Jira comments, Diagnostics).
- **Why:** Gives developers portable Markdown files and instant Vietnamese RAM FTS without dual-write conflict complexity, while preventing accidental credential leakage into Jira or AI prompts.

## ADR-008: Grok Monochrome `90/8/2` Contract + Warm Paper Exception
- **Decision:** Main workspace strictly follows monochrome flat surfaces (`DESIGN.md`, no heavy shadows). Only `FloatingNoteAssistant` uses warm paper (`#FFFDF8` / `#E5DFD3`).
- **Why:** Keeps high-density engineering views visually calm and legible while making fleeting scratchpad notes immediately distinguishable from structured Jira/Git state.

## ADR-009: Explicit Workspace Test File Lists
- **Decision:** Each workspace `package.json` (`server/`, `client/`, `desktop/`) enumerates its `*.test.ts` files explicitly in `scripts.test` (`tsx --test ...`).
- **Why:** Deterministic cross-platform execution on Windows PowerShell / CI without glob expansion inconsistencies across shells. (Trade-off: new test files MUST be added manually to `package.json`.)

## ADR-010: `activeSubmissions` Restart Guard for Auto-Updater
- **Decision:** Long/mutating Jira operations (worklog create/edit/delete, batch logwork, undo, direct handoff) register with `activeSubmissions` (`server/src/utils/active-submissions.ts`), causing `DesktopUpdater` to defer restarts (`deferred-busy`).
- **Why:** Prevents an auto-update restart from aborting an in-flight Jira worklog or transition mid-request.
