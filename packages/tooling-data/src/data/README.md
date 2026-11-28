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

`seed-db-options.ts` lists the split sparse captures in `test/artifacts/split/`. Each fixture includes lap and auxiliary chunks, a split manifest and a reconstruction index for the original raw container.
Seed options accept both `--games=<list>` and `--games <list>`; an inline value takes precedence when both are supplied. Unknown game IDs are filtered out, and a list with no supported games is rejected. `--fixtures=<paths>` requires exactly one selected game and a nonempty value. Repeat `--exclude-fixture=<path>` to omit known seed fixtures. `--playwright` selects bounded LMU fixtures for browser seeds while normal seeds retain full multiplayer captures.
`db:seed` streams the fixture frames and publishes the imported laps before it exits. A fresh development database does not need startup split consent. Historical recordings remain subject to the normal migration policy.

Recording tests reconstruct the original raw frame stream and verify its SHA-256 before caching it under `test/artifacts/.raw/`. Bun tests and Playwright prepare the standard session filenames automatically. Run `bun run fixtures:raw` before standalone recording tools. The LMU recording test materializes its larger fixture separately.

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
