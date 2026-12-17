# Active Context — Dev Orchestrator

> **Living file:** Update this file at the end of meaningful features, fixes, or releases. Keep it concise, factual, and Zero-Leak clean.

## Current Baseline
- **Latest Stable Release:** `v1.2.5` (shipped on `main`, commit `bd0e358`, 2026-12-14)
- **Release Floor:** `minSupportedVersion: 1.0.0`, `minAutoUpdateVersion: 1.0.0` (`desktop-version-floor.json`)
- **Verified Test Suite:** `448/448` tests passing across `122` suites (`272` server + `132` client + `44` desktop)
- **Verified Live Smoke Tests:**
  - `ST-05` (`DO-008`, `DO-041`): Desktop auto-update, `data/` backup, in-app update controls — PASS
  - `ST-07` (`DO-010`–`DO-018`): Leader Execution Cockpit on Jira DC `9.17.5` — PASS
  - `ST-10` (`DO-034`–`DO-038`): Execution Notebook & global `Ctrl+Alt+N` Quick Note — PASS

## Recently Shipped Highlights (`v1.2.0` -> `v1.2.5`)
- **Leader Execution Cockpit (Phase 1–3):** `/mypermissions` 3-tier capability detection, Team Hub, BA Triage Queue, Capacity Radar, Team Logwork 9h Compliance, Bottleneck & Stale Radar, 1-click Standup/EOD Digest, Scope Creep & Sprint Health Bar.
- **Execution Notebook (`Dev Notes` & `Quick Note`):** Unified `NotesContext`, global `Ctrl+Alt+N` frameless Electron window (`desktop-settings.json` v2), `DevNote` v2 schema + 1-way `.md` export under `data/notes/`, Vietnamese RAM FTS, 2-level Secret Guard.
- **Unified App Update UX (`DO-041`):** Direct in-app update & install-over across `AboutModal`, `UpdateChangelogModal`, `OverviewPage`, `Sidebar`, `AutoConfigSettingsPage`, and `StorageGuardScreen` + `deferred-busy` lock.
- **AI Project Memory System (2026-12-17):** Added `GEMINI.md`, `.agents/memory/*`, `.agents/rules/*`, and `.agents/skills/project-memory/SKILL.md`; synced `AGENTS.md` schema versions with `server/src/utils/storage-guard.ts`.

## Known Minor Housekeeping Items (Non-Blocking)
- `server/package.json` line 5 has a UTF-8 mojibake `author` string (`LÃƒÂª Trung HiÃ¡ÂºÂ¿u`) compared to root/`client`/`desktop` `package.json` — clean up in a future `chore` commit if desired.
- `docs/architecture.md` Section 2 still mentions `schemaVersion: 1` for `workspace.config.json` and `dev-notes.json` (actual code in `storage-guard.ts` is `v2` for `workspace.config.json`, `dev-notes.json`, and `desktop-settings.json`) — sync when touching `docs/architecture.md`.

## In-Flight / Next Focus
- *(None currently active — ready for next milestone/task.)*
