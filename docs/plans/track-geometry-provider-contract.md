# Track geometry provider contract

Shared contract for the [backend plan](track-geometry-provider-backend-plan.md), the [UI plan](track-geometry-provider-ui-plan.md) and the [extractions plan](track-geometry-provider-extractions-plan.md). Combines the branch goal (one central track boundary provider with per-game adapters) with [SpeedHQ/RaceIQ#601](https://github.com/SpeedHQ/RaceIQ/issues/601) (one canonical geometry frame).

## Problem

- Geometry loading branches on `gameId` strings in `packages/tracks-catalogue/server/geometry-routes.ts`, `packages/tracks-catalogue/server/support.ts` (`resolveTrackOutline`, `resolveTrackSegments`), `packages/game-catalogs/src/racing/tracks/geometry/extracted.ts` (`getTrackBoundariesById`, `getTrackBoundariesByOrdinal`, `getTrackAltitudeByOrdinal`) and `packages/game-catalogs/src/racing/tracks/geometry/outlines.ts` (`getTrackOutlineById`, `getTrackRacelineById`), with LMU (`packages/game-lmu-metadata/src/track-boundaries.ts`) and AMS2 (`packages/game-ams2-metadata/src/track-boundaries.ts`) side paths.
- Geometry handedness differs per source. `makeTrackProjection` (`packages/shared/racing/tracks/projection.ts`) mirrors X unconditionally; `needsTrackFlip`/`flipBoundaries` (`packages/shared/racing/tracks/coords.ts`) key on `coordSystem === "standard-xyz"`, which no adapter declares, so they never run. `SpectateOverview.tsx` flips on `sceneFlipX`. Maps for some sources draw mirrored.

## Measured handedness (2026-12-12)

Recording fixtures in `packages/test-fixtures/artifacts/sessions` overlaid on current geometry, no transform. Telemetry sits on geometry as-is (mean nearest 3–6 m; mirrored 15–560 m) for every testable game, so **telemetry and geometry share each game's native frame: where geometry is mirrored, telemetry is mirrored too.** Screen direction uses X right, Z down; every circuit below is clockwise in reality.

|Game|Fixtures (track)|Drawn|Verdict|
|---|---|---|---|
|FM 2023|Road America ×2, Brands Hatch|CCW|Mirrored (telemetry + geometry)|
|F1 25|Lusail, Hermanos Rodriguez|CCW|Mirrored (telemetry + geometry)|
|ACC|Brands Hatch|CW|Canonical|
|AC EVO|Brands Hatch (mid session)|CW|Canonical; menu-exit fixture read CCW from a partial trace, re-check in B1|
|LMU, AMS2, iRacing|—|—|Unverified: fixtures did not parse in the probe; `sceneFlipX: true` on LMU/AMS2 suggests mirrored|

Cause: FM 2023 sends mirrored world X (game quirk; parser reads it raw at `packages/game-fm-2023/src/parser.ts:131`, `game-parser.ts:17`). F1 25 is mirrored by our parser (`packages/game-f1-2025/src/f1-state.ts:898` `PositionX: -m.posX`, "to match Forza's convention"); F1 geometry inherited that negation. Resolution: D4–D6.

## Decisions

- **D1. One central aggregation point.** `packages/tracks-catalogue/server/track-geometry.ts` exports `getTrackGeometry(gameId)`. It is the only module that resolves per-game providers. Every server consumer calls it. It aggregates; it does not transform coordinates.
- **D2. Fix handedness at extraction, never in code.** Every geometry asset on disk is stored in the canonical frame. A flipped extract is fixed in its exporter in `SpeedHQ/extractions` (or the RaceIQ-side writer for recorded/iRacing outlines) and the assets are re-exported. No loader, provider, aggregator, projection or renderer flips geometry X.
- **D3. Canonical frame.** Plan view with real-world handedness: X right, Z down on screen. A plain `(x - minX, z - minZ)` draws the real circuit; right-hand corners curve right.
- **D4. Telemetry is canonical from the parser.** Each parser emits positions in the D3 frame: F1 25 drops its X negation; FM 2023 negates X once in its parser, the single place the game's quirk is handled. No downstream code flips telemetry, so #577's helper is not needed for these games. LMU, AMS2 and iRacing get the same parser treatment if B1 measures them mirrored. Raw session captures store source bytes and are re-parsed on read, so they need no rewrite.
- **D5. Scenery.** `sceneFlipX` keeps meaning "installed game scenery is mirrored relative to the canonical frame": F1 25 → `false` (raw F1 world is canonical, verified by E7), FM 2023 stays `true`. It is never applied to geometry or telemetry.
- **D6. Backfill persisted parsed positions.** A one-shot, idempotent startup backfill negates X in every persisted artifact holding parsed F1/FM positions in the old frame: user recorded-outline CSVs (`userGameDir(gameId)/*.csv`, written by `packages/game-catalogs/src/racing/tracks/recording/outlines.ts`) and `track_outlines.outline` rows. Committed derived assets (`packages/shared/data/tracks/{f1-2025,fm-2023}/*-centerline.csv`) are regenerated in the repo, and `verified.json` signatures re-signed. Completion recorded per `(store, gameId)` in a marker row so a rerun never negates twice.

## Server interface

`packages/game-sdk/src/games/types.ts`:

```ts
interface TrackGeometryProvider {
  boundaries(trackId: string, options?: { routeId?: string }): TrackGeometry | null;
  outline(trackId: string, options?: { routeId?: string; sharedName?: string }): Point[] | null;
  raceLine(trackId: string): Point[] | null;
  altitude?(trackId: string): number[] | null;
}

interface ServerGameAdapter {
  // existing members …
  trackGeometry?: TrackGeometryProvider;
}
```

- `TrackGeometry`: `{ leftEdge: Point[]; rightEdge: Point[]; centerLine: Point[] | null; pitLane: Point[] | null; raceLine: Point[] | null }`, canonical frame, meters, read straight from assets.
- A game with no geometry omits `trackGeometry`; the aggregator returns `null`. No fallback game.

## HTTP

`GET /api/track-boundaries/:trackId` (`X-Game-Id` header, optional `routeId` query) — shape unchanged except `coordSystem`:

```json
{
  "leftEdge": [{ "x": 0, "z": 0 }],
  "rightEdge": [{ "x": 0, "z": 0 }],
  "centerLine": [{ "x": 0, "z": 0 }],
  "pitLane": null,
  "raceLine": null,
  "coordSystem": "acc"
}
```

- Geometry is always canonical. Clients never flip it.
- `coordSystem` is the requesting game's adapter `coordSystem` verbatim (fixes today's `lmu` vs `lmu-world` and `ac-evo` → `acc` mismatches). It describes telemetry only.
- Missing track or game without provider → `200 null` (unchanged).
- AC EVO free-roam map without `routeId` → `null`; with `routeId` → route geometry (unchanged).
- Outline and segment routes (`support.ts`) go through the same aggregator.

## Integration acceptance criteria

- **C1.** Every game with geometry (fm-2023, f1-2025, acc, ac-evo, lmu, ams2, iracing) serves boundaries/outline through `getTrackGeometry`; no consumer outside it branches on `gameId` to pick a geometry loader.
- **C2.** Every geometry asset draws the real circuit with no flip: shoelace sign matches the published lap direction; labelled left/right-hander segments turn the stated way.
- **C3.** No code flips geometry X: `needsTrackFlip`, `flipPoints`, `flipBoundaries`, the `makeTrackProjection` mirror and every renderer flip on geometry are deleted.
- **C4.** Every extractor/importer that writes geometry assets writes the canonical frame; re-running it reproduces the committed assets.
- **C5.** Recorded laps still align with curated outlines and segments for every game; line similarity and segment placement do not regress.
- **C6.** F1 25 and AC EVO replays still align with installed scenery.
- **C7.** Track data README documents the canonical frame and that extractors and parsers own it.
- **C8.** F1 25 and FM 2023 parsers emit canonical positions; replaying existing raw captures through them overlays canonical geometry with no flip.
- **C9.** After upgrade, every pre-existing F1/FM recorded outline and `track_outlines` row is in the canonical frame exactly once; a second start changes nothing; other games' data is untouched.

## Shared E2E scenarios

Owned by the backend plan's verification step; the UI plan references them.

|ID|Setup|Action|Expected|
|---|---|---|---|
|E1|Seeded DB (`bun run db:seed`), each game with geometry|`GET /api/track-boundaries/:trackId` per shipped track|Non-null for every track with assets; `coordSystem` equals adapter value|
|E2|Committed assets|Data test over every geometry asset for circuits with published direction or guide left/right text|Shoelace sign matches; corner turn signs agree|
|E3|Each extractor available in repo|Re-run on its fixture input|Output equals committed asset (canonical)|
|E4|AC EVO Tourist / free-roam|`tourist-open-route` test + `tracks.spec.ts` route case|Unchanged results|
|E5|Recording fixtures per game|Existing alignment / segment tests|Similarity and placement ≥ current baseline|
|E6|Playwright tracks catalogue, analyse, compare pages|Open track page, lap analyse, compare|Maps render unflipped; car trace overlays outline; Paddock Hill (Brands Hatch) draws right-hander|
|E7|F1 25, FM 2023 + AC EVO replay fixtures|Spectate replay|Car stays on scenery track; overview map matches|
|E8|DATA_DIR seeded with old-frame F1 + FM recorded outline CSVs and `track_outlines` rows, plus an ACC outline|Start server twice|After first start F1/FM X negated, ACC unchanged; second start no-op; marker rows present|
|E9|F1 + FM raw recording fixtures|Re-parse through fixed parsers, overlay on regenerated geometry|Mean nearest distance as-is < 10 m; mirrored ≫; circuits draw clockwise|
