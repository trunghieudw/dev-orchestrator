---
name: project-memory
description: >-
  Read, recall, and maintain Dev Orchestrator's persistent AI project memory bank
  (.agents/memory/, GEMINI.md, and .agents/rules/). Use at the start of complex tasks
  to load relevant project context, or after completing features, bugfixes, schema changes,
  architectural decisions, or releases to keep project memory accurate and Zero-Leak safe.
---

# Dev Orchestrator Project Memory Workflow

Use this skill to keep the repository's AI memory bank accurate, lean, and strictly Zero-Leak compliant across sessions.

## 1. When Starting a Task (Recall)

1. Always check [active-context.md](../../memory/active-context.md) first for the current release baseline, test counts, and in-flight notes.
2. Read only the additional memory files needed for your task:
   - Feature / UX planning -> [project-brief.md](../../memory/project-brief.md)
   - Codebase navigation, routes, schemas, UI components, Electron IPC -> [architecture-map.md](../../memory/architecture-map.md)
   - Refactoring or changing core behavior -> [decisions.md](../../memory/decisions.md)
   - Writing tests, Git/Jira logic, Windows/release tooling -> [gotchas.md](../../memory/gotchas.md)
3. Remember the Source-of-Truth hierarchy: if memory ever disagrees with runtime code or tests, **trust the code** and update the stale memory file.

## 2. When Finishing a Task (Update)

Update the memory bank whenever a task introduces durable project knowledge:

| Change Made | Memory File(s) to Update |
|---|---|
| New route, service, UI view, Electron module, or persisted `data/*.json` / `schemaVersion` | `.agents/memory/architecture-map.md` (and `.agents/rules/backend-storage-security.md` if `SUPPORTED_SCHEMA_VERSIONS` changed) |
| Architectural trade-off or new invariant | `.agents/memory/decisions.md` (append next `ADR-NNN`) |
| Non-obvious bug, Jira DC/Windows quirk, or test trap | `.agents/memory/gotchas.md` |
| Completed milestone, release bump, test count change, or next-step handoff | `.agents/memory/active-context.md` (and `GEMINI.md` version snapshot if version bumped) |

## 3. Memory Hygiene & Zero-Leak Checklist

Before saving any update to `GEMINI.md`, `.agents/memory/*`, or `.agents/rules/*`:

1. **Zero-Leak Check:** Confirm ZERO real Jira/Confluence URLs, company/project names, PATs/tokens, or personal machine/drive paths with usernames. Use `%USERPROFILE%\.dev-orchestrator\`, `ACME-1042`, and `jira.example.com` only.
2. **Concise & Budget-Friendly:** Keep `GEMINI.md` compact (target `< 4 KB`, hard limit `24 KB`). Put detailed inventories in `.agents/memory/`, not in `GEMINI.md`.
3. **No Duplication:** Never copy large sections of `AGENTS.md` or `DESIGN.md` verbatim—link to them and summarize only high-signal deltas.
4. **Verify:** Run `npm run verify:zero-leak` (and full `npm test` + `npm run build` if code also changed) before concluding.
