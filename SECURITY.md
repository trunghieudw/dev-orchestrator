# Security Policy

## Security Model (Local-First & Zero Telemetry)

**Dev Orchestrator** is designed to run strictly on the developer's local workstation:

1. **Loopback-Only Network Binding:** The Express server listens exclusively on `127.0.0.1` (`server/src/index.ts`), never `0.0.0.0`, preventing access from other machines on the local network. Cross-origin requests are accepted only from loopback origins.
2. **Zero Telemetry:** No analytics, crash reporting, or usage telemetry is ever transmitted to external servers. Outbound traffic goes only to the Jira Data Center, Confluence Data Center, Swagger/API test targets, and optional Postman API endpoints configured by the user, plus GitHub Releases for desktop update checks.
3. **Secret Isolation:** Personal Access Tokens (`JIRA_PAT`, `CONFLUENCE_PAT`, `POSTMAN_API_KEY`) are stored only in `%USERPROFILE%\.dev-orchestrator\.env`, outside the Git repository. They are sent only to the server they were created for.
4. **Output & Export Redaction:**
   - `/api/setup/status` only exposes boolean `has*` flags and masked previews (`••••xxxx`), never raw tokens.
   - `redactSecrets()` strips configured tokens from API error details, and `GET /api/diagnostics` redacts PATs, emails, and internal URLs before you copy a support bundle.
   - Exported Postman Collections v2.1 replace bearer tokens with `{{accessToken}}` placeholders and redact sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`).
5. **Jira Live Sync:** The poller runs inside the local server. Its event stream (`GET /api/events/stream`) is served only on `127.0.0.1` behind the same origin checks, and sync status, logs, and event payloads never contain the PAT, the `Authorization` header, or the Jira URL. In the desktop app, the notification IPC channel accepts calls only from the app's own pages (the loopback UI and the built-in recovery screen) and validates every payload field before showing a toast.
6. **Safe Subprocess Execution:** Git operations run via `execFile('git', args)` without shell interpolation, blocking command injection through branch names or commit subjects.
7. **Zero-Leak Gate:** `npm run verify:zero-leak` runs in CI and in the release workflow. It fails the build if tracked files or the built `dist/` folders contain personal paths, real tokens, `.env` or runtime `data/` files, or certificate/key files (`.pfx`, `.p12`, `.cer`).

---

## Verifying a Windows Release

Each GitHub Release publishes the installer together with `SHA256SUMS.txt`. When the release was code-signed, it also includes the public certificate `LeTrungHieu-CodeSign.cer` and `install-cert.ps1`.

### 1. Check the SHA-256 checksums

Download the release files into one folder, open PowerShell there, and run:

```powershell
Get-Content .\SHA256SUMS.txt | ForEach-Object {
  $expected, $name = $_ -split '\s+', 2
  if (Test-Path $name) {
    $actual = (Get-FileHash $name -Algorithm SHA256).Hash.ToLower()
    '{0}  {1}' -f $(if ($actual -eq $expected) { 'OK  ' } else { 'FAIL' }), $name
  }
}
```

Every file you downloaded must print `OK`. Do not run an installer that prints `FAIL`.

### 2. Check the Authenticode signature

```powershell
Get-AuthenticodeSignature .\Dev-Orchestrator-Setup-*.exe | Format-List Status, StatusMessage, SignerCertificate
```

Compare the signer's thumbprint with the published certificate:

```powershell
(Get-AuthenticodeSignature .\Dev-Orchestrator-Setup-*.exe).SignerCertificate.Thumbprint
(New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 (Resolve-Path .\LeTrungHieu-CodeSign.cer).Path).Thumbprint
```

The two thumbprints must match. Until the certificate is trusted, `Status` shows that the root is not trusted, which is expected for a self-signed certificate.

### 3. Optional: trust the publisher certificate

The certificate is self-signed, so Windows SmartScreen may warn about an unrecognised app. To make Windows recognise the signature, install the certificate for your user only:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-cert.ps1
```

This adds `LeTrungHieu-CodeSign.cer` to `Cert:\CurrentUser\Root`. Be aware that a trusted root certificate makes Windows trust anything signed with it for your account. Install it only after the checksum and thumbprint checks pass. You can remove it later in `certmgr.msc` under **Trusted Root Certification Authorities**.

### Auto-update integrity

Desktop auto-updates are downloaded from GitHub Releases over HTTPS and checked against the SHA-512 recorded in `latest.yml` (Stable) or `beta.yml` (Beta). Because the certificate is self-signed, `electron-updater` does not verify the Authenticode publisher of updates (`verifyUpdateCodeSignature: false` in `desktop/electron-builder.yml`). Before installing an update, the app backs up `data/` (keeping the 5 most recent snapshots).

---

## Supported Versions

| Version | Supported |
|---|---|
| `1.0.x` (including `1.0.1-beta.*` on the Beta channel) | Yes |
| `< 1.0.0` | No (upgrade to `1.0.0`+) |

---

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities, leaked credentials, or local privilege issues.

Instead, report privately via **[GitHub Security Advisories](https://github.com/trunghieudw/dev-orchestrator/security/advisories/new)** on `trunghieudw/dev-orchestrator` with:
- A clear description of the vulnerability and affected component/file.
- Steps to reproduce (using dummy/sanitized payloads—never include real PATs).
- Potential impact and suggested remediation if available.
