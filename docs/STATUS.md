# Project Status

This document tracks what is **verified and shipped** versus what is **planned** for upcoming releases.

---

## Verified on `main` (`v1.0.0` Desktop + Auto-Update + Release Pipeline)

All capabilities below are implemented across `server/src/`, `client/src/`, `desktop/src/`, `scripts/`, and `.github/workflows/`, and verified by `npm test` (**164/164 tests passing across 63 suites**: 149 server + 6 client + 9 desktop), `npm run build`, `npm run desktop:build`, and `npm run verify:zero-leak`:

| Area | Status | Notes |
|---|---|---|
| **Core Architecture** | Shipped | Single-Server Mode on `127.0.0.1`, JSON `404` for unknown `/api/*`, `%USERPROFILE%\.dev-orchestrator\` user-home storage (`schemaVersion: 1`), one-time non-destructive legacy migration |
| **Build Stamp & Licensing** | Shipped | MIT `LICENSE`, `scripts/generate-build-info.mjs`, `GET /api/about`, `X-Dev-Orchestrator-Version` header, Task Pack HTML stamp, `AboutModal` |
| **Storage Guard, Floor & Diagnostics** | Shipped | Downgrade Storage Guard (`409 SCHEMA_VERSION_TOO_NEW` + `StorageGuardScreen`), `desktop-version-floor.json` SemVer evaluator, 80-line ring buffer + multi-layer PAT/URL redaction (`GET /api/diagnostics`) |
| **Onboarding & Hot-Reload** | Shipped | 3-step `ConnectWizard`, live Jira/Confluence/Git validation, hot-reload `.env` & `workspace.config.json` without restart, `maskSecret()` redaction |
| **Task Pack & Git** | Shipped | Jira + Parent + Confluence `export_view` → Markdown, Jira attachments + `Ctrl+V` images, `spec.md` & `kickoff-prompt.md`, safe branch creation (`feature\|bugfix\|hotfix`) |
| **API Test & Postman v2.1** | Shipped | Swagger diff matching, Local/Staging environments, 1-click token fetch, CORS-free proxy (`ALLOW_SELF_SIGNED_SSL`), Staging write warning, cURL & Postman v2.1 import/export, optional Postman Cloud sync |
| **Pre-Push Conflict & QA Handoff** | Shipped | Read-only `git merge-tree` conflict detection, auto-generated QA handoff comment with API test evidence, auto Original Estimate & Jira transition |
| **Quick Task Audit** | Shipped | Done task toggle in `TaskInbox`, 4-point checks (`Staging · Logwork · QA · API`), `git fetch` staging check, safe `git branch -d` cleanup |
| **Daily Report, Logwork 9h & Notes** | Shipped | Morning report & triage, 9h allocator + batch submit/undo, Sprint report, 52-week Activity Heatmap, `FloatingNoteAssistant`, `DevNotesPage`, WIP Snapshots, Shutdown Check |
| **Phase 3 — Electron Desktop Shell** | Shipped | `electron-builder` NSIS Windows `.exe`, embedded `index.cjs` Express runner (`utilityProcess`), 15s Boot Health Watchdog + Recovery UI, System Tray (`Alt+N`, Auto-Launch, Close-to-Tray), Single-Instance Lock |
| **Phase 4 — Auto-Update & Release Pipeline** | Shipped | `electron-updater` (GitHub Releases, `stable` / `beta` channels, `desktop-version-floor.json` guard, `activeSubmissions` restart guard), pre-upgrade `data/` backups (max 5), `scripts/release-win.ps1`, `scripts/install-cert.ps1`, `SHA256SUMS.txt` |
| **Release Tooling & CI** | Shipped | `scripts/sign-and-hash.ps1`, `scripts/verify-zero-leak.mjs`, GitHub Actions CI (`windows-latest`, now includes `desktop:build`), Issue/PR templates |
| **Release Workflow & Install Guide** | Shipped (untested end to end) | `.github/workflows/release.yml` (tag or manual dispatch, tag/version match check, `stable` / `beta` channel, optional Authenticode signing, `SHA256SUMS.txt`, GitHub Release publish) and the 1-page `docs/install-guide.md`. The workflow has not run against a real tag yet. |
| **Security Hardening** | Shipped | Loopback-only CORS, PAT host-reuse guard, `GET /api/health?fast=1` probe, remote `desktop-version-floor.json` contract, `safe-url` filtering for external links, boundary-aware Git task-key matching |

---

## Pending manual release steps

These steps need the maintainer's own credentials and cannot be done from the repository.

| Step | Status | Notes |
|---|---|---|
| Create the code-signing `.pfx` / `.cer` and add the GitHub Secrets `WIN_CSC_LINK_BASE64`, `WIN_CSC_KEY_PASSWORD`, `WIN_CODE_SIGN_CER_BASE64` | Not done | Without `WIN_CSC_LINK_BASE64` the workflow publishes an unsigned installer and prints a warning. |
| Push the SSH-signed tag `v1.0.0` | Not done | Triggers `release.yml`. The tag must match `version` in all four `package.json` files (currently `1.0.0`). |
| Rehearse the update path with `v1.0.1-beta.1` | Not done | Needs the four `package.json` versions bumped to `1.0.1-beta.1` first. Checks the `beta` channel and `beta.yml`. |
