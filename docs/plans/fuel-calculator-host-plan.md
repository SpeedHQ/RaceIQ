# Overlay menu: desktop host plan

Contract: [overlay menu contract](fuel-calculator-contract.md)

## Scope
Owns `apps/desktop/src-tauri/src/overlay.rs`, `apps/desktop/e2e/overlay-windows.e2e.ts`.

## Tasks
1. `menuOpen` on the apply record (default false); interactive widget set `["menu"]`.
2. Menu open: ignore_cursor_events(false) on the whole canvas, clear `WS_EX_NOACTIVATE`, focus canvas, skip focus-return, keep overlay shown.
3. Menu closed: rect mode, NOACTIVATE, foreground back to the game window.

## Acceptance
- H1 (M1): no hide while canvas is foreground in locked mode.
- H2 (M2): open → whole canvas interactive and focused.
- H3 (M3): close → game foreground restored; rect click-through again.
- Unit tests for record parsing (`menuOpen` default) and state decisions.
