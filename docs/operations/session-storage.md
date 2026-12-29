# Session storage maintenance

Maintenance internals. The user guide is [Recordings and disk space](../../user-docs/guides/recordings-and-storage.md).

RaceIQ keeps retained raw session recordings under the configured recording
directory, defaulting to `<DATA_DIR>/sessions/<gameId>/`, with `own` and `others`
ownership folders. `sessions.rawFile` continues to identify the retained source.
Published per-lap files have a separate manifest reference; historical session bundles also have an archive reference until migrated.

Maintenance has three responsibilities:

1. delete empty database sessions at startup;
2. compress completed recordings;
3. remove unreferenced recording files.

All destructive background work stops while `isSessionActive()` is true.

## Startup and schedule

`apps/backend/src/index.ts` runs:

```text
deleteEmptySessions()
startSessionCompressor()
  runMaintenance() immediately
  runMaintenance() every 5 minutes
```

`runMaintenance()` runs age-gated compression, then orphan cleanup.

| Operation | Schedule | Source |
| --- | --- | --- |
| Empty-session deletion | Startup | `packages/backend-core/db/session-queries.ts` |
| Background compression | Startup and every 5 minutes | `packages/backend-core/session-capture/compressor.ts` |
| Orphan cleanup | Startup and every 5 minutes | `packages/backend-core/session-capture/cleanup.ts` |
| User compression | Settings **Compress now** | `POST /api/storage/compress` |

## Published per-lap files

New splits publish an immutable session attempt directory containing manifest v3
`manifest.json` and one physical sparse `.bin` file per persisted lap. Auxiliary
`.bin` files preserve source data outside lap ownership windows. Detector lap
numbers, including zero, are preserved.

DB layout version 1 stores `captureManifestFile` as the JSON path and leaves
`captureArchiveFile` null. Replay/export read the selected physical file, not a
virtual member of a session archive. Publication syncs and verifies all files,
renames the complete attempt, then commits fenced session/lap references.
Startup fences interrupted attempts and removes unpublished output only when
no published reference owns it.

Historical layout-2 / manifest-v4 bundles remain readable until startup consent
migrates them from their retained canonical source. The atomic switch preserves
old references on failure. Missing retained sources prevent rebuilding; server
diagnostics report the prerequisite and existing bundles remain intact.

Cleanup enumerates physical paths from the manifest and preserves referenced
files. Relocation moves the complete attempt directory and updates the manifest
DB path; relative lap paths do not need rewriting. Old archive readers and
reference-aware cleanup remain available during migration.


## Compression

Background compression selects database-referenced recordings 30 minutes after
they finish. Live bundles measure age from the manifest's last publication;
single-file recordings use the session creation time. User-triggered compression
removes that age gate and also compresses unreferenced `.bin` files found on disk.

### Live recording bundles

Each `.bin` listed in `capture-manifest.json`, including the LMU opponent
companion, is replaced by its gzip bytes under the same name: write a temporary
file, verify its decoded bytes, fsync, then rename atomically. The manifest and
database rows do not change. Manifest `byteLength`, `sha256`, and offsets
describe decoded bytes, and readers detect gzip from the leading magic bytes.
Plain and compressed files can coexist, so an interrupted pass is harmless and
the next pass continues.

The LMU opponent index records file identities of its sources. Compression
rebinds those dependencies after the swap; a failed rebind only causes a rebuild.
The index folder (`capture-manifest.json.opponent-index`) holds one compressed
file per opponent lap. These files are derived from the recording: compression
and recording moves do not copy them, and deleting the folder only causes a rebuild.

Older app versions cannot read compressed bundle laps.

### Single-file recordings

For a referenced `.bin` recording, compression:

1. writes `<path>.bin.gz`;
2. updates `sessions.rawFile` to the gzip path while preserving
   `lapDetectorVersion`;
3. removes the original `.bin`.

This order prevents a database row from pointing to a file that has not been
written. A crash can leave both files; orphan cleanup removes the unreferenced
one on a later pass.

`compressOrphanFile()` uses the same gzip format but does not update the
database.

Readers detect gzip and decompress the original recorder byte stream before
parsing. Compression does not change frame layout.

Split-published lap files and their retained sources, plus queued/active split work, are
excluded from recompression. Split publication does not retire or reclaim
the monolithic recording.


## Empty sessions

`deleteEmptySessions()` selects session rows with zero laps. It removes each
associated raw file when possible, then deletes the rows. At startup there is no
active session to exclude; callers outside startup can pass `activeSessionId`.

## Orphan cleanup

`cleanupOrphanSessionFiles()` inventories source, manifest, archive, legacy
chunk, and split-job references. It scans ordinary capture files and controlled
`session-<id>/<jobId>-<attemptId>-<revision>/` bundle paths under game/ownership
folders without following symlink directories.

Unreferenced capture files and superseded bundle data/manifests are eligible for
removal. Active staging directories protect all their children; published
archives survive even when their monolith is missing. A broken referenced
manifest protects its directory's unknown members for recovery. Unrelated
filenames inside attempt directories are not removed.

Unreadable or concurrently removed files are skipped.

## Operational boundaries

- Active recordings are not compressed or deleted.
- Background compression leaves recordings untouched until 30 minutes after they finish.
- User-triggered compression can process every uncompressed file immediately.
- `packages/test-fixtures/artifacts/` is outside production session storage and is never scanned.
- Manually placing a file under `<DATA_DIR>/sessions/` without a database row
  makes it eligible for orphan removal. Use `packages/test-fixtures/artifacts/` for fixtures.

Intervals and age thresholds are code constants, not user settings.

Downsampling stores both the reduced recording and its per-lap files. For an already compressed live recording this often saves nothing, so the recording is skipped as `not-smaller` and kept at full detail.
