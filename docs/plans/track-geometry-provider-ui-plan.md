# Track geometry provider — UI plan

Implements the client side of the [contract](track-geometry-provider-contract.md). Server and asset side: [backend plan](track-geometry-provider-backend-plan.md).

## Scope

In: delete every geometry flip from client and replay rendering; geometry draws as served.
Out: server loaders, assets, extractors, parsers, visual redesign.

## Owned files

- `packages/shared/racing/tracks/projection.ts` — `makeTrackProjection` stops mirroring X.
- `packages/lap-replay/ui/SpectateSceneRuntime.ts` — delete geometry flip (`needsTrackFlip(gameId) !== flipSceneX → flipBoundaries`).
- `packages/lap-replay/ui/SpectateOverview.tsx` — draw `x - minX`; drop `sceneFlipX` branch.
- `apps/client/src/components/comparison/CompareTrackMap.tsx`, `apps/client/src/components/analyse/track-map/static-drawing.ts`, `apps/client/src/components/CarWireframe.tsx`, `apps/client/src/components/home/DashboardInsights.tsx`, `apps/client/src/lib/canvas/draw-track.ts` — remove geometry flips.
- `apps/client/src/components/live-track/draw-live-track.ts` — `isGameCoords` no longer keyed on `forza|f1-2025` literals; uses server-provided centerline for every game.
- Tests: `packages/lap-replay/test/unit/spectate-track-geometry.test.ts`, `apps/client/test/static-track-drawing.test.ts`.

## Dependencies

Starts in parallel with backend B4 using contract-conforming fixtures. Telemetry arrives canonical from the parsers (contract D4); this plan adds no conversion. Visual verification needs backend B3 (regenerated assets), B10 (parser fix) and B12 (backfill) merged.

## Tasks

- **U1.** `makeTrackProjection`: identity X; update callers expecting mirrored output.
- **U2.** Client track maps (analyse, compare, live, dashboard, wireframe): delete geometry flips.
- **U3.** Replay: Spectate geometry and overview map unflipped.
- **U4.** Update U-owned tests to the no-flip rule.

## Edge cases

|Case|Handling|AC|
|---|---|---|
|iRacing lap-fraction maps (`iracing-map`)|No X/Z flip involved; path unchanged|C3, E6|
|Telemetry overlay on canonical map|Telemetry already canonical (D4); drawn as-is|C3, C8, E6|
|Replay scenery|Mirrored only by `sceneFlipX` (D5): F1 false, FM true|C6, E7|
|Old-frame recorded outline served before backfill|Not possible: backfill runs at startup before routes serve|C9, E8|

## Verification

Orchestrator, after backend and UI writers stop: `bun run typecheck`, `bun run lint`, U4 tests, contract E6 and E7 via `bun run test:e2e --affected`, browser check of Brands Hatch (AC EVO) and Spa (F1 25) maps.

## Acceptance

C2 and C3 (client), C6 from the contract, backed by E6 and E7.
