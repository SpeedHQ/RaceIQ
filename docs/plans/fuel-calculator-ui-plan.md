# Overlay menu: UI plan

Contract: [overlay menu contract](fuel-calculator-contract.md)

## Scope
Owns `apps/client/src/components/streaming/**` (menu widget, menu modal, fuel calculator panel), `apps/client/src/routes/overlay.tsx` if needed, widget lists/editor copy, `apps/client/messages/en.json` keys.

## Tasks
1. `menu` button widget; `fuelcalc` widget removed, calculator becomes an always-expanded panel.
2. Modal menu with tabs Fuel calculator / Race planner, centred on the button's monitor; close via ✕, backdrop, Esc; POSTs open state.
3. Race planner tab: `RaceStrategyHostProvider` + `RaceStrategyPlanner` with live game and session.
4. `menu` hidden from streaming (OBS) widget list.

## Acceptance
- U1 (M1/M3): open/close posts state; Esc/backdrop/✕ close.
- U2 (M4): calculator parity; planner renders and works.
- U3: menu not offered as browser source.
