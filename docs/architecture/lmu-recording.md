# ADR 0001: Separate native LMU capture from historical DuckDB import

- **Status:** Accepted
- **Date:** 2026-09-19
- **Decision owners:** RaceIQ maintainers
- **Implementation status:** LMU multiplayer opponent capture, companion recordings, comparison, and removal are implemented; fresh Windows multiplayer source acceptance remains unrun

## Context

Le Mans Ultimate exposes live telemetry through its `LMU_Data` shared-memory interface. It can also produce DuckDB telemetry recordings that users may retain independently of RaceIQ.

These sources serve different user workflows and have different fidelity guarantees:

- Shared memory exposes native simulator state while RaceIQ and LMU run together.
- DuckDB contains exported channels and events from a completed or historical session.
- A channel-oriented DuckDB recording may omit native fields and update channels at different rates.
- Native source frames preserve fields RaceIQ does not decode yet and can be replayed after parser improvements.

The original LMU seed fixture was generated from DuckDB and downsampled to 10 Hz. That fixture did not represent live shared-memory capture and produced visibly coarse replay. It also blurred the boundary between live recording and manual historical import.

## Decision

RaceIQ supports two explicit, independent LMU ingestion paths.

### Native shared-memory capture

Native shared memory is the authoritative path for live LMU telemetry and RaceIQ-owned recordings.

1. `LMUTelemetrySource` polls `LMU_Data` every 10 ms.
2. Unchanged simulator snapshots are discarded using session event and elapsed time.
3. `encodeLMUSourceFrame()` packages each changed player snapshot as a versioned `RQLMUSF` frame.
4. The LMU adapter parses that frame into `TelemetryPacket`.
5. The live pipeline performs lap detection, persistence, WebSocket broadcast, and canonical session recording.

Native captures retain simulator cadence. RaceIQ must not deliberately downsample them for committed fixtures or replay.

LMU's installed SDK exposes per-update `mDeltaTime` and an update event, but
does not contract a numeric telemetry frequency. RaceIQ therefore treats native
cadence as source-defined rather than assuming 50 Hz or 100 Hz.

Native shared-memory captures are the source for:

- live dashboards;
- automatic session and lap recording;
- parser and lap-detector fixtures;
- seeded replay and Analyse validation;
- replay-fidelity and cadence tests.

### Manual DuckDB import

DuckDB remains an optional manual import method for historical sessions recorded without RaceIQ running.

1. User explicitly selects a `.duckdb` file in Sessions.
2. If the database has uncheckpointed data, user also selects its matching `.duckdb.wal` sidecar.
3. Import preview validates LMU metadata, channel indexes, drivable samples, and completed laps.
4. Importer samples available channels onto a conversion timeline at the Recording frequency setting. Channels recorded more slowly hold their last sample.
5. Importer encodes versioned LMU source frames and feeds the normal parser and import pipeline.
6. Imported laps then use the same persistence and replay contracts as other RaceIQ sessions.

Synthetic source frames are an internal compatibility boundary for manual import. They do not make DuckDB equivalent to native shared memory and do not establish live source cadence or fidelity.

Preview and conversion open the database read-only with external file/network access and automatic extension installation/loading disabled. This retains database-contained telemetry channels and the explicitly selected WAL sidecar; embedded views cannot read unrelated host files or external sources.

DuckDB is the source for:

- manual historical-session import;
- import preview and validation tests;
- channel and event alignment tests;
- WAL-sidecar handling tests;
- missing-channel and incomplete-session behavior.

### Fixture provenance

Committed native LMU fixtures must originate from `LMURecorder` output captured from shared memory. Fixture tooling may trim complete laps and anonymize identity, but must preserve every selected source frame.

DuckDB recordings must not be converted into native LMU fixtures, seed replay data, or live-cadence benchmarks. Real or synthetic DuckDB fixtures remain isolated to importer tests.

## Invariants

- Live LMU operation never depends on DuckDB.
- Manual DuckDB import never starts or substitutes for the live shared-memory source.
- Native frames remain source-format bytes until adapter parsing; normalization happens afterward.
- Fixture generation preserves selected native frame cadence and does not interpolate missing samples.
- Imported DuckDB telemetry exposes only channels supported by the recording and importer mapping.
- Both paths converge on the registered LMU adapter and telemetry pipeline after source-specific acquisition.
- Tests identify fixture provenance and do not use an imported fixture to claim native fidelity.

## Full-cadence replay transport

Replay preserves the recorded cadence, including 100 Hz captures. Loading a lap does not downsample or rewrite its source recording, and insight analysis still receives every decoded packet.

The replay UI requests `application/vnd.raceiq.semantic-replay+json` from the existing semantic-telemetry endpoint. This lossless representation stores repeated semantic metadata and complete supplemental observations in dictionaries rather than copying them into every frame. The client validates the dictionaries and frame references, then restores the existing expanded replay model. Explicit JSON API clients retain the expanded representation.

LMU source decoding reuses only byte-identical, fully validated context outside the changing frame key. Cached data is deeply immutable; changed observations take the normal validation path. Frame-local parsing and checkpoint behavior remain unchanged.

## Opponent comparison loading

After a session is saved, one background scan of the recording writes an opponent index: a small manifest, one `.bin` file per opponent lap under `laps/`, and one file with the player's own scoring rows per player lap under `player-laps/`. The files are derived. The recording and its companion stay the only authority, and a missing, damaged or outdated index is rebuilt from them. [ADR 0032](../adr/0032-one-file-per-opponent-lap.md) explains why.

An opponent lap file holds every recorded sample of that lap for that car, plus the session-wide readings and identities that replay needs. It decodes without the manifest, the companion or another lap. Records are compressed in segments of at most 1,024 frames or 64 MiB, and a record never refers outside its segment. The frame that ends one lap is also the first frame of the next, so it is in both files.

- The catalog reads only the manifest.
- Opponent replay reads the manifest and one opponent lap file.
- Comparison also reads the player's scoring file, and matches its rows to player packets by exact acquisition session and capture sequence. A packet without a row has no paired sample; no nearest row is used.
- Ordinary player laps read the player recording alone. They never open the companion, and their context has no other cars.

Every file has its length and SHA-256 in the manifest, and its header must match the manifest entry. A mismatch returns 422 and queues a rebuild. Requests check retention and source revision before they load a file and again before they answer, so data removed or changed during a read returns 410 or 409. The index is published in one directory rename, so a partly written set of laps is never visible.

Export still reads the original source bytes and parser bootstrap from the recording.

Companion integrity checks share a bounded cache keyed by resolved file path, expected SHA-256, device/inode, size, modification time, and change time. A changed file requires a new hash; failed checks are not cached. Missing, corrupt, removed, and stale references retain their existing responses. Building the index still scans and validates the whole session once.

## Consequences

### Benefits

- Live and replay tests represent actual LMU shared-memory behavior.
- Historical DuckDB sessions remain importable when RaceIQ was not running.
- Parser, lap detector, persistence, and semantic replay remain shared after source acquisition.
- Source limitations are explicit instead of hidden behind a common fixture format.

### Costs

- Two acquisition paths require separate tests and documentation.
- DuckDB channel mapping must track changes in LMU-exported schemas.
- Native fixture refreshes require running LMU and recording a representative session.
- Imported telemetry may have lower fidelity than native captures even though both replay through the same adapter.

## Rejected alternatives

### Use DuckDB as the primary LMU source

Rejected because it cannot provide live telemetry and does not preserve complete native shared-memory state.

### Remove DuckDB support

Rejected because users need to import historical LMU sessions recorded before or without RaceIQ.

### Generate native fixtures from DuckDB

Rejected because generated frames validate importer conversion, not native shared-memory acquisition or cadence.

### Upsample downsampled fixtures

Rejected because interpolation improves appearance without restoring source measurements and would misrepresent telemetry fidelity.

## Implementation map

- `packages/game-lmu/src/source.ts` — native shared-memory polling and dispatch
- `packages/game-lmu/src/memory-reader.ts` — `LMU_Data` access
- `packages/capture-formats/src/lmu/source-frame.ts` — versioned native frame encoding
- `packages/game-lmu/src/normalizer.ts` — source-frame normalization
- `packages/game-lmu/src/import-duckdb.ts` — manual DuckDB preview and conversion
- `apps/backend/src/routes/laps/transfer-routes.ts` — manual import detection and execution
- `apps/client/src/components/sessions/SessionImportModal.tsx` — DuckDB and WAL selection
- `packages/game-lmu/test/unit/e2e/backend/lmu-adapter.test.ts` — source and importer contracts
- `packages/game-lmu/test/recording/recordings/lmu-multi-lap-dump.test.ts` — native lap/sector timing and populated Analyse replay contract
- `SpeedHQ/extractions/src/games/lmu/generate-seed-fixture.ts` — native fixture trimming and anonymization
