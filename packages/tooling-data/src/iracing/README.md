# iRacing scripts

Domain tooling for inspecting IBT recordings, rebuilding synthetic recorder fixtures, and seeding shared iRacing car/track catalogs.

## Commands

| Entrypoint | Purpose | Input/output |
| --- | --- | --- |
| `bun packages/tooling-data/src/iracing/probe-ibt.ts <recording.ibt>` | Summarize IBT metadata and normalized stream health | Reads IBT; writes JSON to stdout |
| `bun packages/tooling-data/src/iracing/seed-cars.ts` | Seed car catalog and bundled car images | Reads JSON source; writes `packages/game-iracing-metadata/assets/catalog/cars.csv` and `packages/game-iracing/assets/public/iracing-car-images/` |
| `bun packages/tooling-data/src/iracing/seed-car-classes.ts --source <file>` | Seed car-class catalog | Reads exported API JSON; writes `packages/game-iracing-metadata/assets/catalog/car-classes.csv` |
| `bun packages/tooling-data/src/iracing/seed-tracks.ts` | Seed track layout catalog | Reads track and asset JSON sources; writes `packages/game-iracing-metadata/assets/catalog/tracks.csv` |
| `bun packages/tooling-data/src/iracing/seed-track-maps.ts` | Seed bundled official track maps | Downloads official SVG layers; writes parsed `<ordinal>.track.svg` maps to `packages/game-iracing/assets/track-maps/` |
| `bun packages/tooling-data/src/iracing/generate-recording-fixture.ts` | Rebuild deterministic recorder fixture | Writes `packages/test-fixtures/artifacts/sessions/iracing-road-america-gt3.bin.gz` |

App seeding imports the original `packages/test-fixtures/artifacts/sessions/iracing-navarra-mx5-2026-10-19.ibt` through the production Import preview/commit workflow. The stored session source remains a byte-identical IBT at its native cadence; no derived BIN is produced. Native raw recordings may also be seeded when available. The synthetic Road America and IBT-derived Daytona recordings remain parser/import regression fixtures, not default app seed data.

IBT files use the application's Import flow, like MoTeC logs. There is no IBT-to-seed conversion command or preconverted Navarra `.bin.gz` fixture.

## Seeder options

`seed-cars.ts` uses default source `get_cars.json`. Options:

- `--source <url-or-file>`: JSON source URL or local path.
- `--output <file>`: CSV destination.
- `--images-output <directory>`: bundled image destination.
- `--include-retired`: retain retired cars.
- `--skip-images`: keep existing bundled images.
- `--reuse-images`: reuse existing nonempty image files instead of downloading them again.

`seed-tracks.ts` uses default `get_tracks.json` and `get_tracks_assets.json`. Options:

- `--tracks-source <url-or-file>`: track JSON source.
- `--assets-source <url-or-file>`: track-assets JSON source.
- `--source <url-or-file>`: compatibility alias for `--tracks-source`.
- `--output <file>`: CSV destination.
- `--include-retired`: retain retired layouts.

`seed-car-classes.ts` requires `--source <url-or-file>` containing an exported `/data/carclass/get` response. `--output <file>` overrides the committed car-class CSV destination.

`seed-track-maps.ts` reads the committed track catalog. Options:

- `--output <directory>`: bundled map destination.
- `--source-cache <directory>`: reuse complete version-matched runtime cache files before downloading.
- `--reuse-maps`: reuse complete version-matched files already in the output directory.

Catalog seeders accept HTTP(S) URLs or local JSON files. URL headers and error messages remain domain-specific. CSV quoting and option lookup come from `packages/tooling-data/src/lib`.

## Boundaries and verification

These scripts own iRacing source parsing, fixture generation, and catalog serialization. Runtime telemetry ingestion, catalog capture, and external command callers remain outside this directory.

Focused checks: run each command with `--help`-equivalent missing/invalid input paths as applicable, seed against a local JSON fixture with `--skip-images`, and inspect generated CSV/fixture paths. Full repository validation belongs to project-level CI.

Car and track data belongs to [raceiq-game-packs](https://github.com/SpeedHQ/raceiq-game-packs). Set `RACEIQ_GAME_PACKS_DIR` to a clone of it before you run a script that writes that data.
