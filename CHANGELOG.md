# Changelog

All notable changes to **Dev Orchestrator** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.0-beta.3] - 2026-12-29

### Added & Changed

- **Live Task Radar & Event Watchers (`DO-078`):**
  - Added read-only `automationLevel` (`copilot` | `smart_auto`) and `radar` configuration in `workflow-policy.ts` (`schemaVersion: 1` preserved).
  - Added Windows lock-resilient (`EBUSY`/`EPERM`/`ENOENT`) and `secret-guard.ts`-filtered AI artifact reader (`verification-report.ts`) plus `TaskPipelineService` (`task-pipeline.service.ts`, `/api/pipeline/*`) with 90s RAM cache, `<= 3` repo scan concurrency cap, 2.5s artifact watcher (`stop()` cleanup + visibility throttling), and `jira:sync-events` event-hub integration.
  - Added `DeliveryRadarPage` (7-column pipeline view, 5 bottleneck filter chips, `Active` / `Done & Cleanup` tabs, multi-repo BE/FE row expansion, and 1-click Next Best Action into `ActionReviewDrawer`), single-`EventSource` SSE `CustomEvent` forwarding in `useJiraLiveSync`, `Sidebar` badge & `CommandPalette` entry, and `ACME-2041`..`ACME-2046` Demo Mode support.
- **`ActionReviewDrawer` Lifecycle Hardening (`R-20`):**
  - Added `action-review-drawer-state.ts` to reset transient Git/MR action banners (`dualMrsResult`, `replaceStagingResult`, and Git Guardrails transient results) when closing the drawer (`!open`) as well as on `issueKey` changes, while preserving persisted MR links from `state.gitlab` and `state.manifest`.
- **Synced Stable `main` Improvements (`v1.2.15` `DO-079` & `v1.2.16` `DO-080`):**
  - Merged `Task` & `Bug` Sub-task Breakdown (`Alt+5`), `DEV_FLOW.md` breakdown prompt conventions, Workspace `Theo US` hierarchy grouping (`Ở Inbox` indicator), and Bundled/Batch Sub-task Task Pack export (`Gộp chung 1 Pack` & `Xuất rời từng Sub-task`).

## [1.3.0-beta.2] - 2026-12-25

### Added

- **Diverged Develop Flow (`-dev` Cherry-Pick + Draft Staging MR + `-staging` + Pre-Undraft Audit):**
  - Added `workflowMode` (`standard` | `diverged_dev_draft`), `mrTitleFormat` (`bracket` | `dash`), `devBranchSuffix` (`-dev`), `stagingConflictSuffix` (`-staging`), `story.readyForStaging`, and `buildDivergedDevDraftPreset()` in `workflow-policy.ts` (`schemaVersion: 1` preserved).
  - Added safe `execFile('git', args, { shell: false })` Git Engine helpers (`inspectStagingDevelopDependency`, `syncCherryPickDevBranch` with `git cherry` Re-Open sync & `CONFLICT_IN_PROGRESS` safe-stop, `createStagingConflictBranch`, `evaluatePreUndraftAudit` checking 4a/4b/4c + `.NET`/`FE` reminders).
  - Added GitLab Draft MR flow (`Draft:` prefix, `undraftMergeRequest`, `closeMergeRequest`, `createDualMrsAction`, `undraftStagingMrAction`, `replaceStagingMrWithConflictBranchAction`), AI Agent rules in `kickoff-prompt.md`, UI controls in `WorkflowPolicySettingsSection` & `ActionReviewDrawer` (resetting transient state on `issueKey` change and drawer close), and full `ACME-*` Demo Mode support.

## [1.3.0-beta.1] - 2026-12-23

### Added

- **Enterprise Delivery Lifecycle (`DO-067` → `DO-076`):**
  1. **Enterprise Policy Engine, Release Manifests, Git Guardrails & `WorkflowStateResolver` (`DO-067`–`DO-069`):**
     - Added isolated `<homeDir>/data/workflow-policy.json` (`schemaVersion: 1`, `enabled: false` by default for Progressive Disclosure) and `<homeDir>/data/release-manifests.json` (`schemaVersion: 1`, partitioned per `workspaceRootHash`), registered in `storage-guard.ts` for automatic backup and downgrade protection while keeping `workspace.config.json` unchanged at `schemaVersion: 2`.
     - Added `git-guard.service.ts` (`BRANCH_NAME_RE`, `develop` contamination detection without false positives, `-develop` conflict branch and `-v2` clean rebuild wizards stopping safely for IDE resolution, QC/Prod tag scanner) plus `WorkflowStateResolver` (`GET /api/workflow/task-state/:issueKey`), Phase 5 AI `deployment-manifest.draft.json` generation, `TaskWorkflowBar`, `ActionReviewDrawer`, and `WorkflowPolicySettingsSection`.
  2. **Jira Dual State Machine, Dry-Run `ActionReviewDrawer` & Handoff QC 6.4 (`DO-070`–`DO-071`):**
     - Added dynamic Sub-task / User Story state machine (`jira-workflow-machine.ts`), Re-Open Bug loop detection, unified **Preflight Checks → Dry-Run Preview → 1-Click Execute** flow with Partial Success retry, 100% Sub-task Done gate, `secret-guard.ts`-filtered Section 6.4 QC Comment generator (`qa-handoff.ts`), and 1-click final Sub-task + parent US handoff (wrapped with `withActiveSubmission` and `recordLocalMutation`).
  3. **GitLab PAT Connector, MR 5.6 & Pre-Staging Gatekeeper (`DO-072`–`DO-073`):**
     - Added secure `GITLAB_PAT` integration (`.env` storage, `maskSecret()`, strict **Host-Origin Guard** on `POST /api/setup/gitlab/test`, `ALLOW_SELF_SIGNED_SSL`, `redactSecrets`, `collectRuntimeSecretsList()`, `verify:zero-leak`), SSH/HTTPS remote project mapping (`gitlab.connector.ts`), `GitLabSettingsCard`, Section 5.6 MR template (`gitlab-mr-template.ts`), pipeline/approvals/discussions status, MR revert, Pre-Staging Gatekeeper (cutoff & `STG Freeze` checks), and 1-click `qc-v*` tag + `On Staging` Jira promote.
  4. **Independent `ReleaseHubPage`, Production DoR & `[Build]` Subtask Generator (`DO-074`):**
     - Added standalone `ReleaseHubPage` (strictly separated from `TaskPackBuilder.tsx` with Progressive Disclosure on `Sidebar` and `CommandPalette`), automated Production DoR & dependency-cycle checker (`release-dor.ts`), Sprint `Ready for Prod` / `On Staging` aggregator (`release-pack.service.ts`), idempotent bulk `[Build] {service}` Jira subtask creation, and `secret-guard.ts`-filtered `[PROD Deploy]` + Release Notes export.
  5. **Hotfix Command Mode, `STG Freeze` Jira Live Sync, Emergency Rollback & Post-Mortem (`DO-075`–`DO-076`):**
     - Added Hotfix Command Mode (`hotfix-rules.ts`, `hotfix.service.ts`, `HotfixRollbackTab.tsx`) enforcing 4 mandatory fields (`reason`, `impact`, `linkedBug`, `expeditedReason`) and `Critical` (120m) / `High` (240m) SLA countdowns, plus **3-Way Backport Tracker** (`production` → `staging` → `develop` via `execFile('git', ..., { shell: false })`) with 1-click Backport MR.
     - Added zero-N+1 `STG Freeze` automatic synchronization via Jira Live Sync (`jira-sync.service.ts`) feeding `resolveEffectiveStgFreeze()`, Pre-Staging Gatekeeper, `WorkflowStateResolver`, `ReleaseHubPage`, and a single-row global Banner in `App.tsx` (with Tech Lead manual override).
     - Added Emergency Rollback Card (reverse `deployOrder`, missing tag/migration warnings), Dry-Run Follow-up Root Cause Ticket creation (`withActiveSubmission`, `recordLocalMutation`, Partial Success), and 1-click `secret-guard.ts`-filtered Post-Mortem export to Playbook (`data/notes/playbook/`), all backed by full `ACME-*` Demo Mode support.

## [1.2.16] - 2026-12-29

### Added
- **Workspace Hierarchy Grouping (`Theo US`):** Added `groupInboxTasks()` (`client/src/utils/inbox-grouping.ts`) and a **`Nhóm US` / `Theo US`** toggle in `TaskInbox` (`localStorage`-persisted) to group Sub-tasks/Tasks under their parent `US`/`Task`, highlight when the parent issue itself is also assigned in the Inbox (`Ở Inbox`), and collapse/expand groups cleanly alongside `Ẩn US`.
- **Bundled & Batch Sub-task Task Pack Export:** Added **`Xuất kèm Sub-task`** in `TaskPackBuilder` for parent issues (`Story`/`Epic`/`Task`/`Bug` with Sub-tasks) supporting both **`Gộp chung 1 Pack`** (`includedSubtasks` in `POST /api/task-pack/generate`, `spec.md`, and `kickoff-prompt.md` with per-subtask commit prefix guidance) and **`Xuất rời từng Sub-task`** (`POST /api/task-pack/generate-batch` with partial-failure safety and Demo Mode support).

## [1.2.15] - 2026-12-29

### Added & Changed
- **Task & Bug Sub-task Breakdown (`Alt+5`):** Unlocked the Sub-task Breakdown tab (`UsBreakdownPanel`) for `Task` and `Bug` issues (in addition to `Story` and `Epic`), while keeping the parent logwork warning banner strictly scoped to `Story`/`Epic`. Added contextual tab labels (`Sub-task` vs `Phân rã US`) and shared branch option wording (`Chung <PARENT-KEY>`).
- **`DEV_FLOW.md` Alignment:** Embedded `DEV_FLOW.md` Sub-task conventions (`merge = sub-task Done`, `[<KEY>] - Mô tả ngắn` commit/MR format, and AI Agent Section 7 rules) into `buildUsBreakdownPrompt()`.

## [1.2.14] - 2026-12-22

### Added

- **Verified Bugfix Workflow Alignment in `kickoff-prompt.md` (`taskpack.service.ts`):**
  - Added **`Phase 0 — Git Gate & Duplicate-Commit Audit`** before Phase 1 in `standard` / `strict` profiles: checks `git status` (stops on dirty trees including `.gradle` locks without auto-stashing/discarding) and runs `git log --all --grep="<ISSUE-KEY>"` across `origin/staging` and `origin/develop`.
  - Added **Flutter Windows & 2-Tier Visual Proof** guidance (self-contained with zero external skill dependencies): runs `flutter test --no-pub -r compact <file>` sequentially, feature-scoped `flutter analyze <feature_dir>` to avoid `custom_lint` noise, **Tier 4A — Widget PNG Proof** (`test/__tmp_ui_proof_delete_me_test.dart`, loading `Roboto` + `MaterialIcons` to avoid `Ahem` boxes, mandatory deletion + `git status` check), **Tier 4B — Emulator / Runtime Check** (enforces `status: PARTIAL` when runtime verification cannot run), and ASCII screenshot naming rule matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(png|jpe?g|webp)$`.
  - Updated Phase 1 commit convention guidance to read `AGENTS.md` / `git log -n 5 --oneline` first (falling back to `[<KEY>] - <mô tả ngắn>` for Jira-key repositories).
  - Added final Phase 5 `git status --porcelain` hygiene check excluding `.ai/`, out-of-scope lockfiles, and `test/__tmp_ui_proof_delete_me_test.dart` without auto-pushing.

## [1.2.13] - 2026-12-22

### Added

- **Linked Task Knowledge Graph in `.ai/` (`task-graph.ts` + `TaskPackBuilder`):**
  - Added isolated local ledger at `<homeDir>/data/task-graph.json` (`schemaVersion: 1`, `withFileLock('task-graph')` + `writeJsonAtomic`, registered in `storage-guard.ts` for automatic backup and `409 SCHEMA_VERSION_TOO_NEW` protection), partitioned per workspace via `workspaceRootHash` so multiple projects never collide.
  - Added strictly read-only automatic bootstrap and `rebuildTaskGraphIndex()` across `.ai/tasks/*` (also reading `*-breakdown-subtasks.json` without modifying content or `mtime` of legacy files) plus 1-way `secret-guard.ts`-redacted export of `.ai/dossiers/<PARENT-KEY>-dossier.md`.
  - Standardized the Phase 5 `handover.md` artifact in `kickoff-prompt.md` and added 100% local 4-signal task ranking (`findRelatedAiTasks()`, `normalizeVietnamese`, capped at top 10) with 2-tier `related-context.md` injection (`~16 KB` cap, Tier 1 max 5 tasks + max 2 `debug_recipe`/`playbook` notes, Tier 2 compact index table) and explicit Git Source-of-Truth rule.
  - Added `GET /api/task-pack/related`, `GET /api/task-pack/handover`, `POST /api/task-pack/knowledge/rebuild` (with alias `POST /api/task-pack/graph/rebuild`), Jira `labels`/`jiraLinks` context extraction, and the **`Liên kết Task liên quan trong .ai/`** panel + `handover.md` preview modal in `TaskPackBuilder` (full Demo Mode support included).

## [1.2.12] - 2026-12-21

### Added

- **Self-Verifying Task Pack Engine — Web & Mobile (`repo-runtime.json` + `taskpack.service.ts` + `TaskPackBuilder`):**
  - Added isolated per-repo runtime & mobile configuration store at `<homeDir>/data/repo-runtime.json` (`schemaVersion: 1`, `withFileLock('repo-runtime')` + `writeJsonAtomic`, registered in `storage-guard.ts` for automatic backup and `409 SCHEMA_VERSION_TOO_NEW` downgrade protection) while keeping `workspace.config.json` unchanged at `schemaVersion: 2`.
  - Added read-only manifest auto-detector (`server/src/utils/repo-runtime-detector.ts`, zero shell execution) supporting multi-project `.NET` Web API (`launchSettings.json` JSONC parsing, skipping `IIS Express`, Swagger URL hint, `hasUnitTests` detection, startup `.csproj` `SelectDropdown`), `Angular` (`angular.json` port/ssl/proxyConfig, `proxy.conf.json`, non-watch Karma/Jest/Vitest), `React Vite` (`vite.config.*`), `React CRA` (reads only `PORT=` from `.env`/`.env.development`, non-watch, `$env:BROWSER="none"` note), `Next.js`, `Flutter`, `Expo` / `React Native`, `.NET MAUI`, `Android Native`, `Maven`, and `Gradle`.
  - Added `GET /api/setup/repo-runtimes`, `PUT /api/setup/repo-runtimes/:repoId`, `PUT /api/setup/repos-runtime`, `POST /api/setup/detect-repo-runtime`, plus the new **`Repo & AI Runtime`** Settings tab and collapsible runtime fields inside `ConnectWizard`.
  - Upgraded `kickoff-prompt.md` generation with 3 execution profiles (`light` / `standard` / `strict`), automatic **Bug / Re-open `Reproduce First`** enforcement, **Backend → Fullstack → Frontend → Mobile** startup ordering, Windows file-lock rules (stop `dotnet` PID **before** rebuilding to avoid `MSB3027`/`CS2012`), self-signed SSL healthcheck guidance, Angular/React non-watch & `NG0xxx` checks, `hasUnitTests === false` guard, Mobile Phase 4 (Android Emulator auto-boot, `adb reverse`, `adb logcat`, Maestro/`integration_test`/`uiautomator`, Vision screenshot audit), **Acceptance Criteria** checklist, and `secret-guard.ts` redaction on every runtime field.
  - Added `GET /api/task-pack/verification-report` and `GET /api/task-pack/verification-asset` (`packDir` traversal guard + `X-Content-Type-Options: nosniff`), plus status badge, report modal, and screenshot lightbox gallery in `TaskPackBuilder` (full Demo Mode support included).

## [1.2.11] - 2026-12-21

### Fixed

- **Duplicate Repo Selection in Task Pack & Git Config (`TaskPackBuilder` + `ConnectWizard` + `config.ts`):**
  - Fixed the bug where checking a single repository checkbox in `Cấu hình Task Pack & Git` toggled two repositories simultaneously whenever two configured repos shared the same `id` (e.g., `repo-2` generated after deleting an earlier entry in `ConnectWizard`).
  - Added `nextUniqueRepoId()` and `findDuplicateRepoIds()` to `ConnectWizard` (skipping colliding IDs on `Thêm repo`, highlighting duplicates inline, and blocking duplicate saves on both client and server `/api/setup/save`).
  - Added `deduplicateWorkspaceRepos()` in `migrateWorkspaceConfig()` (`server/src/config.ts`) to automatically repair existing `workspace.config.json` files with duplicate repo IDs on startup (`-2`, `-3` suffix).
  - Updated `TaskPackBuilder` to key and update every repo row by unique `rowKey` / row `index` (`updateRepoFormAt`) instead of matching solely by `repo.id`.

## [1.2.10] - 2026-12-21

### Fixed

- **Onboarding / Workspace Setup Scroll & Collapsible Repos (`ConnectWizard` + `MagicWandIntro` + `StorageGuardScreen`):**
  - Replaced `min-h-screen justify-center` with `scroll-stable h-full overflow-y-auto` + `my-auto` content wrappers on root screens rendered outside `AppLayout` (`#root` uses `height: 100%; overflow: hidden;`), fixing the bug where long repository/workspace lists in Step 3 (`Bước 3: Đường dẫn Workspace & Git Repos`) could not scroll down to the bottom actions.
  - Added per-repo collapse/expand toggles (displaying repo name, truncated path, and validation status chip when collapsed) plus bulk **`Thu gọn tất cả` / `Mở rộng tất cả`** controls in `ConnectWizard` Step 3.
  - Ensured clicking **`Thêm repo`** keeps existing collapsed cards untouched, auto-expands the newly appended repo card, and smoothly scrolls it into view (`scrollIntoView`).

## [1.2.9] - 2026-12-18

### Added

- **Merge Existing Jira Sub-tasks (`UsBreakdownPanel` + `MergeExistingSubtasksCard`):**
  - Added checkboxes and **`Gộp N Sub-task đã có`** directly inside the existing Sub-tasks list (`Phân rã US` tab), disabling already-closed (`Done` / `Cancelled` / `Closed`) issues from duplicate selection.
  - Added `POST /api/jira/tasks/:key/subtasks/merge-preview` and `POST /api/jira/tasks/:key/subtasks/merge` supporting both **keeping 1 existing Sub-task as Target** and **creating a brand-new Target Sub-task**, summing `Original Estimate` (preserving existing `remainingEstimate` when the Target already has worklogs), combining redacted descriptions via Secret Guard, closing redundant sources safely via workflow transitions (`Cancel` / `Won't Do` / `Closed` / `Done` without calling `DELETE`), posting `"Đã gộp vào ..."` comments, and dynamically resolving `issueLinkType` (`Duplicate` / `Relates`) with non-fatal warnings and partial transition safety.
- **Draft Merge / Split & 1-Day Workday Guard (`UsBreakdownPanel`):**
  - Added 1-click **`Gộp N dòng thành 1 Sub-task`** (combining descriptions and summing estimates) and **`Tách đôi`** (halving descriptions and rounding estimates cleanly without emitting `"0m"`).
  - Enforced the configured 1-day maximum estimate (`dailyTargetHours` from `daily-config.service.ts`) in Breakdown prompts, draft rows/merges, and Merge Existing Sub-tasks preview with a 1-click **`Giữ 2 Sub-task`** helper.
- **Compact Git Branch Naming & Shared Parent US Branch (`slugify.ts` + `TaskPackBuilder`):**
  - Added `buildBranchSlug()` to produce concise, word-boundary-trimmed branch slugs (36 chars / 6 words max) with safe empty fallback, plus 1-click **`Siêu ngắn`**, **`Gọn (mặc định)`**, and **`Chung US <PARENT-KEY>`** branch presets in `TaskPackBuilder` while strictly preserving the Sub-task's `commitPrefix`.

## [1.2.8] - 2026-12-18

### Fixed

- **US Breakdown `.ai/tasks/` Polling & Partial-Success Hardening:**
  - Silently ignore transient Windows FS write-lock errors (`EBUSY`/`EPERM`/`ENOENT`) in `readBreakdownSyncState` and half-written/truncated JSON during the 2.5s background poll (`evaluateBreakdownSyncPoll`), keeping the watcher armed without flashing false red parse errors on UI.
  - Lock `<US-KEY>-breakdown-applied.json` content hash only once every non-duplicate row succeeds (`shouldMarkSyncHashApplied`), and add a 1-click **`Thử lại N dòng lỗi`** button in `UsBreakdownPanel` so partial Jira failures (e.g. HTTP 400 on specific rows) can always be edited and retried cleanly.
  - Verified `ADR-003` `activeSubmissions` lock coverage for `createBulkSubtasks()` with dedicated unit tests.

## [1.2.7] - 2026-12-18

### Added

- **US Sub-task Breakdown & 2-Way `.ai/tasks/` Auto-Sync:**
  - Added a dedicated **`Phân rã US`** (`Alt+5`) tab in Task Workspace (auto-shown whenever opening a `US (Story)` or `Epic`) plus quick-jump **`Phân rã US → Tạo Sub-task`** buttons on US warning banners across Workspace & `WorklogPanel`.
  - **2-Way `.ai/tasks/` Sync & Auto-Create:** Clicking **`Đồng bộ .ai/tasks/<folderKey>`** writes `<US-KEY>-breakdown-prompt.md` (including US specs, Confluence docs, local repos, and existing Jira Sub-tasks so nothing is duplicated), copies a short 1-line command for external AI Coding Agents, and watches for `<US-KEY>-breakdown-subtasks.json` (`GET /api/task-pack/breakdown-sync`). When the AI Agent writes the JSON output, Dev Orchestrator automatically parses, filters duplicates, masks secrets via Secret Guard, creates Sub-tasks on Jira, and writes a SHA-256 receipt (`<US-KEY>-breakdown-applied.json` via `POST /api/task-pack/breakdown-sync/applied`) to prevent double-creation.
  - **Jira DC Bulk Sub-task API:** Added `GET /api/jira/tasks/:key/subtask-meta` (Jira DC 9+ split `createmeta` with legacy/project fallbacks, `CREATE_ISSUES` permission check, and required custom field warnings) and `POST /api/jira/tasks/:key/subtasks/bulk` with inherited `Components` & `Priority`, `timetracking` create-screen fallback, `withActiveSubmission`, `recordLocalMutation`, and full stateful Demo Mode support.

## [1.2.6] - 2026-12-18

### Added

- **Execution Assistant & Daily QoL (`DO-042` → `DO-047`):**
  - **Context-Aware Co-Pilot Engine (`note-assistant.ts`):** 100% local, zero-chat (`0ms` external calls) engine returning up to 3 prioritized 1-click action cards (Breadcrumb WIP recovery, Checklist → QA Handoff / Task Pack via Secret Guard, End-of-day Logwork 9h queue aggregation).
  - **Slash Action Commands & Smart Intake:** Added `/log`, `/qa`, `/pack`, and `/find` in `DevNotesPage` & `FloatingNoteAssistant`, plus `onPaste` Smart Intake (BA multi-line checklist `- [ ]` conversion, Java/.NET/Node/SQL stacktrace → *Debug / Root Cause* template, and instant Secret Guard masking).
  - **Overview Execution Assistant Widget (`DO-044`):** Draggable/toggleable dashboard widget using `DevNotesIcon` (`active`/`dragging`/`hasAlert`) with 3 drop zones and local persistence.
  - **`ShutdownCheckModal` 1-Click Fix (`DO-046`):** In-place 1-click actions to stop all running timers (`POST /api/shutdown/stop-timers`), create quick WIP Snapshot + Breadcrumb Note for dirty repos, defer pending reminders to `09:00` next workday (`POST /api/shutdown/defer-reminders`), and jump directly to Daily Logwork 9h.
  - **Clipboard Image Paste & Reverse Backlinks (`DO-047`):** `Ctrl+V` screenshot upload (`POST`/`GET /api/notes/attachments` stored in `<homeDir>/data/notes/attachments/` with MIME/magic-bytes validation and `X-Content-Type-Options: nosniff`) across `DevNotesPage`, `FloatingNoteAssistant`, and `QuickCaptureWindowShell`, plus reverse `[[KEY-123]]` Backlinks in `TaskNotesBox`.
- **Workspace Issue Type Visibility, US Filter & Logwork Guard:**
  - Added `issueTypeMeta()` & `matchesIssueTypeFilter()` in `client/src/semantic.ts` to display `US (Story)`, `Sub-task`, `Task`, `Bug`, and `Epic` badges across `TaskInbox`, Workspace headers, and `WorklogPanel`.
  - Added a persistent `TaskInbox` issue-type filter + 1-click **`Ẩn US`** toggle to hide `US / Epic` items, plus an amber guardrail banner in `WorklogPanel` when opening a `US (Story)` or `Epic` to prevent accidental logwork on parent issues.

## [1.2.5] - 2026-12-14

### Added

- **Leader Execution Cockpit (`v1.2.0` Phase 1–3):**
  - 3-tier Jira DC `/rest/api/2/mypermissions?projectKey=<KEY>` capability detection, opt-in/auto/off toggle, local team/BA configuration (`workspace.config.json` `schemaVersion: 2`), BA Triage Queue, Team Workload Matrix & Capacity Radar with consolidated anti-N+1 JQL and 90s RAM caching.
  - Team Logwork 9h Compliance matrix (`GET /api/leader/logwork-compliance`), Over-Estimate tracking, Bottleneck & Stale Radar (`staleInProgress`, `staleReview`, `overdue`, `dueSoon`, `missingInput`), and `Needs Leader Action` filter.
  - 1-click Standup / EOD Digest Markdown generator (`GET /api/leader/standup-digest`), Scope Creep & Sprint Health Bar, external QA handoff tracking (`WAS IN` with `400` fallback), and `Chỉ Sprint hiện tại` toggle.
- **Execution Notebook (`v1.2.5` Dev Notes & Quick Note):**
  - Unified `Dev Notes` & `Quick Note` via shared `NotesContext`, frameless Electron Quick Note window bound to global `Ctrl+Alt+N` (`desktop-settings.json` `schemaVersion: 2`), and custom Grok-style **Slash Note Card** icon (`DevNotesIcon`).
  - `DevNote` v2 schema with auto-migration, 1-way YAML-frontmatter Markdown export to `data/notes/{daybook,tasks,playbook}/`, Vietnamese accent-insensitive RAM full-text search, 3 dev templates, `/` commands, `[[KEY-123]]` references, Context Switch Breadcrumbs, and 1-click integration with `WorklogPanel`, `DailyReportPage`, `TaskPackBuilder`, `ApiTestPanel`, and `LeaderBoardPage`.
  - Shared 2-level Secret Guard (`server/src/utils/secret-guard.ts`): local warnings + 1-click mask in notes, and mandatory server-side redaction when exporting to Task Pack, Jira comments, Debug Recipes, or Diagnostics.
- **Unified Grok Build UI & App Update Experience:**
  - Standardized `SelectDropdown` and `SlidingTabs` (`underline` & slim `pill`) with `.scroll-stable` and `.panel-enter` across all screens.
  - Upgraded App Update UX across `AboutModal` (direct download & install without leaving modal), `UpdateChangelogModal`, `OverviewPage` action & *What's New* banner, `Sidebar` ambient version/update pill, `AutoConfigSettingsPage`, and `StorageGuardScreen` (1-click in-app update & install-over), backed by `deferred-busy` active Jira submission locking and `installLaterOnQuit`.

### Changed

- **Worklog Timestamp Normalization (`DO-026`):** Consolidated `POST`/`PUT /tasks/:key/worklogs` timestamp parsing onto `ensureJiraDcTimestamp` with round-trip `+0700` unit tests.
- **Showcase & Documentation (`DO-007`, `DO-009`):** Regenerated clean `ACME-1042` showcase screenshots (`assets/screenshots/*.png` and `social-preview.png`) and synchronized `README.md` (`448 passing`), `docs/STATUS.md`, `docs/install-guide.md`, and `docs/documentation-map.md`.

## [1.0.4] - 2026-12-11

### Fixed

- **Desktop Auto-Update Check Race Condition:** `DesktopUpdater.checkForUpdates()` now awaits the asynchronous `handleUpdateAvailable` version-floor check before returning state, coalesces concurrent update checks, preserves `downloading` / `downloaded` states instead of overwriting them back to `checking`, catches `downloadUpdate()` errors cleanly, and guards `safeQuitAndInstall()` until a package is actually downloaded.
- **About Modal & System Tray Update Triggers:** Clicking the `Có bản cập nhật` / `Cài bản cập nhật` button in `AboutModal` now opens `UpdateChangelogModal` directly instead of looping into another `checkForUpdates()` call; check errors are now surfaced via toast and modal instead of being silently dropped; clicking **Kiểm tra cập nhật...** in the System Tray immediately opens the update modal to display live progress, available updates, up-to-date status, or error details.
- **Update Modal Progress Clarity:** `UpdateChangelogModal` now shows accurate `checking`, `downloading (X%)`, and retry states on the primary action button and header subtitle.

### Added

- Unit tests in `desktop/src/updater.test.ts` and `client/src/utils/desktop-update.test.ts` covering the auto-update race condition, version-floor blocking, concurrent check coalescing, `activeSubmissions` restart guard, channel switching, and `AboutModal` button routing.

## [1.0.3] - 2026-12-11

### Added

- **In-App Jira Notification Bell Inbox:** Replaced the single-purpose DND bell in the Sidebar with a persistent local notification inbox (`%USERPROFILE%\.dev-orchestrator\data\jira-notifications.json`, `schemaVersion: 1`, up to 100 entries) with unread badge, click-to-open task, mark read / read all / clear, and a separate Windows toast DND toggle inside the popover so changes are never missed when Windows notifications are muted.
- **Post-Logwork Updates, Reviewer Picker & Worklog Editing:**
  - Added `PUT /api/jira/tasks/:key/worklogs/:worklogId` (`updateWorklog`) with owner verification and inline worklog edit controls in both `WorklogPanel` and `DailyLogworkPage` Section A.
  - Added `GET /api/jira/tasks/:key/assignable-users?q=...` and a searchable custom reviewer/assignee picker in `WorklogPanel`.
  - Enriched `DailyLogworkPage` Section A (already-logged tasks) with current Jira status badge, current assignee, 1-click transition/handoff button (deduplicated per task), edit worklog, and jump-to-Workspace action.
- **GitHub Pages Landing & Download Site:** Added monochrome Grok-styled static site (`site/`) and `.github/workflows/pages.yml` with pre-baked `latest-release.json` to eliminate GitHub API rate-limit errors on shared office networks.

### Fixed

- **Independent Handoff After Logwork:** Moved the direct handoff action button in `WorklogPanel` outside the optional QA comment toggle and decoupled reviewer reassignment from status transitions, so already-logged tasks can be transitioned or reassigned directly without logging additional time or writing a QA comment.
- **Immediate UI Sync After Logwork/Handoff:** Refreshed the open task context header, inbox, daily 9h progress badge, and sprint badge immediately after worklog edits, deletions, transitions, or reviewer changes.
- **Daily Logwork Auto-Handoff Warnings:** Surfaced `run.warning` in `DailyLogworkPage` toast even when all worklog rows succeed (`submitted`) so failed transitions or assignments are never silently hidden.
- **Safe Restart Guard & Deduplication:** Extended `activeSubmissions` tracking (`server/src/utils/active-submissions.ts`) across worklog create/edit/delete, batch undo, and direct handoff, and deduplicated `getIssueHandoffMeta` lookups when one task has multiple worklogs on the same day.

## [1.0.2] - 2026-12-09

### Added

- **Per-repo base branch:** Each repo in the setup wizard can now set its own base branch (for example `origin/develop` for the backend and `origin/staging` for the frontend). Leaving it blank keeps the shared base branch. **Kiểm tra** on a repo now suggests the `origin/*` branches already on the machine, with `develop`, `staging`, and `main` listed first.
- **Choose the base branch at checkout:** In `Cấu hình Task Pack & Git`, every repo has a **Tạo từ nhánh gốc** field, pre-filled from the repo setting, with `origin/*` suggestions and a **Mặc định** button to restore it. `kickoff-prompt.md` lists the base branch for each repo.
- **Task Workspace Polish:** Instant SWR context caching when switching tasks, collapsible task notes with inline delete, clickable Jira key + copy + live header timer controls, and `Alt+1..4` pane shortcuts.

### Changed

- The "behind" warning in the Sidebar and Overview now names each repo's own base branch instead of always saying `origin/staging`. The Worklog commit note and the Quick Task Audit button no longer hard-code `origin/staging` either; they name the shared base branch they compare against.
- Typing a base branch without the `origin/` prefix (for example `develop`) works when there is no local branch of that name: it resolves to `origin/develop`.
- Creating a task branch from a base branch that does not exist after `git fetch origin` now reports `Không thấy nhánh gốc …` for that repo instead of a raw `git checkout` error.

### Security

- Base branch values are checked on both client and server. Values that look like git options (`-x`), ranges (`a..b`), or revisions (`~`, `^`, `@{}`) are rejected before any git command runs.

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
