# Track geometry provider — backend plan

Implements the server and asset side of the [contract](track-geometry-provider-contract.md). Client side: [UI plan](track-geometry-provider-ui-plan.md). Extractor fixes: [extractions plan](track-geometry-provider-extractions-plan.md).

## Scope

In: provider interface, per-game providers, central aggregator, route/consumer migration, handedness audit of every asset source, F1/FM parser frame fix, `sceneFlipX` correction, removal of the lap-averaged recorded outline, iRacing outlines, asset refresh from fixed extractors, data tests, README frame doc.
Out: raw capture rewrite (re-parsed on read), client rendering (UI plan).

## Owned files

- `packages/game-sdk/src/games/types.ts` — `TrackGeometryProvider`, `ServerGameAdapter.trackGeometry`.
- New `packages/tracks-catalogue/server/track-geometry.ts` — aggregator.
- Per-game provider modules in each `packages/game-<id>/src/` (fm-2023, f1-2025, acc, ac-evo, lmu, ams2, iracing), registered on the server adapter.
- Consumers: `packages/tracks-catalogue/server/geometry-routes.ts`, `support.ts`, `catalog-routes.ts`, `packages/backend-core/tracks/info.ts`.
- `packages/game-catalogs/src/racing/tracks/geometry/extracted.ts`, `outlines.ts` — per-game branches move into providers; generic parsers (`native-svg.ts`, `acc-svg.ts`, `ac-evo-svg.ts`) stay as libraries.
- Assets: `packages/game-*/assets/tracks/*.track.svg` (≈70 FM, 25 F1, 26 ACC, 41 AC EVO, 37 LMU, 200+ AMS2), iRacing official outlines.
- RaceIQ-side sources: iRacing outline sources. Game extractors live in `SpeedHQ/extractions` (fm-2023, f1-2025, acc, ac-evo, lmu, ams2 exporters) and are owned by the [extractions plan](track-geometry-provider-extractions-plan.md).
- Parsers: `packages/game-f1-2025/src/f1-state.ts:898`; `packages/game-fm-2023/src/parser.ts:131`, `packages/game-fm-2023/src/game-parser.ts:17`.
- `sceneFlipX`: `packages/game-f1-2025-metadata/src/index.ts:38`.
- Recorded outline removal: `packages/game-catalogs/src/racing/tracks/recording/outlines.ts`, lap-detector callers, outline routes; migration v91 in `packages/db/migrations.ts` drops `track_outlines`.
- Committed derived assets: `packages/shared/data/tracks/verified.json`. The per-game `{f1-2025,fm-2023}/*-centerline.csv` files are deleted; their centerlines come from each `.track.svg` `center-line` path.
- Tests and track data README.

## Tasks

- **B1. Audit handedness per source (prerequisite).** Data test over committed assets: shoelace sign vs published lap direction (clockwise: Spa, Monza, Silverstone, Brands Hatch, Catalunya, Road Atlanta, Road America; anticlockwise: Interlagos, Austin, Imola, Baku, Yas Marina, Laguna Seca, Mount Panorama, Kyalami), plus turn sign of guide-labelled left/right-hander segments to tell a mirror from reversed point order. Output: per game `nativeMirrorX`, handed to extractions X1/X2.
- **B2. Fix RaceIQ-side sources.** Regenerate committed F1/FM centerline CSVs and re-sign `verified.json`; iRacing official outline loader verified canonical (fix its source data if mirrored).
- **B3. Refresh assets** from the fixed extractors (extractions X4); commit copied SVGs. No in-code or one-off rewrite of extractor output.
- **B4. Contract types** in `game-sdk`.
- **B5. Per-game providers** (parallel, one owner per game package): move the game's branch from `extracted.ts`/`outlines.ts`/`support.ts`/`geometry-routes.ts` into its provider. Keep behaviour: AC EVO routeId + Tourist trim + recorded-line alignment; LMU right-edge reversal; iRacing official SVG / recorded trace / official outline order; AMS2 `tracks.json` lookup; FM altitude.
- **B6. Aggregator + consumer migration:** route, `resolveTrackOutline`, `resolveTrackSegments`, catalog routes, `tracks/info.ts` call `getTrackGeometry`; delete string-`gameId` geometry branches; centerline midpoint synthesis moves into the aggregator; `coordSystem` returns adapter value.
- **B7. Remove geometry flip helpers** from `packages/shared/racing/tracks/coords.ts` (`needsTrackFlip`, `flipPoints`, `flipBoundaries`) once UI plan U1–U3 drop their callers.
- **B8. Tests:** E2, E3, E8 (old recorded outlines ignored) and E9 (fixture re-parse overlay) tests; update `apps/backend/test/unit/tracks/model/ac-evo-native-geometry.test.ts`, `segment-alignment.test.ts`, `motec-import.test.ts`, `tourist-open-route.test.ts`, `game-f1-2025/test/f1-indexed-replay.test.ts` (drop `standard-xyz`), `test-support/src/tracks/segment-svg.ts`, and F1/FM parser tests asserting `PositionX`.
- **B9. Docs:** track data README frame section; `docs/architecture/overview.md` geometry + parser frame boundary; `UNRELEASED.md` fix (mirrored track maps; maps always use bundled track data).
- **B10. Parser frame fix:** F1 drops `-m.posX`; FM mirrors per track (`fmMirrorsX`: Z by default, X on Spa, Daytona and Brands Hatch) with matching yaw in both parser entry points. Any other F1/FM position-derived field (velocity X, yaw/heading sign, `WorldPosition`-style channels) checked for the same convention and kept consistent with positions.
- **B11. Scenery flag:** F1 `sceneFlipX` → `false`; FM stays `true`; verify with E7.
- **B12. Remove recorded outlines (D6):** delete the lap-averaged outline recorder, its readers, the recompute/delete outline routes and the live map's delete-map action; providers serve asset outlines only; migration v91 drops `track_outlines`. No startup backfill.

Order: B1 → (B2→B3 per source ∥ B4→B5 per game ∥ B10→B11 ∥ B12) → B6 → B7 → B8/B9. B5 workers need only B4 types.

## Edge cases

|Case|Handling|AC|
|---|---|---|
|Game without geometry|No `trackGeometry`; aggregator `null`; route `200 null`|C1, E1|
|AC EVO free-roam without `routeId`|Provider returns `null`|E4|
|AC EVO Tourist (shares Nordschleife coords)|Trim stays inside AC EVO provider; regenerated assets keep shared coords consistent|E4|
|ACC SVG fallback for AC EVO names|Both sources canonical after B3, so the fallback needs no conversion|C2|
|LMU right edge reversed in source|Order fix stays in parser; it is not a mirror|C2|
|Mirror vs reversed point order|Shoelace alone can't distinguish; B1 also checks labelled corner turn sign|C2|
|Segment fractions|Unchanged under mirror (arc length preserved); segments JSON stores fractions only|C5|
|Extractor fix pending in `SpeedHQ/extractions`|B3 blocks for that game; assets are never hand-patched in RaceIQ|C4|
|Scenery alignment (F1, FM, AC EVO replays)|Scenery native; `sceneFlipX` (D5) mirrors scenery only|C6, E7|
|`computeAlignment` flipX search (`geometry/points.ts`)|Kept for telemetry→geometry fitting; E5/E9 assert it picks no flip for every game|C5|
|Old `*-computed-average.csv` files in DATA_DIR|Never read; left on disk|C9, E8|
|Exported lap zips / MoTeC files from old builds|Contain raw captures → re-parsed on import, auto-correct|C8|

## Verification

Orchestrator runs once after all writers stop: `bun run typecheck`, `bun run lint`, focused tests above, E1–E5, E7–E9, `bun run test:e2e --affected`. Outcomes recorded in the PR.

## Acceptance

C1, C2, C3 (server), C4, C5, C6, C7, C8, C9, each backed by the E-scenario listed.
