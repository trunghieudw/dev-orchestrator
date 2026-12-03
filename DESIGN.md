# Design System — Grok Dashboard Monochrome Tonal Minimalism

This document locks the visual contract for **Dev Orchestrator** (`client/src/`). Any new UI component, modal, drawer, or view MUST comply with these rules unless explicitly approved.

---

## 1. Color Ratio (`90 / 8 / 2`)

Dev Orchestrator uses a **Monochrome Tonal Minimalism** palette (`client/src/index.css`):

- **90% Canvas & Neutral Surfaces:**
  - `--bg` / `--canvas`: `#FFFFFF` (primary reading/working background)
  - `--sidebar` / `--surface-2`: `#F7F7F7` (navigation rail & subtle inset chrome)
  - `--surface`: `#F5F5F5` (cards, panels, flat containers)
  - `--hover`: `#ECECEC`, active sidebar pill `#EAEAEA`
  - `--line`: `#EBEBEB`, `--line-strong`: `#E2E2E2`
- **8% Ink & Typographic Hierarchy:**
  - `--fg`: `#111111` (primary headings, active labels)
  - `--text-2`: `#52525B` (secondary copy, inactive icons)
  - `--muted`: `#71717A` (labels, metadata, timestamps)
  - `--faint`: `#9CA3AF` (section micro-labels, subtle footer attribution)
- **2% Accent & Semantic Signals:**
  - `--accent`: `#18181B` / `#111111` (primary action pills, active segmented tabs)
  - `--progress` / `--progress-primary`: `#1D8BF1` (progress bars, active focus indicators, heatmap peak `--heat-4`)
  - Semantic status dots & badges: Success `#22C55E` (`#F0FDF4` / `#166534`), Warning `#F59E0B` (`#FFFBEB` / `#92400E`), Danger `#EF4444` (`#FEF2F2` / `#B91C1C`), Review `#7C3AED` (`#F5F3FF` / `#6D28D9`).

---

## 2. Flat Surface Rule (No Heavy Drop Shadows)

- Dashboard cards (`.panel`), nested containers (`.inset`), modals (`.modal`), drawers (`.drawer`), and tables (`.table-wrap`) rely on **tonal contrast + `1px solid #EBEBEB` borders**, not elevation shadows (`--shadow: none`).
- **Prohibited on standard dashboard surfaces:** `shadow-lg`, `shadow-xl`, `shadow-2xl`, or colored glow shadows.
- **Only exception:** Floating overlay widgets that sit over scrollable workspace content (such as `FloatingNoteAssistant` and `CommandPalette` backdrop).

---

## 3. 4-Tier Pill Button System

All action buttons use full-pill geometry (`border-radius: 9999px`), `height: 32px` (`.btn-xs` is `24px`), `12px` medium typography (`client/src/index.css`):

| Tier | Class | Surface | Usage |
|---|---|---|---|
| **Primary** | `.btn.btn-primary` | `#18181B` fill, `#FFFFFF` text | Single main CTA per pane (e.g., *Xuất Task Pack*, *Hoàn tất*) |
| **Secondary** | `.btn` | `#FFFFFF` fill, `1px solid #E2E2E2`, `#111111` text | Standard actions (*Kiểm tra kết nối*, *Copy cURL*, *Làm mới*) |
| **Soft** | `.btn.btn-soft` | `#E5E5E5` fill, `#111111` text | Supporting actions inside cards and banners |
| **Ghost** | `.btn.btn-ghost` | Transparent, `#52525B` → `#111111` on hover | Back/dismiss/skip actions |

> **Warning variant:** `.btn.btn-warn` (`#FFFBEB` fill, `#FDE68A` border, `#92400E` text) is reserved for destructive or production/Staging caution triggers.

---

## 4. Segmented Controls

Two segmented control variants exist in `client/src/index.css`:

- **Segmented Pill Control (`.seg-pill`):** `#EAEAEA` pill track (`padding: 2px`), active button switches to `#FFFFFF` pill with `#111111` text (used for mode toggles like `TaskInbox` Active/Done).
- **Compact Segmented Control (`.seg`):** `#F7F7F7` surface with `1px solid #EBEBEB`, active button switches to `--accent` (`#18181B`) with `--accent-fg` (`#FFFFFF`) (used in `TaskWorkspace` pane switchers).

---

## 5. `StatusBadge` 2-Tier System

Implemented in `client/src/components/StatusBadge.tsx`:

- **Tones:** `'neutral' | 'info' | 'review' | 'success' | 'warning' | 'danger'` (all WCAG AA >= 5:1 on `#FFFFFF` and `#F5F5F5`).
- **Tiers:**
  1. `tier="tinted"` (default): Soft tinted background + matching border + colored dot (`6px`) + dark high-contrast text.
  2. `tier="neutral"`: Neutral `#FFFFFF` surface with `#E4E4E7` border and `#27272A` text (only the leading dot/icon carries semantic color, keeping high-density tables calm).
- **Surface awareness:** Pass `surface="white"` when a neutral badge sits directly on a `#FFFFFF` background so it shifts to `#F4F4F5`.

---

## 6. Iconography & Numeric Alignment

- **Icons:** Exclusively `lucide-react` with `strokeWidth={1.5}` (`.lucide { stroke-width: 1.5; }`). Never mix icon packs or heavy `2.5` strokes outside tiny `12px` checkmarks.
- **Typography & Tabular Numbers:**
  - UI font: `Inter, ui-sans-serif, system-ui, sans-serif`, base `13px / 20px`.
  - Code / issue keys / git branches / JSON / paths: `ui-monospace, "Cascadia Mono", Consolas, monospace`.
  - All clocks, timers, duration badges, progress counters, and numeric table columns MUST use `tabular-nums` (`.nums` or Tailwind `tabular-nums`) to prevent horizontal jitter during live updates.

---

## 7. Warm Paper Exception — `FloatingNoteAssistant`

To visually distinguish fleeting scratchpad notes from structured Jira/Git data without breaking monochrome calm:

- `FloatingNoteAssistant` (`client/src/components/FloatingNoteAssistant.tsx`) uses a **warm paper surface** (`bg-[#FFFDF8]`, `border-[#E5DFD3]`, inner divider `border-[#EFE9DC]`, hover `bg-[#FAF6EC]`).
- This warm-paper palette is **exclusive to `FloatingNoteAssistant`**—never apply `#FFFDF8` to main dashboard panels, tables, or modals.
