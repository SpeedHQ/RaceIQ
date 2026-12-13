# Practice overlay widgets: UI plan

Contract: [practice overlays contract](practice-overlays-contract.md).

## Scope

- Widgets `brakepoints`, `throttlepoints`, `pit` in `apps/client/src/components/streaming/widgets/` with projections in `apps/client/src/lib/overlay-widgets/`.
- Registration everywhere a widget id is enumerated: copy map in `OverlayLayoutEditor.tsx`, widget render switch, previews/sample data, availability, `/overlay` route params (`reference`), stories if they enumerate widgets.
- Reference select for marker widgets in `OverlayLayoutEditor` and `OverlayEditToolbar`; edit helper in `apps/client/src/lib/overlay-layout-edit.ts`.
- Starter presets in `apps/client/src/lib/overlay-starter-presets.ts`.
- Copy in every `apps/client/messages/*.json`.
- `UNRELEASED.md` (extend existing overlay bullet), `user-docs/guides/streaming-overlays.md`, widget rows in `docs/plans/game-overlays-contract.md`.

## Acceptance criteria

- UB1: both marker widgets render countdown, reference values, result tag, reference label; states per contract (PW1, PW3).
- UB2: reference select saves through the layout draft (PW2); OBS `reference` param honoured.
- UB3: `pit` renders per contract (PW4).
- UB4: units convert metric/imperial.
- UB5: catalog previews and sample data for all three.

## End-to-end

- E1 (PW1, UB1): `/overlay?widget=brakepoints` with replayed telemetry containing `context.inputMarkers` shows a countdown and result tag.
- E2 (PW2, UB2): editor reference select → Save → `GET /api/overlays/layout` holds `reference`.
- E3 (PW3): replay too short to complete a reference lap → no fabricated values.
- E4 (PW4, UB3): `/overlay?widget=pit` shows pit-in laps and limiter.
- E5 (PW5): invalid `reference` PUT → 400.
- E6 (PW3): replay with `inputMarkers=unsupported` (server sends `available: false`) → both marker widgets show unsupported with no values.
