---
description: Core Antigravity project memory entrypoint, navigation index, and working rules for Dev Orchestrator.
---

# GEMINI.md — Dev Orchestrator Project Memory

This file is the **always-on memory entrypoint** for AI agents working on **Dev Orchestrator** (`v1.2.5` Stable).
Hard security, Git, persistence, and verification invariants live in [AGENTS.md](./AGENTS.md) and are **always mandatory**; this file indexes the structured **Memory Bank** and high-signal engineering context so you do not have to re-discover the codebase every session.

---

## 1. Project Snapshot

- **What it is:** Local-first TypeScript monorepo (`server/`, `client/`, `desktop/`) unifying Jira Data Center, Confluence, local Git, Swagger/Postman API Testing, Daily Report, Daily Logwork 9h, Dev Notes / Quick Note (`Ctrl+Alt+N`), Jira Live Sync (SSE), and Leader Execution Cockpit.
- **Runtime:** Single-Server Mode (`Express` on `127.0.0.1:3456` serving `/api/*` + `client/dist`) and optional Windows x64 Electron desktop shell (`desktop/`, Electron `35.7.5`, System Tray, `electron-updater`).
- **Storage:** Strictly isolated outside the repo at `%USERPROFILE%\.dev-orchestrator\` (`DEV_ORCHESTRATOR_HOME` override), guarded by `schemaVersion` (`server/src/utils/storage-guard.ts`) and atomic writes (`server/src/utils/json-file.ts`).
- **Source of Truth Order:** `Code & Tests` > `AGENTS.md` / `DESIGN.md` > `docs/*` > `.agents/memory/*` > `README.md` / `CHANGELOG.md`.

---

## 2. Memory Bank Index (Read On-Demand)

Read only the memory files relevant to your current task to stay lean on context:

| Memory File | Purpose | When to Read |
|---|---|---|
| [.agents/memory/active-context.md](./.agents/memory/active-context.md) | Current release state (`v1.2.5`), test counts, recent milestones, open follow-ups | At the start of any multi-step task or session handoff |
| [.agents/memory/project-brief.md](./.agents/memory/project-brief.md) | Product vision, 6 daily workflows, Leader Cockpit, Execution Notebook | When planning new features or UX flows |
| [.agents/memory/architecture-map.md](./.agents/memory/architecture-map.md) | Verified map of `server/` routes/services/schemas, `client/` UI/hooks, `desktop/` shell & scripts | Before modifying backend services, schemas, frontend pages, or Electron IPC |
| [.agents/memory/decisions.md](./.agents/memory/decisions.md) | Architectural Decision Records (ADRs) explaining *why* constraints exist | Before refactoring core patterns, storage, sync, Git, or UI contracts |
| [.agents/memory/gotchas.md](./.agents/memory/gotchas.md) | Hard-won pitfalls (explicit test lists, Jira DC timestamps, Windows locks, PowerShell commits, Zero-Leak) | Before writing tests, migrations, Git/Jira integrations, or releases |

Scoped domain rules live in `.agents/rules/`:
- [backend-storage-security.md](./.agents/rules/backend-storage-security.md) — Backend persistence, schema guard, Jira/Git safety
- [frontend-design.md](./.agents/rules/frontend-design.md) — Grok Monochrome UI contract (`DESIGN.md`) & React patterns
- [desktop-release.md](./.agents/rules/desktop-release.md) — Electron shell, updater invariants, version floor & releases

Memory maintenance runbook: [.agents/skills/project-memory/SKILL.md](./.agents/skills/project-memory/SKILL.md).

---

## 3. High-Signal Quick Recall (Never Forget)

1. **Explicit Test Registration:** `server/package.json`, `client/package.json`, and `desktop/package.json` list every `*.test.ts` file explicitly in their `test` script (`tsx --test ...`). A new test file will **NOT** run unless you add it to the workspace `package.json`.
2. **Schema Versions (`server/src/utils/storage-guard.ts`):** Default is `v1`, while `workspace.config.json`, `dev-notes.json`, and `desktop-settings.json` are `v2`. Every new top-level `data/*.json` file MUST be registered in `SUPPORTED_SCHEMA_VERSIONS` and written via `writeJsonAtomic` + `withFileLock`.
3. **Zero-Leak Discipline:** Never commit or write personal drive paths, real Jira/Confluence URLs, company names, or real PATs anywhere—including `.agents/memory/`. Always use placeholder data (`ACME-1042`, `jira.example.com`) and `%USERPROFILE%\.dev-orchestrator\`.
4. **Loopback & Subprocess Safety:** Server binds exclusively to `127.0.0.1`. All Git commands use `execFile('git', args, { shell: false })`. Conflict checks use read-only `git merge-tree`.
5. **UI Contract:** Follow [DESIGN.md](./DESIGN.md) (`90/8/2` Grok Monochrome, flat surfaces, `lucide-react` `strokeWidth={1.5}`, `tabular-nums`, Warm Paper `#FFFDF8` reserved solely for `FloatingNoteAssistant`).
6. **Verification Gate:** Run and confirm exit code `0` before finishing any task:
   - `npm test`
   - `npm run build`
   - `npm run desktop:build` (required whenever `desktop/`, `server/` runtime bundle, or release tooling changes)
   - `npm run verify:zero-leak`
7. **Commits on Windows:** Conventional Commits + SSH signed commits (`git commit -S`). On PowerShell 5.1, pass multi-line commit messages via `-F <file>`.

---

## 4. Keeping Memory Alive

Update `.agents/memory/` (following [.agents/skills/project-memory/SKILL.md](./.agents/skills/project-memory/SKILL.md)) whenever you:
- Ship a feature, add routes/services/storage files, or change `schemaVersion` -> update `architecture-map.md` and `active-context.md`.
- Make a lasting architectural trade-off -> append a concise ADR to `decisions.md`.
- Hit and solve a non-obvious bug or platform quirk -> record it in `gotchas.md`.
- Bump a release version -> sync `active-context.md` and `GEMINI.md` version snapshot.
