# Proximity radar — UI plan

Contract: [proximity-radar-contract.md](proximity-radar-contract.md)

## Scope

Owned files:
- `packages/shared/overlays/layout.ts` (`"radar"` widget id + default size 300×300)
- `apps/client/src/components/streaming/widgets/RadarWidget.tsx` (new)
- `apps/client/src/lib/overlay-widgets/radar.ts` (new: pure view-model from `LiveRadarData` to SVG geometry)
- `apps/client/test/overlay-widgets/radar.test.ts` (new)
- `apps/client/src/components/streaming/StreamOverlay.tsx`, `OverlayLayoutEditor.tsx`, `apps/client/src/lib/overlay-widget-availability.ts`, `apps/client/src/components/streaming/overlay-sample.ts`

Messages (already added, all locales): `overlays_streaming_widget_radar_title`, `overlays_streaming_widget_radar_description`, `overlays_radar_car_left`, `overlays_radar_car_right`.

Non-goals: computing positions client-side; any backend change.

## Tasks

1. Read `frame.context.radar` via `useWidgetFeed`; status: absent/null → unsupported, `waiting` → waiting, else live.
2. Render a square SVG, heading-up, player centred, ±`rangeM` window, faint range rings.
3. Cars are 2D top-down car sprites (body with rounded nose/tail, cockpit glass, four wheels), sized from `player.lengthM/widthM`; rotated by `headingRad` when non-null. Player sprite in accent colour; others neutral; `alongside` near → `var(--severity-caution)`, close → `var(--severity-critical)`.
4. Side warning bars at left/right edges driven by `left`/`right` (1 = single bar, 2 = double), labelled with car-left/right messages; for `native-side` only bars + player sprite.
5. Availability: radar requires `["motion.competitor.position-x", "identity.car-left-right"]` (any).
6. Edit-mode sample: add `context.radar` sample with 3 cars so the preview renders.

## Edge cases

|Case|Handling|AC|
|---|---|---|
|`radar` absent/null|unsupported frame|U-3|
|`state: "waiting"`|waiting frame|U-3|
|car at range edge|clipped by SVG viewBox|U-1|
|`headingRad` null|sprite axis-aligned|U-2|
|non-square widget|SVG `preserveAspectRatio` centred|U-1|

## Acceptance

- U-1: `forwardM>0` renders above centre; `rightM<0` renders left of centre (unit test on view-model).
- U-2: sprite rotation equals `headingRad` in degrees; null → 0.
- U-3: status mapping per table.
- U-4: side bars count 0/1/2 per side; aria-labels present.
- U-5: widget selectable in layout editor; hidden for FM 2023.

## Verification

- `bun test apps/client/test/overlay-widgets/radar.test.ts --timeout 60000`.
- Browser: overlay edit mode with sample data and live dev stream (shared IA-1, IA-2, IA-4).
- `bun run typecheck`, `cd apps/client && bun run lint`.
