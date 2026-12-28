# Overlay menu: backend plan

Contract: [overlay menu contract](fuel-calculator-contract.md)

## Scope
Owns `packages/shared/overlays/layout.ts`, `apps/backend/src/overlays/host-channel.ts`, `apps/backend/src/routes/overlays-host-routes.ts` (or a sibling route file), their tests. Fuel calculator route and calc stay as built.

## Tasks
1. Replace `fuelcalc` with `menu` (56×56), `INTERACTIVE_OVERLAY_WIDGETS = ["menu"]`; parse legacy `fuelcalc` placements as `menu` 56×56.
2. `menuOpen` flag in the host channel, emitted on the `apply` record; reset rules per contract.
3. `POST /api/overlays/menu { open }` → 204, 400 on bad body.

## Acceptance
- B1 (M5): legacy placement parse test.
- B2: POST toggles `menuOpen` in the next apply record; reset on stop / edit / no menu placement.
- B3: bad body → 400.
