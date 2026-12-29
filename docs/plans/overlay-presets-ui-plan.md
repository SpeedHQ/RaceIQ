# Overlay layout presets: UI plan

Contract: [overlay presets contract](overlay-presets-contract.md).

## Scope

- `apps/client/src/hooks/useOverlayPresets.ts`: query + save/delete mutations with `X-Game-Id`; invalidated on `overlay-presets-updated`.
- `apps/client/src/lib/overlay-starter-presets.ts`: Race and Practice starter layouts per game, filtered by `isWidgetAvailableForGame`.
- `apps/client/src/components/streaming/OverlayPresetControls.tsx`: game select, preset select (starters + user presets), Load, Save as, Overwrite, Delete; used by `OverlayLayoutEditor` and `OverlayEditToolbar`.
- `apps/client/messages/*.json`: new copy in all locales.
- E2E: `apps/e2e/tests/seeded/live/overlay-presets.spec.ts`.
- `UNRELEASED.md`, `user-docs/guides/streaming-overlays.md`.

Non-goals: auto-switching by session type; import/export.

## Acceptance criteria

- U1: Load replaces the draft; Save stores it (PC1). Unsaved edits prompt before Load.
- U2: Save as / Overwrite / Delete call the contract operations and show contract errors (duplicate name, limit) in-line.
- U3: presets listed only for the selected game (PC2); default game = active game, else first registered.
- U4: starters contain only widgets available for the selected game, fit the primary monitor from 1920×1080 up (Practice is laid out for 1920×1080), cannot be overwritten or deleted (PC6).
- U5: a second tab updates without reload (PC5).

## End-to-end

Real backend + client, settings.json reset per test (same harness as `overlay-layout.spec.ts`).

- E1 (PC1, U1): save "Race", change layout, save "Practice", load "Race", Save → `GET /api/overlays/layout` equals Race.
- E2 (PC2, U3): preset saved for game A absent when game B selected.
- E3 (PC4, U2): duplicate name shows error; storage unchanged.
- E4 (PC6, U4): load Practice starter → draft has only available widgets.
- E6 (PC6, U4): load the Race starter for two games → each stores its own layout, scaled and centred on the primary monitor.
- E5 (PC5, U5): delete in tab 1 removes it in tab 2.
