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
|AC EVO|Brands Hatch (mid session)|CW|Canonical|
|LMU|Bahrain Paddock|CCW|Mirrored (telemetry + geometry)|
|AMS2|Brands Hatch Indy ×2|CCW|Mirrored (telemetry + geometry)|
|iRacing|Daytona Road Course (real CCW), Road America|CW / CCW|Mirrored official maps (no world telemetry); shape-matched to FM centerlines|

Ledger: `apps/backend/test/integration/tracks/geometry-handedness.test.ts` (B1).

Cause: FM 2023, LMU and AMS2 send mirrored world coordinates (game quirk; parsers read them raw). FM 2023's raw world is a mirror of the real circuit, across Z on most tracks and across X on Spa, Daytona and Brands Hatch; LMU and AMS2 are a half turn plus a mirror. F1 25 is mirrored by our parser (`packages/game-f1-2025/src/f1-state.ts:898` `PositionX: -m.posX`, "to match Forza's convention"); F1 geometry inherited that negation. iRacing official maps are mirrored by our SVG parser (`packages/game-iracing/src/track-map-svg.ts`, `x: -point.x`). Resolution: D4–D6.

## Decisions

- **D1. One central aggregation point.** `packages/tracks-catalogue/server/track-geometry.ts` exports `getTrackGeometry(gameId)`. It is the only module that resolves per-game providers. Every server consumer calls it. It aggregates; it does not transform coordinates.
- **D2. Fix handedness at extraction, never in code.** Every geometry asset on disk is stored in the canonical frame. A flipped extract is fixed in its exporter in `SpeedHQ/extractions` (or the RaceIQ-side writer for recorded/iRacing outlines) and the assets are re-exported. No loader, provider, aggregator, projection or renderer flips geometry X.
- **D3. Canonical frame.** Plan view with real-world handedness: X right, Z down on screen. A plain `(x - minX, z - minZ)` draws the real circuit; right-hand corners curve right.
- **D4. Telemetry is canonical from the parser.** Each parser emits positions in the D3 frame: F1 25 drops its X negation; LMU and AMS2 rotate a half turn (negate X and Z) in their parsers; FM 2023 mirrors per track (`fmMirrorsX` in `@raceiq/game-fm-2023-metadata/racing/tracks/frame`: Z by default, X on ordinals 530, 840, 841, 860, 861; yaw follows) so every circuit faces within 90° of ACC, the single place each game's quirk is handled. The iRacing SVG map parser drops its X negation, and the iRacing normalizer drops its yaw negation so dead-reckoned paths (forward = `(sin yaw, cos yaw)`) draw canonical. No downstream code flips telemetry, so #577's helper is not needed for these games. Raw session captures store source bytes and are re-parsed on read, so they need no rewrite.
- **D5. `sceneFlipX` is deleted.** It meant "telemetry X runs opposite the replay scene"; once every parser is canonical it is false for every game. The only installed scenery (F1 25, AC EVO) is in each game's raw world frame, which is canonical for both. No replacement flag.
- **D6. No persisted parsed positions to convert.** Raw recordings stay byte-for-byte as the game sent them and are re-parsed on every load, so they need no migration. The lap-averaged recorded outline (`*-computed-average.csv` and `track_outlines`) is removed: bundled assets ship a centerline for every game, so there is no user-side geometry left in the old frame and no startup backfill. Migration v91 drops the `track_outlines` table; old CSVs in the data folder are ignored. Committed derived assets (`packages/shared/data/tracks/{f1-2025,fm-2023}/*-centerline.csv`, `*-boundaries.json`, `packages/game-iracing-metadata/src/track-maps/*.json`) are regenerated in the repo, and `verified.json` signatures re-signed if they cover them.

- **D7. Circuits face the same way as ACC.** Mirroring happens only in parsers (new and replayed telemetry) and the extractors; assets and UI never transform geometry. Each transform is a pure mirror (handedness preserved), chosen so shared circuits face within 90° of ACC. F1 25 and AC EVO agree within 5° except F1 Suzuka (−18.7°). FM 2023 worlds are mirrored inconsistently, so FM picks the mirror axis per track ordinal (D4) and the FM exporter in SpeedHQ/extractions uses the same table (`FM_X_MIRROR_ORDINALS`). Measured against ACC/AC EVO/F1 25/AMS2 (2026-12-13), FM lands within 6° except Brands Hatch (−28°), Spa (−43°), Catalunya (−57°), Hockenheim (−34°), VIR (−32°), Yas Marina (63°) and Indianapolis (≈90°). Ledger: `apps/backend/test/integration/tracks/geometry-rotation.test.ts`.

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
- **C6.** F1 25 and AC EVO replays still align with installed scenery; `sceneFlipX` no longer exists.
- **C7.** Track data README documents the canonical frame and that extractors and parsers own it.
- **C8.** F1 25, FM 2023, LMU and AMS2 parsers and the iRacing map parser emit canonical positions; replaying existing raw captures through them overlays canonical geometry with no flip; the B1 ledger reads canonical for every game.
- **C10.** Per-game rotation against ACC matches the D7 ledger; shared circuits not listed agree with ACC within 5°.
- **C9.** Every track outline comes from bundled assets; no lap-averaged outline is recorded, read or served, and a DATA_DIR holding old `*-computed-average.csv` files or `track_outlines` rows draws the same maps as an empty one.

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
|E8|DATA_DIR seeded with old-frame F1 + LMU `*-computed-average.csv` files and a `track_outlines` row|Start server, request those tracks' outlines|Outlines equal the bundled asset centerlines; `track_outlines` table gone after migration|
|E9|F1 + FM raw recording fixtures|Re-parse through fixed parsers, overlay on regenerated geometry|Mean nearest distance as-is < 10 m; mirrored ≫; circuits draw clockwise|
