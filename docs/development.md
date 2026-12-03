# Development Guide

---

## 1. Prerequisites

- **Node.js:** `>= 20.0.0` (tested on Node `v22`)
- **npm:** `>= 10` (npm workspaces)
- **Git:** `>= 2.38` recommended (supports modern `git merge-tree --write-tree --name-only`; older Git falls back to 3-argument `git merge-tree`)
- **PowerShell:** Windows PowerShell 5.1+ or PowerShell 7+ (for optional release signing scripts)

---

## 2. Running Locally

Install dependencies from the repository root:

```bash
npm install
```

### Development Mode (Hot Reload)
Runs backend (`tsx watch src/index.ts` on `http://127.0.0.1:3456`) and frontend (`vite` on `http://127.0.0.1:5173`) concurrently:

```bash
npm run dev
```

### Production Single-Server Mode
Compiles `server/dist/`, builds `client/dist/`, generates `server/dist/build-info.json`, and serves everything from `http://127.0.0.1:3456`:

```bash
npm run build
npm start
```

Or combined:

```bash
npm run start:prod
```

---

## 3. Clean Machine Test (`DEV_ORCHESTRATOR_HOME`)

To simulate a brand-new user workstation without touching your real `%USERPROFILE%\.dev-orchestrator\`:

### PowerShell
```powershell
$cleanHome = Join-Path $env:TEMP "dev-orch-clean-test"
New-Item -ItemType Directory -Force -Path $cleanHome | Out-Null
$env:DEV_ORCHESTRATOR_HOME = $cleanHome
npm start
# Open http://127.0.0.1:3456 and verify Welcome Onboarding starts cleanly.
# Clean up afterwards:
Remove-Item Env:DEV_ORCHESTRATOR_HOME -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $cleanHome
```

### Bash
```bash
CLEAN_HOME=$(mktemp -d)
DEV_ORCHESTRATOR_HOME="$CLEAN_HOME" npm start
```

---

## 4. Testing, Typechecking & Zero-Leak Check

```bash
# Run all server unit tests (node:test via tsx)
npm test

# Typecheck server only
npm run typecheck -w server

# Full production build (server + client + build-info.json)
npm run build

# Automated Zero-Leak check (.env.example, workspace.config.example.json, git ls-files, dist/)
npm run verify:zero-leak
```

---

## 5. Authenticode Signing & SHA-256 Checksums

Release artifacts placed in `./release` (`.exe`, `.msi`, `.zip`, `.cer`) can be signed and hashed using `scripts/sign-and-hash.ps1`:

```powershell
# Sign binaries (uses $env:DEV_ORCH_PFX_PATH or %USERPROFILE%\.dev-orchestrator-signing\dev-orchestrator-sign.pfx,
# and optional $env:DEV_ORCH_PFX_PASSWORD) and generate release/SHA256SUMS.txt
npm run sign:release

# Verify Authenticode signatures and SHA-256 checksums
npm run verify:release
```

> **Security:** Never place `.pfx`, `.p12`, or private passwords inside the repository directory. Store certificates in `%USERPROFILE%\.dev-orchestrator-signing\`.
