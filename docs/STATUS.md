# Project Status

This document tracks what is **verified and shipped** on `main` versus what is **planned** for upcoming phases.

---

## Verified on `main` (`v1.0.0`)

All capabilities below are implemented in `server/src/`, `client/src/`, and `scripts/`, and verified by `npm test` (**114/114 tests passing across 47 suites**) and `npm run build`:

| Area | Status | Notes |
|---|---|---|
| **Core Architecture** | Shipped | Single-Server Mode on `127.0.0.1`, JSON `404` for unknown `/api/*`, `%USERPROFILE%\.dev-orchestrator\` user-home storage (`schemaVersion: 1`), one-time non-destructive legacy migration |
| **Build Stamp & Licensing** | Shipped | MIT `LICENSE`, `scripts/generate-build-info.mjs`, `GET /api/about`, `X-Dev-Orchestrator-Version` header, Task Pack HTML stamp, `AboutModal` |
| **Onboarding & Hot-Reload** | Shipped | 3-step `ConnectWizard`, live Jira/Confluence/Git validation, hot-reload `.env` & `workspace.config.json` without restart, `maskSecret()` redaction |
| **Task Pack & Git** | Shipped | Jira + Parent + Confluence `export_view` → Markdown, Jira attachments + `Ctrl+V` images, `spec.md` & `kickoff-prompt.md`, safe branch creation (`feature\|bugfix\|hotfix`) |
| **API Test & Postman v2.1** | Shipped | Swagger diff matching, Local/Staging environments, 1-click token fetch, CORS-free proxy (`ALLOW_SELF_SIGNED_SSL`), Staging write warning, cURL & Postman v2.1 import/export, optional Postman Cloud sync |
| **Pre-Push Conflict & QA Handoff** | Shipped | Read-only `git merge-tree` conflict detection, auto-generated QA handoff comment with API test evidence, auto Original Estimate & Jira transition |
| **Quick Task Audit** | Shipped | Done task toggle in `TaskInbox`, 4-point checks (`Staging · Logwork · QA · API`), `git fetch` staging check, safe `git branch -d` cleanup |
| **Daily Report, Logwork 9h & Notes** | Shipped | Morning report & triage, 9h allocator + batch submit/undo, Sprint report, 52-week Activity Heatmap, `FloatingNoteAssistant`, `DevNotesPage`, WIP Snapshots, Shutdown Check |
| **Release Tooling & CI** | Shipped | `scripts/sign-and-hash.ps1`, `scripts/verify-zero-leak.mjs`, GitHub Actions CI (`windows-latest`), Issue/PR templates |

---

## Roadmap (Planned — Not Yet Implemented)

| Phase | Target | Planned Scope |
|---|---|---|
| **Phase 3 — Electron Desktop Shell** | `v1.1.0` (branch `feat/desktop-electron`) | Native Windows `.exe` installer via `electron-builder`, embedded Single-Server Express lifecycle, System Tray quick actions, single-instance lock |
| **Phase 4 — Auto-Update via GitHub Releases** | `v1.2.0` | `electron-updater` reading published GitHub Releases + `SHA256SUMS.txt` verification + signed `.exe` pipeline |
