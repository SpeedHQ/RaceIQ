# Session storage maintenance

Maintenance internals. The user guide is [Recordings and disk space](../../user-docs/guides/recordings-and-storage.md).

RaceIQ keeps retained raw session recordings under the configured recording
directory, defaulting to `<DATA_DIR>/sessions/<gameId>/`, with `own` and `others`
ownership folders. `sessions.rawFile` continues to identify the retained source.
Published per-lap files have a separate manifest reference; historical session bundles also have an archive reference until migrated.

Maintenance has four responsibilities:

1. delete empty database sessions at startup;
2. compress completed recordings;
3. bring F1 recordings to the compact format;
4. remove unreferenced recording files.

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
| Opponent data removal (LMU, off by default) | Startup and every 5 minutes, for sessions past the configured age without a favorite | `packages/backend-core/session-capture/opponent-removal.ts` |
| F1 recording pass | Startup and every 5 minutes | `packages/race-strategy-core/server/f1-recording-pass.ts` |
| User compression | Settings **Compress now** | `POST /api/storage/compress` |

## F1 recording pass

The startup worker reads each stored F1 session once and refreshes everything that depends on it:

- It writes one compact file per lap, plus files for what lies between laps, and switches the session to them.
  The session then has no copy of the whole recording, like a session recorded live: `rawFile` is `capture-manifest.json`.
- It refreshes lap conditions, pit stops, stints and lap insights in the same read. The separate backfills handle only the F1 sessions that are `failed`.

A session takes these steps, one session at a time in ID order:

1. Skip it when `recording_passes` holds the current version for unchanged files. A recording that changed less than 30 minutes ago waits.
2. Get sole use of the recordings from the main thread. A session that starts recording ends the pass at its next step.
3. Read the recording and write the new files to a `.staging` folder. Keep the old files when the new ones are not smaller.
4. Read the new files back, each alone and all through their manifest, and compare every record.
5. Rename the folder and switch all rows in one transaction, after checking that the session did not change.
6. Force the database to disk with `flushDatabaseToDisk()`. A commit alone can be lost in a power cut, and the session would then need its old files.
7. Delete the old files on the main thread, once their readers have closed them. Files outside the recording folders always stay. The rest stays while another session uses it, or while the manifest or a lap file of the new recording is missing or too short. When the flush or a delete is not possible yet, try again later.

| `recording_passes.outcome` | Meaning |
| --- | --- |
| `compact` | The session uses compact files |
| `kept` | The files stay as they are, because new ones would not be smaller or belong to another app |
| `failed` | The recording is damaged; `message` says why |
| `missing` | The recording does not exist |

A `failed` or `missing` session keeps its rows and is read again only after its files or the version change. Lap conditions that were read before the damage stay, and are calculated again once the recording is repaired.
A full disk or a locked file leaves no row, so the next pass tries again.
Unreferenced folders of a stopped app are removed by orphan cleanup, which also flushes the database before it deletes anything.
After the first run, a session whose rows did not change is skipped without looking at its files; `failed` and `missing` sessions are always checked.

A reprocess that moves lap boundaries writes new lap files at once, because no other copy of the recording exists. In the startup worker it also needs sole use of the recordings from the main thread; when that is refused, the next pass writes the files.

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
removes that age gate and also compresses unreferenced `.bin` and `.bin.gz` files found on disk.

### Recording bundles

This covers live recordings and the lap files of a published split.

Each `.bin` listed in `capture-manifest.json`, including the LMU opponent
companion, is replaced by its zstd bytes under the same name: write a temporary
file, fsync, verify its decoded bytes, then rename atomically. Files that older
versions stored as gzip are converted the same way. The manifest and
database rows do not change. Manifest `byteLength`, `sha256`, and offsets
describe decoded bytes, and readers detect the encoding from the leading bytes.
Plain and compressed files can coexist, so an interrupted pass is harmless and
the next pass continues.

The LMU opponent index records file identities of its sources. Compression
rebinds those dependencies after the swap; a failed rebind only causes a rebuild.
The index folder (`capture-manifest.json.opponent-index`) holds one compressed
file per opponent lap. These files are derived from the recording: compression
and recording moves do not copy them, and deleting the folder only causes a rebuild.

### Single-file recordings

A single file, including the retained original of a published split, is replaced
in the same way: verified zstd bytes under the same name. The database does not
change. The path, decoded bytes, and content hash stay valid for provenance and
for later splits.

Older versions wrote `<path>.bin.gz`, or gzip bytes under a `.bin` name. Both
become zstd in place, so a `.bin.gz` file can hold zstd; readers detect the
encoding from the leading bytes, never from the name. Files that are already
compressed share a time budget per pass, and later passes continue with the rest.

A damaged file stays as it is and does not stop the other files. The source and
laps of a queued or running split are skipped until the split is published.
Unreferenced files are compressed only when the user starts the compression.
iRacing `.ibt` files stay byte-identical.

When an active session, a pending recording migration, a queued split, a busy
worker pool, or an LMU opponent index that is still building makes a pass that the user started skip files, `POST /api/storage/compress` answers 409 `MOVE_ACTIVE` with the
reason.

### Downgrades

RaceIQ 0.29 and older cannot read zstd recordings. After a downgrade, compressed
recordings do not open there, and RaceIQ 0.29 stores a zstd `.bin` once more as
`.bin.gz`. The data is not lost: the current version reads the recordings again,
and its next compression pass removes the extra gzip layer.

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

The folders are listed before the references are read, and the references are read again right before anything is deleted.
When a session's manifest or lap files are missing or too short, all unused files of that game are kept and a warning is logged, because they may be all that is left of that session.

## Operational boundaries

- Active recordings are not compressed or deleted.
- Background compression leaves recordings untouched until 30 minutes after they finish.
- User-triggered compression can process every uncompressed file immediately.
- `packages/test-fixtures/artifacts/` is outside production session storage and is never scanned.
- Manually placing a file under `<DATA_DIR>/sessions/` without a database row
  makes it eligible for orphan removal. Use `packages/test-fixtures/artifacts/` for fixtures.

Intervals and age thresholds are code constants, not user settings.

Downsampling keeps compact F1 sessions compact. For other sessions it stores both the reduced recording and its per-lap files. For an already compressed live recording this often saves nothing, so the recording is skipped as `not-smaller` and kept at full detail.
