# Project Status

This document tracks what is **verified and shipped**, what is **in beta testing (`v1.2.5-beta.1`)**, and what remains **planned** for upcoming releases.

---

## Current Beta Release Candidate (`1.2.5-beta.1` on `main`)

All capabilities below are implemented across `server/src/`, `client/src/`, `desktop/src/`, `scripts/`, and `.github/workflows/`, and verified by `npm test` (**448/448 tests passing across 122 suites**: 272 server + 132 client + 44 desktop), `npm run build`, `npm run desktop:build`, and `npm run verify:zero-leak`:

| Area | Status | Notes |
|---|---|---|
| **Core Architecture** | Shipped | Single-Server Mode on `127.0.0.1`, JSON `404` for unknown `/api/*`, `%USERPROFILE%\.dev-orchestrator\` user-home storage (`schemaVersion: 2`), non-destructive auto-migration, Downgrade Storage Guard (`409 SCHEMA_VERSION_TOO_NEW`), Diagnostics Bundle with multi-layer secret redaction |
| **Build Stamp & Onboarding** | Shipped | MIT `LICENSE`, `scripts/generate-build-info.mjs`, `GET /api/about`, 3-step `ConnectWizard`, hot-reload `.env` & `workspace.config.json`, `desktop-version-floor.json` SemVer guard |
| **Task Pack, Git & API Test** | Shipped | Jira + Parent + Confluence `export_view` → Markdown, attachments + `Ctrl+V` images, safe branch creation (`feature\|bugfix\|hotfix`), Pre-Push `git merge-tree` conflict check, Swagger diff matching, Postman v2.1 import/export, Quick Task Audit |
| **Daily Report, Logwork 9h & Handoff** | Shipped | Morning report & triage, 9h allocator + batch submit/undo, `PUT /worklog/:id` + inline QA handoff & assignee search, `activeSubmissions` guard, unified `ensureJiraDcTimestamp` (`DO-026`), 52-week Activity Heatmap, End-of-Day Shutdown Check, WIP Snapshots |
| **Polish, Showcase & Docs (`v1.1.0`: `DO-007`, `DO-009`, `DO-026`)** | Shipped | Refreshed 4 clean `ACME-1042` showcase screenshots + `social-preview.png`, verified doc links (`README.md`, `install-guide.md`, `documentation-map.md`), consolidated `+0700` worklog timestamp normalization & round-trip test |
| **Electron Desktop Shell & Auto-Update UX (`DO-041`)** | Beta Testing (`v1.2.5-beta.1`) | NSIS Windows `.exe`, embedded `index.cjs`, Boot Watchdog, System Tray & DND, `electron-updater` (`stable`/`beta` channels, `deferred-busy` Jira submission lock, `installLaterOnQuit`, `justUpdatedFromVersion` welcome banner, inline update controls in `AboutModal`, `UpdateChangelogModal`, `OverviewPage` & `Sidebar`) |
| **Leader Board Phase 1–3 (`DO-010` → `DO-018`)** | Beta Testing (`v1.2.5-beta.1`) | `/rest/api/2/mypermissions?projectKey=<KEY>` 3-tier capability detection, Team Hub, BA Triage Queue, Capacity Radar, Team Logwork 9h Compliance, Bottleneck & Stale Radar, `Needs Leader Action` filter, Standup/EOD Digest 1-click, Scope Creep & Sprint Health Bar, external QA handoff tracking (`WAS IN`) & open-sprint toggle |
| **Execution Notebook (`v1.2.5`: `DO-034` → `DO-038`)** | Beta Testing (`v1.2.5-beta.1`) | Unified `Dev Notes` & `Quick Note` (`Ctrl+Alt+N` global hotkey window on Windows, `NotesContext`), Grok Build `SlidingTabs` lifecycle (`Hôm nay` / `Theo Task` / `Sổ tay` / `Lưu trữ`), `DevNote` v2 schema with 1-way `.md` export under `data/notes/`, Vietnamese accent-insensitive RAM FTS, Context Switch Breadcrumbs, 1-click Task Pack / Worklog / QA links, 2-level Secret Guard (`secret-guard.ts`), `DevNotesIcon` Slash Note Card |
| **Release Tooling & CI** | Shipped | `scripts/sign-and-hash.ps1`, `scripts/verify-zero-leak.mjs`, GitHub Actions CI (`windows-latest`), `.github/workflows/release.yml` (Authenticode `.pfx`, `SHA256SUMS.txt`, GitHub Release publish) & GitHub Pages `latest-release.json` |

---

## Pending Smoke Tests & Release Verification (`v1.2.5-beta.1`)

| ID | Scope | Status | Verification Goal |
|---|---|---|---|
| **ST-05** (`DO-008`) | `electron-updater` Beta Upgrade Loop | Pending | Upgrade real signed Windows installer (`v1.0.x` → `v1.2.5-beta.1` on `beta` channel), verify delta/installer download, automatic `data/` backup & `Dev Notes` persistence |
| **ST-07** (`DO-010`–`DO-018`) | Leader Board on Company Jira DC `9.17.5` | Pending | Verify `/mypermissions?projectKey=<KEY>`, JQL batching, `WAS IN` fallback/results, Team Logwork Compliance, and Standup/EOD Digest against live Jira Data Center |
| **ST-10** (`DO-034`–`DO-038`) | Execution Notebook Desktop Workflow | Pending | Verify global `Ctrl+Alt+N` overlay focus return to IDE, `data/notes/*.md` sync, Context Switch Breadcrumb restore, `ApiTestPanel` Debug Recipe redaction & `AboutModal` update UX (`DO-041`) |
