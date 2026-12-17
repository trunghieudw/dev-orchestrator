---
trigger: model_decision
description: Apply when editing frontend code under client/ (React components, styles, hooks, contexts, or client unit tests).
---

# Frontend & Grok Monochrome Design Rules (`client/`)

## 1. Visual Contract ([DESIGN.md](../../DESIGN.md))
- **90 / 8 / 2 Monochrome Tonal Minimalism:** Canvas `#FFFFFF`, surfaces `#F7F7F7` / `#F5F5F5`, hover `#ECECEC`, lines `#EBEBEB` / `#E2E2E2`, ink `#111111` / `#52525B` / `#71717A`, primary pill `#18181B`, progress `#1D8BF1`.
- **Flat Surfaces:** Rely on tonal contrast + `1px solid #EBEBEB`. Never add `shadow-lg`, `shadow-xl`, `shadow-2xl`, or colored glow shadows on dashboard panels, modals, drawers, or tables. Only floating overlays (`FloatingNoteAssistant`, `CommandPalette`) may elevate.
- **Warm Paper Exclusivity:** `#FFFDF8` / `#E5DFD3` warm paper styling belongs **only** to `FloatingNoteAssistant`. Never reuse it on standard panels or modals.
- **Controls:** Reuse the 4-tier pill buttons (`.btn.btn-primary`, `.btn`, `.btn.btn-soft`, `.btn.btn-ghost`, `.btn.btn-warn`), `StatusBadge` (`tinted` vs `neutral`, `surface="white"` on `#FFFFFF`), `SelectDropdown`, and `SlidingTabs` (`underline` / `pill`) with `.scroll-stable` and `.panel-enter`.
- **Icons & Numbers:** Use `lucide-react` exclusively with `strokeWidth={1.5}`. Apply `tabular-nums` (`.nums`) to every clock, timer, duration, badge count, and numeric column.

## 2. State, Sync & UX Invariants
- Keep `Dev Notes` and `Quick Note` synchronized through shared `NotesContext` (`client/src/contexts/NotesContext.tsx`).
- Live Sync (`useJiraLiveSync`) refreshes inbox/badges silently without blocking spinners; reloading an open issue (`refreshOpenContext`) MUST preserve unsaved drafts in `TaskPackBuilder` and Dev Notes.
- In Demo Mode, suppress false Live Sync or connection error banners.
- Sanitize/validate external links with `client/src/utils/safe-url.ts`.

## 3. Client Testing & Build
- **Add every new `*.test.ts` file to `scripts.test` in `client/package.json`**.
- Verify `npm run build -w client` (`tsc --noEmit && vite build`) and `npm run test -w client`.
