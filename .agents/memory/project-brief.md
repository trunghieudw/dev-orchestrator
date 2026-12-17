# Project Brief — Dev Orchestrator

## Mission
Unify a developer's entire daily engineering loop—Jira Data Center, Confluence specs, multi-repo local Git, Swagger/Postman API testing, Daily Report, 9-hour Daily Logwork, Dev Notes / Quick Note, and Team Leader tracking—into a **single local-first, zero-telemetry monochrome workspace** running strictly on `127.0.0.1`.

## Target Environment & Constraints
- **Primary OS:** Windows x64 (NSIS `.exe` desktop installer via Electron `35.7.5` + System Tray + global hotkeys), also runnable from source on Node.js `>= 20`, npm `>= 10`, Git `>= 2.38`.
- **Integrations:** Jira Data Center (REST v2 + PAT), Confluence Data Center (`export_view` HTML -> GFM Markdown), local Git repos, Swagger/OpenAPI endpoints, optional Postman Cloud / v2.1 collections.
- **Privacy & Security:** 100% local-first, zero telemetry, loopback-only (`127.0.0.1`), user secrets/data isolated in `%USERPROFILE%\.dev-orchestrator\` (`DEV_ORCHESTRATOR_HOME` override).

## Core Daily Workflows
1. **Morning Daily Report & Triage:** Aggregates yesterday (Jira Done + local Git commits + Jira worklogs + completed Dev Notes), triages open issues (`In Progress`, `Bugs & Re-open`, `Sprint To Do`), 1-click Pick & Start, Confluence standup export.
2. **Task Workspace + API Test & Postman v2.1:** Pulls Jira issue + parent + Confluence specs + attachments + `Ctrl+V` images -> exports `spec.md` & `kickoff-prompt.md`; creates safe `feature|bugfix|hotfix/<KEY>-<slug>` branches (supporting per-repo base branches); Swagger diff discovery, Local/Staging proxy, Postman v2.1 import/export.
3. **Pre-Push Conflict Check & Smart QA Handoff:** Read-only `git merge-tree` conflict simulation; structured QA handoff comment, auto Original Estimate, status transition + reporter/reviewer assignment.
4. **Quick Task Audit (4-Point Sign-Off):** Audits Done tasks across Staging merge, Worklog coverage, QA Handoff comment, and API Test pass status; live `git fetch` ancestry verification; safe `git branch -d`.
5. **Daily Logwork 9h + Execution Notebook + Shutdown Check:**
   - 9h workday allocator across work blocks, timers, Git commits, `In Progress` issues, and notes; batch submit + undo + inline worklog edit + post-logwork handoff.
   - Unified `Dev Notes` & frameless `Quick Note` (`Ctrl+Alt+N`), `DevNote` v2 with 1-way `.md` export under `data/notes/`, Vietnamese accent-insensitive RAM FTS, 2-level Secret Guard, Context Switch Breadcrumbs.
   - Multi-repo WIP snapshots (branch + stash + timers) & end-of-day Shutdown Check.
6. **Jira Live Sync & Leader Execution Cockpit:**
   - Delta JQL polling (`updated >= "-Nm"`) + SSE (`GET /api/events/stream`) + In-app Notification Bell Inbox + native Windows toasts with DND and click-to-open.
   - Leader Cockpit (`Team Hub`): 3-tier `/mypermissions` detection, BA Triage Queue, Team Workload Matrix & Capacity Radar, Team 9h Logwork Compliance, Bottleneck & Stale Radar, Standup/EOD Digest, Scope Creep & Sprint Health.

## Source-of-Truth Hierarchy
1. Runtime Code & Unit Tests (`server/src/`, `client/src/`, `desktop/src/`, `scripts/`)
2. Engineering & Visual Contracts (`AGENTS.md`, `DESIGN.md`)
3. Architecture, Development & Status Docs (`docs/architecture.md`, `docs/development.md`, `docs/STATUS.md`)
4. AI Memory Bank (`.agents/memory/*`, `GEMINI.md`)
5. Overview & Changelog (`README.md`, `CHANGELOG.md`)
