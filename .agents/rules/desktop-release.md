---
trigger: model_decision
description: Apply when editing Electron shell code under desktop/, release/signing scripts, desktop-version-floor.json, or CI/release workflows.
---

# Desktop Shell & Release Rules (`desktop/` & `scripts/`)

## 1. Electron Security & Preload Bridge
- Keep `contextIsolation: true` and `nodeIntegration: false` on all BrowserWindows (main window and frameless Quick Note window).
- Expose only minimal, strictly validated IPC channels via `desktop/src/preload.ts`. Validate all renderer payloads in `desktop/src/main.ts` before invoking native APIs (`Notification`, updater, window controls).
- Main process owns window visibility reporting (`POST /api/sync/jira/visibility` on loopback with no `Origin` header, only after embedded server passes health check) so Jira Live Sync cadence stays accurate when hidden in System Tray.

## 2. Auto-Updater & Downgrade Safety
- `DesktopUpdater` (`desktop/src/updater.ts`) MUST:
  - Await asynchronous `desktop-version-floor.json` checks before returning from `checkForUpdates()`.
  - Coalesce concurrent update checks and never overwrite `downloading` / `downloaded` back to `checking`.
  - Respect `activeSubmissions` (`deferred-busy`) before restarting and guard `safeQuitAndInstall()` until a package is actually downloaded.
  - Back up user `data/` safely (`desktop/src/backup.ts`) before upgrades.
- Keep `desktop-version-floor.json` SemVer constraints consistent with `server/src/utils/version-floor.ts` and `desktop/src/version-floor.ts`.

## 3. Quick Note Window & Tray
- Global `Ctrl+Alt+N` Quick Capture window (`desktop-settings.json` `schemaVersion: 2`) must cleanly return focus to the user's previous app/IDE when dismissed.
- Windows toast notifications (`desktop/src/jira-notify.ts`) only fire when window is unfocused/hidden and `desktopNotifications && !dnd`, capped at 3 individual toasts or 1 coalesced summary toast.

## 4. Desktop Testing, Build & Release Hygiene
- **Add every new `*.test.ts` file to `scripts.test` in `desktop/package.json`**.
- Verify `npm run desktop:build` (builds server + client + `prepare-desktop-server.mjs` + desktop TS) and `npm run verify:zero-leak`.
- Never store `.pfx`, `.p12`, `.cer` signing keys or release passwords inside the repo; keep signing certs in `%USERPROFILE%\.dev-orchestrator-signing\`.
- Always sign commits (`git commit -S`) and tags (`git tag -s`). On Windows PowerShell 5.1, write multi-line commit messages to a file and pass `-F <file>`.
