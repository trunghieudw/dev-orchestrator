# Changelog

All notable changes to **Dev Orchestrator** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

_No unreleased changes._

## [1.0.1-beta.1] - 2026-12-04

### Added

- `client/src/utils/repo-form.test.ts` covers the repo merge logic (add, remove, keep user edits on rename/move, branch-type suggestion, server order).

### Fixed

- **Task Pack & Git repo list:** Repos added or removed in the setup wizard now show up right away in the open task's `Cấu hình Task Pack & Git` section, without reopening the task. Saving the wizard or pressing sidebar Refresh reloads the open task context in the background. Branch name, commit prefix, selection, and `allowDirty` edits are kept for existing repos (matched by `id`).

### Changed

- **Release assets:** `.github/workflows/release.yml` now uploads only `release/latest.yml` and `release/beta.yml` instead of `release/*.yml`, so electron-builder's internal `builder-debug.yml` is no longer published or listed in `SHA256SUMS.txt`.
- **Lockfile:** `package-lock.json` now records the pinned `electron` `35.7.5` spec from `desktop/package.json`.

## [1.0.0] - 2026-12-03

### Added

- **User-Home Storage & Safe Migration:** Relocated `.env`, `workspace.config.json`, and `data/` to `%USERPROFILE%\.dev-orchestrator\` (`DEV_ORCHESTRATOR_HOME` override supported), with one-time non-destructive legacy migration and `schemaVersion: 1` across persisted JSON files.
- **Single-Server Mode (`127.0.0.1`):** Express serves both `/api/*` and compiled `client/dist` static SPA on a single loopback port (`3456` default), returning JSON `404` for unknown `/api/*` routes.
- **Release Metadata & Build Stamp:** Added MIT `LICENSE`, synchronized `v1.0.0` metadata, `scripts/generate-build-info.mjs` (`server/dist/build-info.json`), `GET /api/about`, `X-Dev-Orchestrator-Version` response header, Task Pack HTML footer stamp, and Grok-style `AboutModal` accessible from the Sidebar popover.
- **Authenticode & SHA-256 Tooling:** Added `scripts/sign-and-hash.ps1` (`npm run sign:release`, `npm run verify:release`).
- **Windows Desktop Shell:** `electron-builder` NSIS installer, embedded Express runner (`utilityProcess`), 15s boot health watchdog with Recovery UI, System Tray (`Alt+N`, Auto-Launch, Close-to-Tray), and Single-Instance Lock.
- **Auto-Update & Version Floor:** `electron-updater` over GitHub Releases with `stable` / `beta` channels, pre-upgrade `data/` backups (max 5), `desktop-version-floor.json` SemVer guard (local default plus remote contract), and a restart guard while Logwork submissions are active.
- **Storage Guard & Diagnostics:** Downgrade Storage Guard (`409 SCHEMA_VERSION_TOO_NEW` + `StorageGuardScreen`) and `GET /api/diagnostics` with an 80-line ring buffer and PAT/URL redaction.
- **API Test for SSO Systems:** JWT auto-refresh (`Refresh Token (SSO)`), Smart Paste for login JSON or `Bearer ...` strings, custom variables, unresolved `{{...}}` warnings, and synced method colors.
- **Direct QA Handoff:** `executeDirectHandoff` combines comment, Jira transition, and optional reassignment to the reporter (`assignToReporter`) in a single call.
- **Windows Release Pipeline:** `.github/workflows/release.yml` runs on `v*.*.*` tags or manual dispatch. It checks that the tag matches all four workspace `package.json` versions, picks the `stable` or `beta` channel, runs tests, build, `desktop:build` and Zero-Leak, optionally signs with GitHub Secrets, verifies the Authenticode signature, generates `SHA256SUMS.txt`, and publishes the GitHub Release. `ci.yml` now also runs `desktop:build`.
- **Documentation:** `docs/install-guide.md` (1-page onboarding guide), repository documentation suite (`README.md`, `DESIGN.md`, `AGENTS.md`, `docs/*`, `CONTRIBUTING.md`, `SECURITY.md`), Zero-Leak gate (`scripts/verify-zero-leak.mjs`), brand assets under `assets/brand/`, and the screenshot guide under `assets/screenshots/`.
- **Core Product Suite:**
  - Welcome Onboarding Wizard & Hot-Reload PATs (`JIRA_PAT`, `CONFLUENCE_PAT`, `POSTMAN_API_KEY`).
  - Task Workspace (`Task Pack & Git`, `API Test & Postman v2.1`, `Logwork & Handoff`, `Quick Task Audit` 4-point sign-off).
  - Pre-Push read-only conflict simulation (`git merge-tree`).
  - Morning Daily Report & Triage (Jira + Git + Notes + Confluence formatting).
  - Daily Logwork 9h planner, batch submit + undo, Sprint Report, and 52-week Activity Heatmap.
  - Contextual `FloatingNoteAssistant`, `DevNotesPage`, Emergency WIP Context Switch, and End-of-Day Shutdown Check.

### Security

- **Loopback-only CORS:** the API accepts only `127.0.0.1` / `localhost` origins on the port taken from the request `Host` header (extra dev ports only outside production).
- **PAT host guard:** a saved `JIRA_PAT` is no longer reused when the Jira URL points to a different origin; the user must enter a new PAT.
- **Safe external URLs:** the client opens and previews only `http(s):` links, Jira attachment proxy paths, and raster `data:image/*` sources (`client/src/utils/safe-url.ts`).
- **Stricter Git matching:** Task keys match on identifier boundaries with `--fixed-strings`, so `ACME-10` no longer matches `ACME-100`. Git runs with `core.quotepath=false`, the base branch comes from `defaultBaseBranch` (default `origin/staging`), and branch cleanup is refused when the current branch cannot be determined.

### Changed

- `GET /api/health?fast=1` returns a lightweight probe (`activeSubmissions`, `storageGuard`, `versionFloor`, uptime) for the desktop boot watchdog.
- UI polish: inputs keep focus while typing, the environment selector no longer jumps, and the Command Palette, Daily Report, Task Audit, and Task Pack builder were refined.
