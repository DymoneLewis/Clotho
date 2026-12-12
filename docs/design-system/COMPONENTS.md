# Clotho Component Specifications (`COMPONENTS.md`)

> Every component consumes semantic tokens from [`DESIGN-TOKENS.json`](DESIGN-TOKENS.json). No hardcoded hex literals, no bare `outline: none`, and no ungated touch `:hover`.

---

## 1. Universal Interaction & Accessibility Contract

All interactive components across Web/PWA, macOS, and iOS MUST satisfy:
1. **Native Semantics First**: Use `<button type="button">` for actions, `<a href>` for navigation, never `<div onclick>`. Never nest a `<button>` inside another clickable container.
2. **Visible Keyboard Focus**: Style `:focus-visible` (never bare `:focus` alone) with `outline: 2px solid var(--focus-ring-solid); outline-offset: 2px;` (contrast ≥ `3.0:1`). Preserve forced-colors outline.
3. **Touch-Safe Hover**: Gate pointer-only hover treatments inside `@media (hover: hover) and (pointer: fine)` to eliminate sticky hover states on iPhone/iPad.
4. **Minimum Hit Target**: Desktop controls ≥ `28px` (aim `34px–40px`); touch controls (mobile tabbar, icon buttons, chips, modal close) ≥ `44×44px` hit area (via padding or `::after` hit-target expansion without overlap).
5. **Icon Discipline**: Vector SVG with `stroke="currentColor"` (`1.5px–1.8px`), `flex-shrink: 0`; decorative icons carry `aria-hidden="true"`; icon-only buttons carry verb-first `aria-label` (e.g., `"关闭弹窗"`, `"删除对话"`).

---

## 2. Core Component Matrix

### 2.1 Buttons (`.btn`, `.btn-primary`, `.btn-danger`, `.btn-ghost`, `.ghost-icon-btn`)
| Variant | Surface / Fill | Border | Text | Hover (pointer only) | Active Press | Disabled |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Plain (`.btn`)** | `var(--surface-subtle)` | `1px solid var(--border-strong)` | `var(--text)` | `border-color: var(--text-strong); color: var(--text-strong)` | `scale(0.96)` (`140ms`) | `opacity: 0.45; cursor: not-allowed` (no press scale) |
| **Primary (`.btn-primary`)** | `var(--btn-primary-bg)` | `1px solid var(--btn-primary-bg)` | `var(--btn-primary-text)` | `background: var(--btn-primary-hover)` | `scale(0.96)` | `opacity: 0.45` |
| **Danger (`.btn-danger`)** | `var(--pill-red-bg)` | `1px solid var(--pill-red-border)` | `var(--pill-red-text)` | `border-color: var(--danger)` | `scale(0.96)` | `opacity: 0.45` |
| **Icon-only (`.ghost-icon-btn`)** | `transparent` | `1px solid transparent` | `var(--text-muted)` | `border-color: var(--text-strong); color: var(--text-strong)` | `scale(0.96)` | `opacity: 0.4` |

- **One Primary Per View**: Only the main forward CTA uses `.btn-primary`.

### 2.2 Segmented Controls & Mode Switcher (`.apple-segmented`, `.topbar-mode-switch`)
- **Structure**: Pill container (`--radius-full`, `padding: 3px`) with native `<button>` items (`role="group"` or `role="tablist"` + `aria-pressed` / `aria-selected`).
- **Active Item**: Monochrome high-contrast pill (`background: var(--text-strong); color: var(--bg)`).
- **Inactive Item**: `color: var(--text-muted)`; hover highlights border & text on pointer devices only.
- **No Tab-Content Enter Delay**: Tab body switches instantaneously (`0ms`) to preserve snappy high-frequency navigation.

### 2.3 Form Controls (`.input`, `.select`, `.textarea`, `.rte-editor`, `.agent-chat-textarea`)
- **Visible Boundary**: `border: 1px solid var(--border-control)` (verified ≥ `3.0:1` against `--surface`).
- **Focus State**: `border-color: var(--focus-ring-solid); box-shadow: 0 0 0 3px var(--focus-ring)`.
- **Labels**: Every field pairs with a visible `<label for>` (or explicit `aria-label` when visual context acts as label, such as bottom chat composer). Placeholders provide realistic examples, never instructions.
- **Mobile Anti-Zoom**: At `max-width: 860px`, all text inputs & contenteditable editors resolve to `font-size: 1rem` (`16px`).
- **Agent Bottom Composer (`.agent-composer-box`)**: Default `rows="1"` (`min-height: 1.5rem`, unitless `line-height: 1.5`), auto-grows to `max-height: 9.75rem`, right-aligned Send button directly beneath input; replaced by locked `.agent-archived-banner` once adopted.

### 2.4 Liquid Glass Surfaces & Cards (`.glass-panel`, `.card`, `.okr-card`, `.agent-draft-card`)
- **Surface Material**: `background: var(--glass-bg); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); box-shadow: var(--glass-shadow); border-radius: var(--radius-lg)`.
- **Connected 3-Mode Comparison Tabs (`.draft-mode-tabs` + `.draft-mode-card-body`)**: Active tab merges seamlessly into the panel below using `1px` uniform border and `10px` SVG concave fillets (`.draft-tab-fillet`).
- **Inner Cards**: Use `--surface` / `--surface-subtle` with `--radius-sm` or `--radius-md` obeying concentric radius parity (`outer = inner + padding`).

### 2.5 Modals, Confirmations & Popovers (`#modal-overlay`, `#clotho-confirm-overlay`, `.agent-sched-popover`, `NotionPickers`)
- **Overlay Contract**:
  - Container carries `role="dialog"`, `aria-modal="true"`, and `aria-labelledby` (referencing the sticky modal title).
  - Background `#app-shell` receives `inert` while modal is open.
  - On open: save `document.activeElement`, move focus to modal title/first interactive control (or cancel button for destructive dialogs).
  - On `Escape` or close button (`#m-close`, sticky top-right with `aria-label="关闭弹窗"`): close modal, remove `inert`, and restore focus to saved trigger.
  - Scroll containment: `overscroll-behavior: contain` on `.modal-dialog`, `.agent-sched-popover-body`, `.agent-chat-scroll`, and `.agent-sessions-rail`.
- **Destructive Actions**: All soft-delete ("废弃") and permanent purge actions use in-app `showConfirmDialog` with verb-first action labels (`"确认废弃"`, `"永久删除"`), never browser `window.confirm()`.

### 2.6 Toast Notifications (`#toast-container`)
- Mounted empty at boot with `role="status" aria-live="polite" aria-atomic="true"`.
- Error toasts use `role="alert"` and stay visible longer (or until dismissed) with actionable recovery copy.
- Enter/exit driven by interruptible CSS transitions (`transform`, `opacity`) — never restarts abruptly when multiple toasts stack.

### 2.7 Agent Workspace Components
- **Session History Rail (`.agent-sessions-rail`)**: Each row uses a semantic `<div class="agent-sess-item">` containing a primary `<button type="button" class="agent-sess-select-btn">` (keyboard focusable!) + sibling `<button type="button" class="agent-sess-del-btn" aria-label="删除对话">`.
- **Reality Workload Card (`.agent-workload-card`)**: Semantic border & badge (`节奏健康` / `负载偏紧` / `明显过载`) paired with text label + icon (never color alone) + tabular numeric metrics.
- **Open-Choice Question Card (`.agent-questions-wrap`)**: Clickable `<button>` options displaying `label` + `pace_hint` + `AI 推荐` pill, optional custom `<input>`, plus primary `选好了，继续` and secondary `拿不准，按你推荐的继续`.
- **Today Floating Schedule Orb (`.agent-sched-fab-wrap`)**: `54×54px` circular Liquid Glass button (`aria-expanded`, `aria-controls="agent-sched-popover"`), hover/nudge greeting bubble (never blocks taps, `pointer-events: none`), and origin-aware popover (`transform-origin: bottom right`).

### 2.8 Native Shell Components (macOS & iOS — Hybrid Path 1)
- **macOS Splash / Error Screen (`main.swift`)**: Mirrors `DESIGN-TOKENS.json` monochrome primary button (`--btn-primary-bg`), AA text colors, and Stars/Snow light/dark backgrounds; never uses `#007aff` white-on-blue failing buttons.
- **iOS `ServerSetupView` & `RootView` Offline Overlay**: Uses SwiftUI semantic Dynamic Type fonts (`.headline`, `.subheadline`, `.caption`, `.footnote`), `@Environment(\.dismiss)`, `.presentationDetents([.large])`, haptic feedback, and Clotho monochrome primary styling harmonized with `DESIGN-TOKENS.json`.
