# Changelog

All notable changes to **Dev Orchestrator** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- Repository documentation suite (`README.md`, `DESIGN.md`, `AGENTS.md`, `docs/*`, `CONTRIBUTING.md`, `SECURITY.md`).
- Automated Zero-Leak verification gate (`scripts/verify-zero-leak.mjs`) and GitHub Actions CI (`.github/workflows/ci.yml`).
- Brand assets organized under `assets/brand/` and screenshot guide under `assets/screenshots/`.

## [1.0.0] - 2026-12-03

### Added
- **User-Home Storage & Safe Migration:** Relocated `.env`, `workspace.config.json`, and `data/` to `%USERPROFILE%\.dev-orchestrator\` (`DEV_ORCHESTRATOR_HOME` override supported), with one-time non-destructive legacy migration and `schemaVersion: 1` across persisted JSON files.
- **Single-Server Mode (`127.0.0.1`):** Express serves both `/api/*` and compiled `client/dist` static SPA on a single loopback port (`3456` default), returning JSON `404` for unknown `/api/*` routes.
- **Release Metadata & Build Stamp:** Added MIT `LICENSE`, synchronized `v1.0.0` metadata, `scripts/generate-build-info.mjs` (`server/dist/build-info.json`), `GET /api/about`, `X-Dev-Orchestrator-Version` response header, Task Pack HTML footer stamp, and Grok-style `AboutModal` accessible from the Sidebar popover.
- **Authenticode & SHA-256 Tooling:** Added `scripts/sign-and-hash.ps1` (`npm run sign:release`, `npm run verify:release`).
- **Core Product Suite:**
  - Welcome Onboarding Wizard & Hot-Reload PATs (`JIRA_PAT`, `CONFLUENCE_PAT`, `POSTMAN_API_KEY`).
  - Task Workspace (`Task Pack & Git`, `API Test & Postman v2.1`, `Logwork & Handoff`, `Quick Task Audit` 4-point sign-off).
  - Pre-Push read-only conflict simulation (`git merge-tree`).
  - Morning Daily Report & Triage (Jira + Git + Notes + Confluence formatting).
  - Daily Logwork 9h planner, batch submit + undo, Sprint Report, and 52-week Activity Heatmap.
  - Contextual `FloatingNoteAssistant`, `DevNotesPage`, Emergency WIP Context Switch, and End-of-Day Shutdown Check.
