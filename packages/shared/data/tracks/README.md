# Track data

Static track assets used by `packages/shared/racing/tracks` loaders.

## Purpose
- Store canonical facts and per-game geometry snapshots.
- Store centerlines, detector hints, guides, and coverage signatures.

## Top-level map
- `meta/<slug>.json` — game-agnostic facts.
- `detect-hints.json` — optional curve-detection allowances keyed by `<slug>`.
- `verified.json` — manual verification ledger for curation.
- `guides/<slug>.json` — authored guidance and corner callouts.
- Per-game geometry is in `packages/game-<id>-metadata/assets/catalog/tracks/<slug>-segments.json`.

Track-limit geometry for FM 2023, F1 25, ACC, and AC Evo ships as game-native `<slug>.track.svg` files under `packages/game-<id>/assets/tracks/`; no boundary JSON is stored here. ACC source SVGs live at `packages/game-acc/assets/tracks/`; LMU catalog SVGs live at `packages/game-lmu/assets/tracks/`. Their runtime loaders resolve these package-owned assets through `gameAssetsDir`; SVG paths in LMU's catalog remain relative to the game asset root.

## File formats
- **meta** (`slug.json`):
  - `{ slug, track, layout, layoutName, name, source?, skippedTurns?, corners[], straights? }`.
  - `skippedTurns` lists venue turn numbers a shorter layout bypasses when its map keeps the main circuit's numbering.
  - Corner fields include number, optional covers, name, optional direction/group.
- **segments** (`<slug>-segments.json`):
  - `{ sectors?: { s1End, s2End }, segments: [{ key, startFrac, endFrac }] }`.
  - Keys are shared-semantics keys from `packages/shared/racing/tracks/keys.ts` (`t1`, `t10-11`, `s3`).
- **centerline/raceline CSV**:
  - header `x,z`, one point per row.
- **track SVG** (`packages/game-<id>/assets/tracks/<slug>.track.svg`):
  - `track-limit left`/`right`, `center-line`, optional `racing-line`, `pit-lane`, `start-finish` paths; x = canonical X, y = canonical Z, metres (see [Coordinate frame](#coordinate-frame)).
  - `raceiq-racing-line`: minimum-curvature line written by `bun run tracks:racelines` (hidden by default); never edit by hand. AC Evo free-roam `free-roam/<mapKey>.map.svg` holds one per route, tagged `data-route="<routeId>"`.
  - Optional `data-heights` on any path: game Y per `d` vertex, space-separated (same convention as AC Evo track SVGs); `NaN` marks a vertex without a source height.
- **detect hints**:
  - `{ [slug]: { [turnNumber]: { spans?, optional? } } }`.
- **guide JSON**:
  - `{ id, locale, character, sources, corners[], priorityCorners }`.
- **verified ledger**:
  - `{ path: { hash, date, by?, note? } }` keyed by the file's path in raceiq-game-packs.

## Coordinate frame
- All geometry on disk (track SVGs, centerline/raceline CSVs, iRacing track maps, free-roam routes) and all parsed telemetry positions use one canonical frame: plan view with real-world handedness, X right and Z down on screen. Plotting `(x - minX, z - minZ)` with no flip draws the real circuit; right-hand corners curve right.
- Game quirks are fixed where data enters RaceIQ, never in loaders, projections, or renderers:
  - Extractors in `SpeedHQ/extractions` (`src/games/canonical-frame.ts`, `NATIVE_MIRROR_X`) write canonical geometry. FM 2023, F1 25, LMU, and AMS2 sources are mirrored and are negated once there.
  - Parsers negate world X (and world yaw) once for games whose raw world is mirrored: FM 2023, LMU and AMS2. F1 25 and AC EVO (Tourist included) are read raw.
- `apps/backend/test/integration/tracks/geometry-handedness.test.ts` checks recordings against real circuit direction for every game.

## Sources of truth
- `meta/<slug>.json` is authoritative for physical track identity, corner numbering/names, groups, and named straights. Its `source` field must cite the real-world claim.
- Game-specific geometry is committed catalog data.
- `guides/*` and `detect-hints.json` are reviewed, hand-curated inputs. Hints describe detector behavior only and must not carry physical track facts.
- `verified.json` records human review of exact file hashes. Generation must never stamp verification automatically.

## Maintenance

Curate geometry updates manually. Use `bun run tracks:segments` to regenerate segment mappings from bundled geometry, and `bun run tracks:coverage` to inspect coverage.

## Curation expectations
- Preserve the core invariant: facts contain classification and names but no fractions; game geometry contains fractions and keys but no names.
- Keep one canonical slug across `meta/`, per-game assets, guides, detector hints, and verification keys.
- Account for every official turn exactly once and keep turns in racing order. Use `covers` for one physical corner spanning several official numbers.
- Add `optional` or `spans` hints only for demonstrated centerline/detector behavior.
- Do not invent corner names or citations, hand-edit generated fraction ranges, or verify data that was not manually inspected.
