# Project Status

This document tracks what is **verified and shipped** in the latest stable release (**`v1.2.12`**) and what remains planned for upcoming releases.

---

## Verified & Shipped on `main` (`v1.2.12` Stable — Latest)

All capabilities below are implemented across `server/src/`, `client/src/`, `desktop/src/`, `scripts/`, and `.github/workflows/`, and verified by `npm test` (**536/536 tests passing across 139 suites**: 324 server + 168 client + 44 desktop), `npm run build`, `npm run desktop:build`, `npm run verify:zero-leak`, and live smoke tests (**ST-05**, **ST-07**, **ST-10** PASS):

| Area | Status | Notes |
|---|---|---|
| **Core Architecture** | Shipped | Single-Server Mode on `127.0.0.1`, JSON `404` for unknown `/api/*`, `%USERPROFILE%\.dev-orchestrator\` user-home storage (`schemaVersion: 2`), non-destructive auto-migration (incl. `deduplicateWorkspaceRepos()` on `workspace.config.json`), Downgrade Storage Guard (`409 SCHEMA_VERSION_TOO_NEW` + in-app 1-click update & install-over), Diagnostics Bundle with multi-layer secret redaction |
| **Build Stamp & Onboarding** | Shipped | MIT `LICENSE`, `scripts/generate-build-info.mjs`, `GET /api/about`, 3-step `ConnectWizard` (`scroll-stable` root scroll + collapsible Git Repo cards + collision-free repo ID validation), hot-reload `.env` & `workspace.config.json`, `desktop-version-floor.json` SemVer guard |
| **Task Pack, Git & API Test** | Shipped | Jira + Parent + Confluence `export_view` → Markdown, attachments + `Ctrl+V` images, safe branch creation (`feature\|bugfix\|hotfix`), row-isolated `TaskPackBuilder` repo selection (`rowKey` / `updateRepoFormAt`), Pre-Push `git merge-tree` conflict check, Swagger diff matching, Postman v2.1 import/export, Quick Task Audit |
| **Daily Report, Logwork 9h & Handoff** | Shipped | Morning report & triage, 9h allocator + batch submit/undo, `PUT /worklog/:id` + inline QA handoff & assignee search, `activeSubmissions` guard, unified `ensureJiraDcTimestamp` (`DO-026`), 52-week Activity Heatmap, End-of-Day Shutdown Check, WIP Snapshots |
| **Polish, Showcase & Docs (`v1.1.0`: `DO-007`, `DO-009`, `DO-026`)** | Shipped | Refreshed 4 clean `ACME-1042` showcase screenshots + `social-preview.png`, verified doc links (`README.md`, `install-guide.md`, `documentation-map.md`), 10 standardized GitHub Topics, consolidated `+0700` worklog timestamp normalization & round-trip test |
| **Leader Execution Cockpit (`v1.2.0` Phase 1–3: `DO-010` → `DO-018`)** | Shipped | `/rest/api/2/mypermissions?projectKey=<KEY>` 3-tier capability detection, Team Hub, BA Triage Queue, Capacity Radar, Team Logwork 9h Compliance, Bottleneck & Stale Radar, `Needs Leader Action` filter, Standup/EOD Digest 1-click, Scope Creep & Sprint Health Bar, external QA handoff tracking (`WAS IN` + fallback) & open-sprint toggle |
| **Execution Notebook (`v1.2.5`: `DO-034` → `DO-038`)** | Shipped | Unified `Dev Notes` & `Quick Note` (`Ctrl+Alt+N` global hotkey window on Windows, `NotesContext`), Grok Build `SlidingTabs` lifecycle (`Hôm nay` / `Theo Task` / `Sổ tay` / `Lưu trữ`), `DevNote` v2 schema with 1-way `.md` export under `data/notes/`, Vietnamese accent-insensitive RAM FTS, Context Switch Breadcrumbs, 1-click Task Pack / Worklog / QA links, 2-level Secret Guard (`secret-guard.ts`), `DevNotesIcon` Slash Note Card |
| **Execution Assistant & Daily QoL (`v1.2.6`: `DO-042` → `DO-047`)** | Shipped | Local Zero-Chat Co-Pilot Engine (`note-assistant.ts`), Slash Action Commands (`/log`, `/qa`, `/pack`, `/find`), `onPaste` Smart Intake (checklist `- [ ]`, stacktrace Debug template, Secret Guard), `ExecutionAssistantWidget` on `OverviewPage`, `ShutdownCheckModal` 1-Click Fix, `Ctrl+V` screenshot attachments (`data/notes/attachments/`), `[[KEY-123]]` reverse Backlinks, and Workspace `US (Story)` / `Sub-task` / `Task` / `Bug` badges + `Ẩn US` filter & logwork guard |
| **US Sub-task Breakdown, Merge & Short Git Branches (`v1.2.7`–`v1.2.9`)** | Shipped | Dedicated **`Phân rã US`** (`Alt+5`) Workspace tab, Jira DC `createmeta`, 2-way `.ai/tasks/` auto-sync, Draft Merge & Split (never emitting `0m`), **Merge Existing Jira Sub-tasks** (keep Target or create new Target, preserve `remainingEstimate`, safe transition close + dynamic `issueLinkType`, partial-failure safety), configured 1-day max task guard (`dailyTargetHours`), and compact `buildBranchSlug()` + `Chung US` presets in `TaskPackBuilder` |
| **Self-Verifying Task Pack Engine (`v1.2.12`)** | Shipped | Isolated `data/repo-runtime.json` (`schemaVersion: 1`, `workspace.config.json` v2 untouched), read-only manifest auto-detector (`.NET` multi-project + `launchSettings.json` + `hasUnitTests`, `Angular` + `proxy.conf.json`, `React Vite`, `CRA PORT=`-only, `Next.js`, `Flutter`, `Expo`/`RN`, `.NET MAUI`, `Android Native`), 3-profile `kickoff-prompt.md` (`light`/`standard`/`strict` + Bug `Reproduce First` + Windows `MSB3027`/`CS2012` + Mobile Vision Audit), `verification-report.md` reader & screenshot lightbox gallery (`X-Content-Type-Options: nosniff`), full Demo Mode support |
| **Electron Desktop & App Update UX (`DO-041`)** | Shipped | NSIS Windows `.exe`, embedded `index.cjs`, Boot Watchdog, System Tray & DND, `electron-updater` (`Stable | Beta` channels, `deferred-busy` Jira submission lock, `installLaterOnQuit`, `justUpdatedFromVersion` welcome banner, direct update & install-over across `AboutModal`, `UpdateChangelogModal`, `OverviewPage`, `Sidebar`, `Settings`, and `StorageGuardScreen`) |
| **Release Tooling & CI** | Shipped | `scripts/sign-and-hash.ps1`, `scripts/verify-zero-leak.mjs`, GitHub Actions CI (`windows-latest`), `.github/workflows/release.yml` (Authenticode `.pfx`, `SHA256SUMS.txt`, GitHub Release publish) & GitHub Pages `latest-release.json` |

---

## Verified Smoke Tests (`v1.2.5`)

| ID | Scope | Status | Verification Summary |
|---|---|---|---|
| **ST-05** (`DO-008`) | `electron-updater` & App Update UX (`DO-041`) | **PASS** | Verified real Windows desktop upgrade flow, delta/installer download, automatic `data/` backup, and in-app update controls |
| **ST-07** (`DO-010`–`DO-018`) | Leader Execution Cockpit on Jira DC `9.17.5` | **PASS** | Verified `/mypermissions?projectKey=<KEY>`, consolidated JQL batching, `WAS IN` QA tracking, Team Logwork 9h Compliance, and Standup/EOD Digest |
| **ST-10** (`DO-034`–`DO-038`) | Execution Notebook Desktop Workflow | **PASS** | Verified global `Ctrl+Alt+N` overlay focus return to IDE, 1-way `.md` export in `data/notes/`, Context Switch Breadcrumbs, and 2-level Secret Guard |
