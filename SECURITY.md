# Security Policy

## Security Model (Local-First & Zero Telemetry)

**Dev Orchestrator** is designed to run strictly on the developer's local workstation:

1. **Loopback-Only Network Binding:** The Express server listens exclusively on `127.0.0.1` (`server/src/index.ts`), never `0.0.0.0`, preventing access from other machines on the local network.
2. **Zero Telemetry:** No analytics, crash reporting, or usage telemetry is ever transmitted to external servers. Outbound traffic goes only to the Jira Data Center, Confluence Data Center, Swagger/API test targets, and optional Postman API endpoints configured by the user.
3. **Secret Isolation:** Personal Access Tokens (`JIRA_PAT`, `CONFLUENCE_PAT`, `POSTMAN_API_KEY`) are stored only in `%USERPROFILE%\.dev-orchestrator\.env`, outside the Git repository.
4. **Output & Export Redaction:**
   - `/api/setup/status` only exposes boolean `has*` flags and masked previews (`••••xxxx`), never raw tokens.
   - `redactSecrets()` strips configured tokens from API error details.
   - Exported Postman Collections v2.1 replace bearer tokens with `{{accessToken}}` placeholders and redact sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`).
5. **Safe Subprocess Execution:** Git operations run via `execFile('git', args)` without shell interpolation, blocking command injection through branch names or commit subjects.

---

## Supported Versions

| Version | Supported |
|---|---|
| `1.0.x` | Yes |
| `< 1.0.0` | No (upgrade to `1.0.0`+) |

---

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities, leaked credentials, or local privilege issues.

Instead, report privately via **[GitHub Security Advisories](https://github.com/trunghieudw/dev-orchestrator/security/advisories/new)** on `trunghieudw/dev-orchestrator` with:
- A clear description of the vulnerability and affected component/file.
- Steps to reproduce (using dummy/sanitized payloads—never include real PATs).
- Potential impact and suggested remediation if available.
