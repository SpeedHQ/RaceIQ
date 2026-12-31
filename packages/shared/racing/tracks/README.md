# Tracks

Track contracts and neutral geometry/storage primitives support maps, AI prompts, telemetry transforms, and tooling.
`packages/shared/data/tracks/` remains the bundled geometry root. Metadata owners hold per-game catalogs; `@raceiq/game-catalogs` owns cross-game identity and outline composition.

## Purpose
- Keep track model split between **game-agnostic facts** and **per-game geometry**.
- Provide deterministic segment keying (`tN`, `tN-M`, `sN`) so joins, rendering, and reporting agree.
- Give runtime loaders for guides, outlines, boundaries, and track names used across app surfaces.

## Key modules
- **Core contracts:** `facts.ts`, `geometry.ts`, `keys.ts`, `named-segments.ts`, `segment-label.ts`.
- **Math/data helpers:** `coords.ts`, `projection.ts`, `path.ts`, `sectors.ts`.
- **Track identity/catalog:** metadata-owner `racing/tracks/catalogs/*`; cross-game names under `@raceiq/game-catalogs/racing/tracks/resolve-name`.
- **Persistence and cache:** `storage/files.ts`, `storage/meta.ts`.
- **Geometry sources:** cross-game outlines/extracted geometry under `@raceiq/game-catalogs/racing/tracks/geometry/`; neutral `geometry/shared.ts` remains shared.
- **Runtime capture:** cross-game recording outlines under `@raceiq/game-catalogs/racing/tracks/recording/outlines`. Curb maps are not recorded or used for calibration.
- **Curation pipeline:** `curation/generate.ts`, `curation/join.ts`, `curation/segment-align-detect.ts`, `curation/segment-align-match.ts`, `curation/segment-align-validate.ts`, `curation/verified.ts`, `curation/coverage.ts`.
- **Authored guides:** `guide/data.ts`, `guide/types.ts`.

## Folder layout (nested)
- `storage/`
- `geometry/`
- `recording/`
- `curation/`
- `guide/` — contracts and loaders for static data in `packages/shared/data/tracks/guides/`. Translations are in `guides/<locale>/<slug>.json`; the track Info page shows the whole guide in English when a translation is missing or breaks a rule, and AI prompts always use English.

## Data split and join contract
- `packages/shared/data/tracks/meta/<slug>.json`: physical roster only (turn numbers, names, groups, straights).
- `packages/game-<gameId>-metadata/assets/tracks/<slug>-segments.json`: geometry only (fraction ranges per segment key).
- `joinSegments` builds display-ready labeled segments from one facts file + one geometry file.
- `splitSegments` is inverse for editors/normalization loops.
- Fact keys come from `keys.ts`; straight keys are `s<number>` and corner keys are `t<number>` or `tN-M`.

### Barcelona layouts
- `catalunya` describes the older 16-turn Grand Prix layout with the final chicane.
- LMU Barcelona 2025, F1 25, and Forza's Grand Prix Circuit select `catalunya-no-chicane`: the official 14-turn layout, with its own facts, guide, and per-game geometry.
- Native geometry is measured independently for each game. The continuous left-hand T10/T11 bend is split at its curvature transition; the following right-hand bands are T12, T13, and final T14, not extra turns on the intervening straights.
- ACC retains the 16-turn chicane layout, including shallow T6 and separate T14/T15 chicane sections. Do not reuse its fractions or final-sector numbering for the no-chicane layout.

### Research-backed turn restoration
The repaired track/game lists use native CSV arc length and circuit-map landmarks, not evenly divided gaps or renamed neighboring corners. Curvature sign is calibrated against a known corner in each coordinate frame; reflected game coordinates do not change real-world handedness. Measured geometry carries `override: true` so regeneration preserves the complete roster.

| Circuit | Repaired games | Reference map |
| --- | --- | --- |
| Barcelona-Catalunya | ACC, F1 25, Forza | [Circuit manual](https://premsa.circuitcat.com/2025/Oficials/2025%20Manual%20del%20Oficial%20de%20Carrera%20%28febrero%29.pdf), [LMU no-chicane layout](https://lemansultimate.com/circuit/circuit-de-barcelona-catalunya/), [ACC layout](https://unitedcorsa.com/en-gb/discover/assetto-corsa-competizione/tracks/barcelona) |
| Donington | ACC, AC Evo | [Official circuit map](https://www.donington-park.co.uk/about/circuit-map) |
| Imola | ACC, AC Evo, F1 25 | [FIA 2025 numbered map, page 2](https://www.fia.com/system/files/decision-document/2025_imola_event_-_circuit_map_-_imola_2025.pdf) |
| Red Bull Ring | ACC, AC Evo, F1 25 | [Official numbered corners](https://www.redbullring.com/en/events-tickets/formula-1/formula-1-circuit/) |
| Laguna Seca | AC Evo | [Official track information and racing lines](https://weathertechraceway.com/pages/track-information) |
| Mid-Ohio | Forza | [Official facility map](https://www.midohio.com/plan-your-visit/facilitymap) |
| Montréal | F1 25 | [FIA 2025 circuit map](https://www.fia.com/system/files/decision-document/2025_canadian_grand_prix_-_event_notes_-_circuit_map_pit_lane_emergency_exits_map_ers_battery_containment_area_red_zones.pdf) |
| Road America | Forza | [Official maps](https://www.roadamerica.com/maps) |
| Road Atlanta | AC Evo | [Official track map](https://www.roadatlanta.com/track-info/about-mrra/track-map) |
| Sebring | AC Evo, Forza | [Official track maps](https://www.sebringraceway.com/track-maps/) |
| VIR | Forza | [Official configurations](https://virnow.com/track/configurations/) |
| Baku | F1 25 | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/Baku_Circuit.webp) |
| Jeddah | F1 25 | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/Saudi_Arabia_Circuit.webp) |
| Las Vegas | F1 25 | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/Las_Vegas_Circuit.webp) |
| Lusail | F1 25 | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/Qatar_Circuit.webp) |
| Sakhir | F1 25 | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/Bahrain_Circuit.webp) |
| Shanghai | F1 25 | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/China_Circuit.webp) |
| Hockenheim | Forza | [FIA numbered GP map](https://www.fia.com/sites/default/files/circuit_map_13.pdf) |
| Silverstone | ACC | [Official circuit map](https://www.silverstone.co.uk/sites/default/files/pdf/British%20GT%202025%20Map.pdf) |
| Spa | AC Evo | [Official numbered GP map](https://www.spa-francorchamps.be/assets/1dc2f8bb-48fc-4ab8-b013-404fc31a0ba3/spagp-map-2024.pdf) |
| Zandvoort | ACC, F1 25 | [Official corner map](https://www.circuitzandvoort.nl/en/corners/), [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/Netherlands_Circuit.webp) |
| Interlagos | F1 25 | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/Brazil_Circuit.webp) |
| Monaco | F1 25 | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/Monaco_Circuit.webp) |
| Nürburgring GP | ACC, AC Evo, FM 2023 | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/Germany_Circuit.webp) |
| Paul Ricard | ACC, AC Evo | [Formula 1 map](https://media.formula1.com/image/upload/c_fit,h_704/q_auto/v1740000001/content/dam/fom-website/2018-redesign-assets/Circuit%20maps%2016x9/France_Circuit.webp), numbered without the Mistral chicane |
| Kyalami | ACC, AC Evo, FM 2023 | [Event map, page 24](https://www.intercontinentalgtchallenge.com/documents/notice/3090/2022%2BKyalami%2B9%2Bhr%2BV1.pdf) |
| Mount Panorama | ACC, AC Evo, FM 2023 | [Numbered 23-turn map](https://cardoracing.com/resources/wp-content/uploads/2021/06/CRS-Mount-Panorama.pdf) |
| Fuji | AC Evo | [FIA WEC guide](https://storage.googleapis.com/fiawec-prod/assets/fileuploads/5d/8a/5d8a3c3a63038.pdf) |
| Misano | ACC | [Corner names and directions](https://sport.sky.it/motogp/motogp-misano-curve) |
| Valencia | ACC | [Official circuit guide](https://www.circuitricardotormo.com/circuito/) |
| Brands Hatch | ACC, AC Evo, FM 2023 | [TSL Timing 11-turn map](https://msvstatic.blob.core.windows.net/documents/BSB%2024-11%20TK%20MAP%20071024.pdf) |
| Brands Hatch Indy | AC Evo, FM 2023 | [TSL Timing corner names, page 2](https://msvstatic.blob.core.windows.net/championship-results/Session-2678.pdf); [total of 7](https://www.brandshatch.co.uk/about/circuit-layouts) |
| Daytona | FM 2023 | [Numbered 12-turn map, page 5](https://register.champcar.org/events/files/supplementalrules/571.pdf) |
| Lime Rock | FM 2023 | [IMSA 7-turn map](https://www.imsa.com/wp-content/uploads/sites/32/2023/07/12/Lime-Rock-2023-v2-Track-Map.pdf) |

Map correspondence matters beyond counts: Montréal T10 is the main hairpin and T11 its weak exit bend; Imola T16 is the right-hand kink before the two Rivazza left-handers; Red Bull Ring T7 is left and T8 right. Spa T15 is Paul Frère, while T16/T17 are Blanchimont. Shanghai T15 uses the secondary hairpin-exit curvature peak, not the nearly straight run to T16.

## iRacing replay placement

- Native iRacing `LapDistPct` is authoritative lap progress, not world position. The 3D replay keeps derived `ScenePose` values separate from semantic telemetry.
- IBT-backed replays expose recorded `Lat`, `Lon`, `Alt`, and `YawNorth` as geographic semantic channels. Existing v3 imports retain these raw channels; live-only captures cannot recover disk-only data retroactively. Archiving an IBT alone does not import it or attach it to an existing session.
- To recover recorded geography for a live-only session, import its original `.ibt` separately through the existing IBT preview/commit flow. This creates a separate session and preserves existing session/lap IDs; it does not attach or match archived telemetry to live captures.
- Measured replay poses project latitude/longitude into local east/north metres, using persisted calibration origin when available, otherwise retained track origin or first valid GPS. Heading is compass `YawNorth`, not simulator-local `Yaw`; altitude uses the same fixed reference origin when calibrated. Missing, stale, out-of-range, and startup `(0, 0)` positions remain gaps. Track-origin metadata alone does not imply a measured vehicle position.
- Official reference geometry receives one persisted similarity registration from an eligible complete GPS reference lap, keyed by exact native layout and source geometry hash. The selected lap never deforms or refits it. Single and comparison replay preserve measured lateral differences in the same frame; fixed reference vertex elevations do not follow the selected lap. Source/fit residual is disclosed as approximate, not surveyed. Without registration, measured GPS remains usable without an unregistered SVG overlay.
- The outline API provides a separate `projection` only for the exact native layout with proven start/finish alignment, forward direction, and catalog length. Official SVG coordinates are uniformly scaled to metres and explicitly closed at start/finish; curated outline points remain unchanged.
- Legacy map caches without alignment evidence or ribbon edges reload the official layers. Offline caches still serve existing centerlines; unavailable edge geometry is not replaced with an invented road width.
- `createLapFractionProjector` compiles cumulative distances once. Projection uses the geometry tangent, not vehicle yaw from another coordinate frame. Fractions outside `[0, 1]`, invalid geometry, missing values, and stale continuous evidence remain unavailable.
- Derived centerline placement is labeled and is not a measured racing line. Pedal evidence may be drawn on that placement; measured tire trails and racing-line overlays require native positions.
- The official SVG ribbon's two contours are retained, start-aligned and reversed together with the centerline, and scaled by the same transform. `projection.calibration` records reference identity, fixed origin/alignment, optional vertex elevations and RMS fit residual. `projection.boundaries` uses this registration; scene X/yaw reflection occurs once afterward. These are map graphics, not surveyed track widths; neither edges nor derived poses overwrite native telemetry or curated geometry.
- Compare Spectate uses the same placement resolver for both laps in one geographic frame. Scene poses drive its overview, focus paths, and car animation without populating unsupported native X/Z channels; missing measured samples remain gaps rather than switching to the official centerline.
- Spectate converts iRacing scene X and heading together to match Analyse's `maxX - x` display handedness. Native geographic coordinates and compass heading remain untouched. Overview badges retain official corner names/numbers and label straights separately instead of treating every segment as a numbered turn.
- Wheel cards preserve pit-snapshot temperature/health and cold setup-pressure semantics. Aged snapshot/setup values remain visible only as explicitly labeled historical observations, including a stale/not-live note. Stale continuous channels remain unavailable. Missing or invalid values never imply zero temperature/pressure or full tire health; brake temperatures, wheel slip, and tire forces remain unavailable when the source lacks them.

## Browser vs Node boundary
### Browser-safe imports
- `facts.ts`, `geometry.ts`, `keys.ts`, `named-segments.ts`, `segment-label.ts`, `projection.ts`, `coords.ts`, `sectors.ts`, `path.ts`, `geometry/points.ts`, `geometry/types.ts`, `curation/join.ts`, `curation/segment-align-detect.ts`, and `curation/segment-align-match.ts`.

### Node-only leaves
- Metadata-owner catalog readers and game-catalogs name/outline composition; shared `detect-hints.ts`, `storage/*`, `geometry/shared.ts`, `guide/data.ts`, `curation/generate.ts`, `curation/coverage.ts`, `curation/verified.ts`, and `curation/segment-align-validate.ts`.
- These leaves read or write files directly, depend on runtime path resolution, or import another Node-only leaf.
- Browser code should consume normalized values from its data boundary instead of importing these modules.

## Dependency direction
- **Leaf contracts first:** `keys.ts`, `named-segments.ts`, `facts.ts`, `geometry.ts`, `segment-label.ts`, `projection.ts`.
- **Join/read layer:** `curation/join.ts` + `storage/meta.ts` compose leaf contracts.
- **Identity layer:** metadata-owner catalogs plus game-catalogs name resolution map each game’s identity to shared slugs.
- **Derived layer:** game-catalogs outlines and shared recording, guide, and curation leaves consume identity and storage.

## Add/extend safely
- Add/modify facts for a layout in `packages/shared/data/tracks/meta/<slug>.json` and keep turn numbering complete and ordered.
- Add/refresh one-game geometry in `packages/game-<gameId>-metadata/assets/tracks/<slug>-segments.json` via generation.
- For new game support, add the catalog loader to its metadata owner and map shared names only for verified one-to-one equivalents.
- For generated geometry, use:
  - `bun run tracks:segments --track <slug> [--game <gameId>]` for dry run.
  - `bun run tracks:segments --track <slug> --write [--allow-fuzzy]` for persistence.
  - `bun run tracks:coverage --write` to sync contribution docs.
- Extend guards with `--verify` only after manual check:
  - `bun run tracks:coverage --verify meta:<slug>`
  - `bun run tracks:coverage --verify segments:<gameId>/<slug>`
- Import explicit leaves (for example, `packages/shared/racing/tracks/storage/meta` or `packages/shared/racing/tracks/curation/generate`); this directory has no barrel contract.

## Verification files
- `packages/shared/racing/tracks/curation/verified.ts` records human sign-off hashes in `packages/shared/data/tracks/verified.json`.
- `packages/shared/racing/tracks/curation/coverage.ts` renders curation coverage.
- `bun run tracks:coverage --write` refreshes the generated coverage tables in the track-curation contribution guide.
- `bun test test/tracks/model/track-roster.test.ts` checks every committed game's displayed corner list against its layout facts. Expanded `number` + `covers` must match the complete fact roster exactly, including multiplicity; missing, extra, duplicate, and unnumbered turns fail.
- Facts must account for the contiguous official sequence `1..N`. Detector `optional` hints and historical corner-gap allow-lists do not exempt committed segment lists from coverage.
