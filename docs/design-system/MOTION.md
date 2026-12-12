# Clotho Motion & Interaction System (`MOTION.md`)

> Grounded in **Emil Kowalski's Design Engineering philosophy** and **Jakub Krehel's `better-motion` & `better-accessibility` rules**.

---

## 1. Motion Principles

1. **Purpose Over Decoration**: Every transition must serve spatial orientation, press feedback, or state clarity. If a control is triggered 50+ times a day (tab switches, keyboard shortcuts, typing), keep it instant (`0ms`) or ≤ `140ms` opacity/color only.
2. **Interruptible Transitions Over Keyframes**: Use CSS `transition` on toggled/dynamic UI (popovers, dropdowns, toasts, orb bubble, sidebar collapse) so rapid repeated triggers smoothly retarget mid-flight instead of snapping back to frame 0. Reserve `@keyframes` strictly for continuous loaders (`.mini-spinner`, `.agent-thinking-dots`).
3. **Only Animate Compositor Properties**: Animate `transform`, `opacity`, and `clip-path`. Never write `transition: all`. Avoid animating `width`, `height`, `top`, `left`, or `margin` except single-element chrome layout transitions (sidebar collapse).
4. **Exit Faster Than Enter**: Enters establish presence (`200ms–320ms`); exits get out of the user's way (`140ms–160ms`).
5. **Origin-Aware Popovers, Centered Modals**: Popovers scale from their trigger edge (`transform-origin: bottom right` on the Schedule Orb popover, `top right` on model dropdown). Centered modals keep `transform-origin: center` and enter from `scale(0.98)` (never `scale(0)`).
6. **Zero Smear on Theme Switch**: Switching Light/Dark or Stars/Snow **suppresses** all transitions for one frame (`html.theme-switching * { transition: none !important; }`) instead of animating every background and border simultaneously.

---

## 2. Canonical Motion Tokens

| Token | Value | Purpose |
| :--- | :--- | :--- |
| `--ease-out` | `cubic-bezier(0.23, 1, 0.32, 1)` | Enters, exits, press feedback, popovers, panels |
| `--ease-in-out` | `cubic-bezier(0.77, 0, 0.175, 1)` | On-screen morphing & sidebar width collapse |
| `--ease-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | Mobile sheets & drawer slides |
| `--dur-press` | `140ms` | Button / chip `:active` tactile press (`scale(0.96)`) |
| `--dur-fast` | `150ms` | Hover color/border shifts, tooltip/bubble show, exit transitions |
| `--dur-popover` | `200ms` | Dropdowns, Floating Schedule Orb popover, `NotionPickers` |
| `--dur-modal-enter` | `300ms` | Modal dialog entrance (`scale(0.98)` + `opacity: 0 → 1`) |
| `--dur-modal-exit` | `160ms` | Modal dialog exit (`opacity: 1 → 0`) |
| `--dur-drawer` | `360ms` | Left sidebar collapse/expand, mobile bottom sheets |

---

## 3. Component Motion Recipes

| Component | Trigger | Properties | Duration & Curve | Origin / Scale |
| :--- | :--- | :--- | :--- | :--- |
| **Buttons & Chips** | `:not(:disabled):active` | `transform` | `140ms var(--ease-out)` | `scale(0.96)` (brief tactile confirmation; stays enabled under reduced motion) |
| **Hover Highlights** | `@media (hover: hover) and (pointer: fine)` | `background-color, border-color, color` | `150ms ease-out` | None (zero layout shift) |
| **Floating Orb Popover** | Open / Close toggle | `transform, opacity` | Enter `200ms`, Exit `150ms var(--ease-out)` | `transform-origin: bottom right`; `scale(0.96) translateY(8px)` → `1` |
| **Orb Hover Greeting Bubble** | Orb hover/focus or proactive nudge | `transform, opacity` | `180ms var(--ease-out)` | `translateX(8px) scale(0.96)` → `0, 1` |
| **Modals (`#modal-dialog`)** | Open / Close | `transform, opacity` | Enter `300ms`, Exit `160ms var(--ease-out)` | `transform-origin: center`; `scale(0.98)` → `1` |
| **Toasts** | Mount / Dismiss | `transform, opacity` | `240ms var(--ease-out)` | `translateY(-8px)` → `0` |
| **Tab Content & Views** | Tab / Nav click | None (instant) | `0ms` | Instant switch; never delay high-frequency navigation |
| **Theme Switch** | Light/Dark or Stars/Snow change | `transition: none !important` (1 frame) | `0ms` | Instant clean swap without multi-node color smear |

---

## 4. Canvas Particle Engine (`starfield.js`) Rules

The existing dual-layer Canvas engine (`#clotho-starfield` + `#clotho-fx-overlay`) is preserved as a signature brand feature, governed by strict performance & accessibility rules:
1. **Honors `prefers-reduced-motion: reduce`**:
   - Automatically stops the 60fps `requestAnimationFrame` loop, disables falling/sliding/comet-trail/typing-hop physics, and renders a single calm static constellation (Stars) or subtle frost backdrop (Snow).
   - Listens to `matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", ...)` so OS toggles apply live.
2. **User Pause / Off Control (WCAG 2.2.2)**:
   - Expose a **"动态背景特效（开启 / 静态省电）"** toggle in **设置 → 主题与外观** persisted in `localStorage.clotho_bg_motion` (`"on"` | `"static"`) so any user can pause moving particles at will, independent of OS settings.
3. **Background Tab / Hidden Window Throttling**:
   - Pause `requestAnimationFrame` on `document.visibilitychange` (`document.hidden === true`) to ensure zero idle CPU/battery drain on MacBook and iPhone.
4. **Layering Guarantee**:
   - `#clotho-fx-overlay` sits at `--z-fx-overlay: 120` with `pointer-events: none` — strictly **below** popovers (`140`), modals (`200`), confirmations (`250`), and toasts (`300`), ensuring snow/stars never draw over active dialogs or pickers.

---

## 5. Reduced-Motion Fallback Contract

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    scroll-behavior: auto !important;
  }
  .modal-dialog,
  .agent-sched-popover,
  .agent-sched-hover-bubble,
  .agent-icebreaker-card,
  .agent-sched-orb-btn,
  .toast {
    animation: none !important;
    transform: none !important;
    transition: opacity 150ms ease-out !important;
  }
  .agent-thinking-dots i {
    animation: none !important;
    opacity: 0.7;
  }
}
```
*(Note: `.mini-spinner` loading feedback and subtle button `:active` opacity/press feedback remain clear so loading & click confirmation never go silent.)*
