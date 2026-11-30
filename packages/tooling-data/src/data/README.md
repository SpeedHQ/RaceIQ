# Data scripts

Database and lap-file maintenance commands. Run from repository root; `DATA_DIR` selects database, settings, and captured-session storage. Commands can mutate or delete rows and files.

## Commands

| Command | Inputs / flags | Outputs / side effects |
| --- | --- | --- |
| `bun run apps/backend/scripts/data/seed-db.ts` | Optional `--games=fm-2023,f1-2025,acc,ac-evo,iracing,ams2,lmu` (or `--games <list>`) | Imports checked-in session fixtures, creates demo profile/tunes/experiments/analyses, marks onboarding complete, writes captured sessions under `DATA_DIR` |
| `bun run apps/backend/scripts/data/seed-db.ts --clean` | Optional `--games`; stop the server first | Deletes the database, SQLite sidecars, and dashboard access marker before recreating schema and seed data; resets dashboard passwords, network settings, and login sessions; leaves other files in `DATA_DIR` intact; destructive |
| `bun run apps/backend/scripts/data/seed-db.ts --reset` | Optional `--games`, `--force` | Deletes rows/files marked by seed marker, then recreates seed data; `--reset` is destructive |
| `bun run apps/backend/scripts/data/seed-db.ts --force` | Optional `--games` | Allows seeding database containing non-seed rows; use disposable `DATA_DIR` instead when possible |
| `bun run db:seed --legacy-recordings` | Optional `--games`, `--reset`, `--force` | Places seed-owned recordings in the old `<recording-root>/<game>/` layout and updates session references so the recording-location migration prompt appears; also works with existing seed rows |
| `bun run apps/backend/scripts/data/backfill-unknown-cars.ts` | AC Evo sessions with raw captures in `DATA_DIR` | Re-reads captures and updates unresolved car ordinals; skips unresolved/corrupt captures |
| `bun run apps/backend/scripts/data/export-laps.ts` | Optional `--ids 1,2,3`, `-o <zip>` | Writes lap archive ZIP; default `laps-export.zip` in current directory |
| `bun run apps/backend/scripts/data/import-laps.ts <zip>` | ZIP produced by export command | Replays archive sessions, reports each failed member, returns nonzero if any member is skipped or no laps import |
| `bun run packages/tooling-data/src/data/extract-demo-lap.ts` | Lap `1337` in selected `DATA_DIR` | Writes `client/public/demo-lap.csv` |
| `bun run packages/tooling-data/src/data/reprocess-today-f1.ts` | Optional `SERVER` URL (default `http://localhost:3117`) | POSTs reprocess requests for today's F1 2025 sessions with raw captures |
| `bun run apps/backend/scripts/data/split-seed-recordings.ts` | Disposable upgrade fixture preparation `DATA_DIR`, populated by the release's `db:seed` | Publishes per-lap files and verifies each seeded session and its lap bindings before the prepared data is installed in the base app |
| `bun run fixtures:raw` | Checked-in sparse fixtures listed in `seed-db-options.ts` | Restores raw recordings for replay tests; skips fixtures already stored in raw format |

Seed fixtures are listed explicitly in `seed-db-options.ts`, including LMU split recordings under `test/artifacts/laps/`. Seed initialization order remains explicit: `initDb()`, shared game adapters, server game adapters. Seed cleanup always stops telemetry maintenance and closes database client, including failures.
Seed options accept both `--games=<list>` and `--games <list>`; an inline value takes precedence when both are supplied. Unknown game IDs are filtered out, and a list with no supported games is rejected. `--fixtures=<paths>` requires exactly one selected game and a nonempty value. Repeat `--exclude-fixture=<path>` to omit known seed fixtures. `--playwright` selects bounded LMU fixtures for browser seeds while normal seeds retain full multiplayer captures.
Seed imports source fixtures through `SparseSessionRecorderAdapter`, writing sparse canonical captures instead of preserving the fixture's legacy storage format.
An explicit `--fixtures=<path>/fixture.json` imports a sparse fixture after preparing and verifying its split files. `--legacy-recordings` restores the raw source before import.
AMS2 seeds `test/artifacts/sessions/ams2-race-pit-stop.bin.gz` by default. Its raw dump is streamed through the AMS2 dump reader before sparse conversion. Run `bun run db:seed --games=ams2` against a disposable `DATA_DIR` to import the five-lap race: three valid laps, an excluded inlap/outlap, and an incomplete cooldown lap.
Normal seeds are sparse whole-session recordings, not yet published physical lap files. On the next app startup, eligible unsplit seeds and historical layout-2 bundled seeds appear in the split-recordings confirmation. Consent publishes separate sparse `.bin` files for every persisted lap, plus auxiliary source ranges, under `sessions/<game>/own/session-<id>/<attempt>/`; a manifest indexes the physical files. Already physical layout-1 sessions do not prompt again. Sparse recordings imported while the app is running split automatically without startup-migration consent. Canonical source recordings remain retained under the existing policy.

To exercise the recording-location migration prompt, stop the app, run `bun run db:seed --legacy-recordings`, then start RaceIQ. The flag uses the configured recording root (including a custom folder), preserves capture bytes, and refuses to overwrite existing files. Existing seed rows are reused; no `--reset` is needed. Normal seeding and Playwright setup continue using the organized `<recording-root>/<game>/own/` layout.

Playwright uses the same seven-game seed list for local servers and CI artifact production. `playwright/support/server/prepare-seeded-database.ts` validates replayable captures and saved Analyse/Compare chat histories, then checkpoints both SQLite databases. Seed artifacts contain `app.db`, `chat-memory.db`, and `sessions/`; every seeded shard restores its own copies. Runtime settings and setup-home fixtures remain owned by the server launcher.

## Boundaries

These scripts own database imports, seed/reset behavior, lap archives, demo CSV extraction, and targeted maintenance. They do not own telemetry parser implementations, server API routes, checked-in fixtures, or external command callers.

## Focused verification

Use disposable storage for commands with database side effects:

```sh
DATA_DIR="$PWD/.data-script-check" bun run apps/backend/scripts/data/seed-db.ts --games=acc
DATA_DIR="$PWD/.data-script-check" bun run apps/backend/scripts/data/seed-db.ts --reset --games=acc
```

For archive checks, export known IDs to a temporary ZIP, then import into a different disposable `DATA_DIR` and compare command counts.
