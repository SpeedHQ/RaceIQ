# Driver corner analytics

**Driver > Details > Corner repeatability** shows how much each turn varies between laps over 90 days. Decision: [ADR 0033](../adr/0033-rebuildable-corner-parquet-store.md). Code: `apps/backend/src/driver-profile/corners/`.

## Store

SQLite and the recordings are the only sources of truth. The store under `<data dir>/analytics/corners-v<version>/` is a copy that can be deleted at any time; the next build writes it again.

```
corners-v1/game=<id>/track=<encoded id>/session=<id>/<fingerprint>.parquet
```

- One zstd Parquet file per session, one row per telemetry frame, with every value stored one-to-one.
- `<fingerprint>` is a hash of the schema version, game, track, recording file and lap offsets, set of laps, and corners. A session is waiting when no file carries its current fingerprint.
- `<fingerprint>.empty` marks a session without usable telemetry, so it is not decoded again.
- A build writes a `.tmp` file and renames it. Readers ask for exact names, so they never see a partial file.
- Raise `CORNER_SCHEMA_VERSION` when columns or their meaning change. The next build deletes older folders.

Lap validity, ownership, car and time are not in the fingerprint. Every query joins the current eligible laps from SQLite, so a changed or deleted lap leaves the results at once. Deleting a lap also makes its session wait for a new export.

## Build

A build starts only when the driver asks for it. Each session is decoded in the shared worker pool in batches of 10 laps, moved to the DuckDB worker and written. One export runs at a time in the process. A session that changed during its export is discarded. Starting to record pauses the build; one failed session does not stop the others.

## Queries

DuckDB runs only in `duckdb-worker.ts`, in memory, as a Parquet writer and query engine. Never import it in another module: a missing native library then makes corner analysis unavailable (503) and nothing else. The worker stops after a while without work. A query deletes a file it cannot read and answers from the rest.

Rules, all in `query-sql.ts`:

- Corners are saved or curated ones. Detected corners differ between laps and are never used.
- A pass has at least 5 frames and covers 80% of the turn's usual length.
- A spread is the interquartile range. It needs 5 passes from 2 sessions in its window; otherwise it is `null`, never 0.
- Cars, tracks and turns are never mixed. A summary compares windows only over turns measured in both.
- Steering movement is averaged over 0.1 s steps so that sample rates compare.
- The lowest-speed trend needs 10 passes from 3 sessions across 14 days.

## Tests

`corner-analytics.test.ts` and `corner-analytics-build.test.ts` in `apps/backend/test/integration/driver-profile/` run real recordings through the pool, the DuckDB worker and the routes.
