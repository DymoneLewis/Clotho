# Clotho Core Design System (`DESIGN.md`)

> **Brand Slogan**: 把想法，织进每一天的日程。（*Weave your ideas into every day.*）
> **System Version**: `2.0.0` (Cross-Platform Modernization Baseline)
> **Scope**: Web / PWA (Primary SPA), macOS (`Clotho.app` AppKit + `WKWebView`), iOS (`ClothoIOS` SwiftUI Hybrid Shell + `WKWebView`)

---

## 1. Design Philosophy

Clotho is a calm, tactile, low-cognitive-load personal planning workspace. Its visual language fuses **Apple Human Interface Guidelines (macOS Sequoia / iOS 18)** with **Restrained Monochrome Liquid Glass** and **Atmospheric Canvas Physics** (Pale-Gold Starfield & Winter Frost Snowfall).

### Core Tenets
1. **Quiet Canvas, Clear Hierarchy**: Neutral surfaces carry 95% of the interface. Color is reserved for semantic status (`P0` danger, completion success, warning/tight load, informational links) and restrained brand accents (monochrome solid primary + pale gold starlight).
2. **One Primary Action Per View**: Primary CTAs use high-contrast monochrome fills (`--btn-primary-bg` / `--btn-primary-text`). Peer actions remain neutral bordered/ghost controls. Never compete with multiple filled primaries in the same cluster.
3. **Space Before Lines**: Group related items with spacing (`4px` / `8px` rhythm; inter-group spacing ≥ 2× intra-group spacing) before reaching for dividers or nested cards.
4. **Legible Liquid Glass**: Translucency (`--glass-alpha`, default `0.58`) must never compromise readability. Every semantic text token is mathematically verified to meet **WCAG 2.2 AA (≥ 4.5:1)** and every form boundary/focus indicator meets **≥ 3.0:1** across all four theme matrices.
5. **Dual Mode, One Visual Grammar**: **传统工作台模式 (Traditional)** and **对话引导模式 (Agent)** share identical tokens, typography, card radii, and elevation — differing only in information architecture and interaction flow.
6. **Zero Decorative Emojis**: Structural icons are strictly vector SVGs (`currentColor`, `1.5px–1.8px` stroke) on Web and **SF Symbols** on macOS/iOS native shells.

---

## 2. Four Theme Matrices

Clotho supports **2 Appearances (`light`, `dark`, plus `system`) × 2 Atmospheres (`stars`, `snow`)**, yielding four first-class theme matrices defined in [`DESIGN-TOKENS.json`](DESIGN-TOKENS.json):

| Theme Matrix | Attribute Selector | Canvas (`--bg`) | Primary Fill (`--btn-primary-bg`) | Character |
| :--- | :--- | :--- | :--- | :--- |
| **Stars · Light** | `:root` (`data-theme="light"`) | `#ffffff` | `#1d1d1f` | Crisp gallery white + warm pale-gold starlight (`#c9a452`) |
| **Stars · Dark** | `[data-theme="dark"]` | `#191919` | `#f5f5f7` | Deep charcoal night + luminous gold dust (`#e2c574`) |
| **Snow · Light** | `[data-bg-effect="snow"]` | `#f6faff` | `#1c2c42` | Winter ice-white + slate-frost surfaces (`#ecf3fc`) |
| **Snow · Dark** | `[data-theme="dark"][data-bg-effect="snow"]` | `#151a24` | `#e6f0ff` | Midnight frost navy + glacial blue-white glass |

### Contrast Compliance Rules (WCAG 2.2 AA)
- **Primary & Secondary Text (`--text-strong`, `--text`, `--text-muted`, `--text-faint`)**: ≥ `4.5:1` against `--bg`, `--surface`, and `--surface-subtle` across all 4 matrices.
- **Interactive Links & Focus Rings (`--accent-link`, `--focus-ring-solid`)**: ≥ `4.5:1` (link text) / ≥ `3.0:1` (focus ring & UI boundaries).
- **Form Control Boundaries (`--border-control`)**: ≥ `3.0:1` against `--surface` in both light and dark modes (separating structural hairlines `--border` from accessible input boundaries `--border-control`).
- **Status Pills (`--pill-*`)**: Text-on-tint contrast ≥ `4.5:1` in every mode; status meaning is always paired with a text label or icon (never color alone).

---

## 3. Typography System

Clotho uses the **native system UI font stack** (zero webfont network latency, crisp CJK rendering on macOS/iOS):
- **UI Sans**: `-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", sans-serif`
- **Monospace**: `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`

### Semantic Scale (`rem`-based, `1rem = 16px` browser default)
| Token | Size | Weight | Unitless Line-Height | Tracking | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `--text-2xl` | `1.5rem` (24px) | `700` | `1.25` | `-0.02em` | Page `<h1>` titles |
| `--text-xl` | `1.25rem` (20px) | `700` | `1.3` | `-0.015em` | Agent Welcome hero headline, modal headers |
| `--text-lg` | `1.0625rem` (17px) | `650` | `1.35` | `-0.01em` | Section titles, OKR/Draft card titles |
| `--text-md` | `0.9375rem` (15px) | `600` | `1.45` | `-0.005em` | Sub-headings, task titles, Now-Focus title |
| `--text-base` | `0.875rem` (14px) | `400` | `1.55` | `0` | Default workspace body copy, chat prose, desktop inputs |
| `--text-sm` | `0.8125rem` (13px) | `500` | `1.45` | `0` | Secondary copy, buttons, metadata descriptions |
| `--text-xs` | `0.75rem` (12px) | `500` | `1.4` | `0.01em` | Badges, pills, captions, timestamps (**hard readability floor**) |

### Typography Rules
1. **No Sub-12px Body/Control Text**: Replace legacy `10px–11.5px` micro-labels with `--text-xs` (`0.75rem` / 12px) except purely decorative order indices inside compact tiles.
2. **Unitless Line-Heights Only**: Never declare `line-height` in `px` or `rem`.
3. **iOS 16px Input Anti-Zoom Rule**: On viewports `≤ 860px`, all `<input>`, `<select>`, `<textarea>`, `.agent-chat-textarea`, and `.rte-editor` enforce `font-size: 1rem` (`16px`) so iOS Safari/WKWebView never auto-zooms after `user-scalable=no` is removed.
4. **Tabular Numbers**: Every counter, percentage, time slot (`09:30–11:00`), duration, KPI figure, and date column applies `font-variant-numeric: tabular-nums`.
5. **Measure Cap**: Long-form prose (Reviews Markdown, Agent chat messages, Usage Guide cards) caps readable line width (`max-width: 72ch` / `820px` thread container).

---

## 4. Spacing, Radii, Elevation & Z-Index

### Spacing Rhythm (`4px` base)
`--space-1` (`4px`) · `--space-2` (`8px`) · `--space-3` (`12px`) · `--space-4` (`16px`) · `--space-5` (`20px`) · `--space-6` (`24px`) · `--space-8` (`32px`) · `--space-10` (`40px`)

### Concentric Border Radius Scale
- `--radius-xs: 6px` — Inline tags, small badges, code spans
- `--radius-sm: 10px` — Inputs, buttons, nested list rows, chips
- `--radius-md: 14px` — Inner cards, callouts, composer boxes, draft cards
- `--radius-lg: 18px` — Primary Liquid Glass panels, popovers, dialogs
- `--radius-xl: 22px` — Floating navigation sidebar, major workspace shells
- `--radius-full: 9999px` — Pills, segmented switches, floating orbs
- **Concentric Rule**: Where an inner element sits evenly inside a padded container (`padding ≤ 24px`), `outer_radius ≈ inner_radius + padding` (e.g., `10px` item inside `8px`-padded panel → `18px` outer radius).

### Elevation & Liquid Glass Tiers
1. **Tier 0 (Canvas)**: `--bg` + `#clotho-starfield` background canvas (`z-index: 0`).
2. **Tier 1 (Surface)**: `--surface` / `--surface-subtle` inside panels (`border: 1px solid var(--border)`).
3. **Tier 2 (Liquid Glass Panel)**: `--glass-bg` + `backdrop-filter: saturate(145%) blur(var(--glass-blur-px))` + `--glass-shadow` + `1px solid var(--glass-border)`.
4. **Tier 3 (Floating Chrome)**: Topbar backdrop (`35%` frosted), floating sidebar, floating Schedule Assistant Orb (`--glass-shadow-float`).
5. **Tier 4 (Overlays)**: Popovers, pickers, modals, confirmation dialogs, toasts — backed by an opaque/frosted scrim with `overscroll-behavior: contain`.

### Canonical Z-Index Stack
| Token | Value | Layer |
| :--- | :--- | :--- |
| `--z-canvas-bg` | `0` | `#clotho-starfield` ambient background canvas |
| `--z-sticky` | `25` | Sticky list sidebars, sticky collapse buttons |
| `--z-topbar-backdrop` | `75` | Scroll-reactive topbar frosted backdrop |
| `--z-chrome` | `85` | Sidebar, mobile tabbar, topbar modules |
| `--z-fab` | `95` | Bottom-right floating Schedule Assistant Orb & popover |
| `--z-popover` | `140` | Dropdown menus, model switcher, `NotionPickers` popovers |
| `--z-modal` | `200` | `#modal-overlay` dialogs |
| `--z-confirm` | `250` | `#clotho-confirm-overlay` destructive confirmations |
| `--z-toast` | `300` | `#toast-container` live-region announcements |
| `--z-fx-overlay` | `120` | `#clotho-fx-overlay` (`pointer-events: none` foreground particles, below modals & pickers!) |

---

## 5. Cross-Platform Companion Docs

- Machine-readable token source: [`DESIGN-TOKENS.json`](DESIGN-TOKENS.json)
- Component contracts & state matrices: [`COMPONENTS.md`](COMPONENTS.md)
- Motion curves, durations & Canvas rules: [`MOTION.md`](MOTION.md)
- Web/PWA, macOS & iOS implementation guide: [`PLATFORM-GUIDELINES.md`](PLATFORM-GUIDELINES.md)
