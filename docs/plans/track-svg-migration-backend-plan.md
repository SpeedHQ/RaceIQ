# Track SVG migration — backend plan

Contract: [track-svg-migration-contract.md](track-svg-migration-contract.md). Depends on: [extractions plan](track-svg-migration-extractions-plan.md) X1 (SVG assets present). Parallel with: [UI plan](track-svg-migration-ui-plan.md).

## Scope

Load FM/F1 boundaries from `.track.svg`; delete TUMFTM data, readers, importers and FM calibration; delete FM/F1 `*-boundaries.json`.

Owned paths:

- `packages/shared/racing/tracks/geometry/` — new `native-svg.ts` (generic loader by game + slug, `racing-line` optional, anchored at `start-finish`); delete `shared.ts`; `types.ts` drop `TrackSource` `"tumftm"`/`"osm"`.
- `packages/game-catalogs/src/racing/tracks/geometry/extracted.ts` — FM/F1 branch of `getTrackBoundariesByOrdinal` reads SVG; remove `loadBoundaryByName` fallback in `getTrackBoundariesByOrdinal`.
- `packages/game-catalogs/src/racing/tracks/geometry/outlines.ts` — delete `TRACK_FILES`, `loadOutlineByName`, `loadBoundaryByName`, `OUTLINE_LENGTH_KM`, GPS projection/interpolation, `getBundledOutlineByOrdinal`, `hasBundled*ByOrdinal`, `getTrackSource`; keep ordinal→name helpers still referenced.
- `packages/game-catalogs/src/racing/tracks/recording/outlines.ts` — drop `loadSharedOutline` and bundled-TUMFTM fallbacks (lines ~30–45, ~402–463).
- `packages/tracks-catalogue/server/geometry-routes.ts`, `catalog-routes.ts` — remove TUMFTM fallback block (~134–185), calibration endpoints, `loadSharedOutline` availability check.
- `packages/game-fm-2023/src/track-calibration.ts` + its test, `index.ts` (`trackCalibration`, `getForzaSharedOutline`); `packages/game-sdk/src/games/types.ts` (`TrackCalibration`, `trackCalibration?`); `packages/backend-core/telemetry/live-pipeline.ts` (feed/reset calls, `_calibrationBoundary`).
- `packages/tooling-data/src/tracks/import-tumftm-boundaries.ts`, `packages/tooling-data/src/games/f1-2025/import-tracks.ts` — delete; `migrate-variant-corner-names.ts` drop `"tumftm"` filter.
- Data: delete `packages/shared/data/tracks/tumftm/` (80 files), `fm-2023/*-boundaries.json` (71), `f1-2025/*-boundaries.json` (24). Keep `*-centerline.csv` and `*-segments.json` (still read by outlines/curation).
- Docs: delete `docs/architecture/track-calibration.md`; update `packages/backend-core/tracks/README.md`, `packages/shared/data/tracks/README.md`, `packages/tooling-data/src/tracks/README.md`, links in `docs/`.
- Tests: `packages/lap-replay/test/unit/spectate-track-geometry.test.ts` (`coordSystem: "tumftm"` fixture → `"forza"`), LMU route test referencing calibration, `packages/game-fm-2023/test/unit-files.txt`.
- `UNRELEASED.md`.

Non-goals: client code (UI plan); ACC/AC Evo/AMS2/LMU loaders beyond extracting the shared parser; curated segments; new racing-line UI.

## Tasks

- B1. Pre-check with `fallow dead-code --trace` on each deleted export and `rg` for `altitude`/`waypoints` readers of FM/F1 JSON (contract says none; stop if one exists).
- B2. Extract `parsePath`/`sample`/`align` from `acc-svg.ts` into `native-svg.ts`; ACC and AC Evo loaders call it (no behaviour change; their racing-line stays required by their own call).
- B3. FM/F1 loader via `native-svg.ts` reading `gameAssetsDir(gameId)/tracks/<slug>.track.svg`; slug from the existing bundled-name resolver used for `*-boundaries.json` today. Native coords: skip telemetry alignment for SVG source (same rule as AC Evo).
- B4. `getTrackRacelineById`: FM/F1 return SVG `racing-line` when present.
- B5. Delete TUMFTM/calibration code and data listed above; resolve every import via `lsp` references.
- B6. Docs + `UNRELEASED.md` (Fixes: "Forza Motorsport and F1 25 track maps use game-accurate track limits"; Internal: TUMFTM removal). Run `bun run tracks:coverage --write` if counts drift.

## Acceptance

|ID|Criterion|Maps to|
|---|---|---|
|BK1|Route returns contract shape for all 71 FM + 24 F1 slugs; edges equal pre-migration JSON within 0.01 m (parity script run once before JSON deletion, comparing JSON vs SVG loader output).|IC1|
|BK2|FM 37/38 → `null`, no exception logged.|IC2, D3|
|BK3|`rg -i tumftm` clean outside changelog history; `packages/shared/data/tracks/tumftm/` absent.|IC3|
|BK4|`/api/track-calibration/*` return 404; live pipeline no longer calls calibration.|IC5|
|BK5|ACC/AC Evo boundary output byte-identical before/after B2 (existing tests + parity on 3 tracks).|regression|

## Edge cases

|Case|Handling|
|---|---|
|SVG missing for a slug|Loader returns `null`; route returns `null`; logged once at debug.|
|SVG without `racing-line`|Boundary still loads; `raceLine: null`.|
|Malformed SVG path|`null`, cached; no throw to route.|
|Leftover user `extracted/boundaries-<ord>.json` (written only by extraction tools removed in #427)|Ignored; bundled SVG is the only FM/F1 source. Its telemetry-outline refit is removed: both sides were already game coordinates.|
|`getTrackAltitudeByOrdinal`|Reads `center-line` `data-heights` from the FM SVG.|

## Verification (main session, after all writers stop)

1. Parity script (BK1) before deleting JSON; discard script after.
2. `bun test` on: `packages/game-fm-2023/test`, `packages/lap-replay/test/unit/f1-scene-geometry.test.ts`, `spectate-track-geometry.test.ts`, `apps/backend/test/tracks/`, `packages/game-lmu/test/unit/e2e/backend/track-boundaries.test.ts`, `packages/game-ams2/test/unit/ams2-boundaries.test.ts`, `apps/client/test/unit/static-track-drawing.test.ts`, `apps/backend/test/integration/tracks/track-coverage.test.ts`.
3. Shared E2E: `bun run test:e2e:seeded` covering `apps/e2e/tests/seeded/analyse/cross-game.spec.ts` (IC4, IC5) — owned by main session, run after UI plan lands.
4. `bun run typecheck`, `bun run lint`, `fallow audit`.

Note: issues cite `bun run tracks:racing-line-bench`; no such script exists in this checkout. BK1 parity + corridor check in extractions X-plan replace it unless the user restores the bench.
