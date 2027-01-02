# Telemetry Recording Architecture

See [Session Engineer Replay and Semantic Availability](decisions/session-engineer-replay-and-semantic-availability.md) for replay clock quality and source-fidelity limits.
RaceIQ retains canonical raw source frames beside normalized lap metadata. Raw retention allows future parser, lap-detector, and derived-channel changes to reprocess existing sessions without another drive.

## Data flow

```mermaid
graph LR
  Source[Game source] --> Adapter[Game parser or accumulator]
  Adapter --> Packet[TelemetryPacket]
  Source --> Raw[Canonical raw frame]
  Packet --> Pipeline[Pipeline.processPacket]
  Raw --> Pipeline
  Pipeline --> Recorder[SessionRecorder]
  Pipeline --> Detector[Lap detector]
  Recorder --> Bin[Session .bin or .bin.gz]
  Detector --> DB[(sessions and laps)]
  Bin --> Replay[Import or reprocess]
  Bin --> Split[Package-owned split and verification]
  Split --> Archive[Physical per-lap BIN files and JSON manifest]
  Archive --> LapReplay[Selected-lap replay and export]
  Replay --> Adapter
```

UDP adapters preserve original source datagrams. ACC and AC Evo pack three shared-memory pages with adapter magic and resolved ordinals. iRacing preserves versioned session/value-delta source frames. Production uses `SparseSessionRecorderAdapter` for all six games.

## Incremental live lap capture (release-gated)

The bounded live source recorder owns file creation, writes, header patching, flush, and sync in a worker. Enabling `configureLiveCaptureRuntime()` additionally binds the production per-lap derivation worker and restart replay. That binding is deliberately absent from production boot; the live recorder remains release-gated under [ADR 0013](../adr/0013-live-lossless-lap-splitting.md). Existing imports and reprocessing keep the explicit offline recorder; they do not use live admission limits as an unlimited-speed import transport.

Detector ownership transitions, not parser checkpoint predictions, define lap windows. Each candidate retains exact pre-frame initialization; a canonical epoch starts with its parser anchor and preceding context, excluding the current gameplay frame. An unpersisted window is explicitly abandoned and conserved as auxiliary data. Reaching another candidate does not authorize discarding an unresolved lap: derivation waits for journaled finalization or abandonment, independently of delayed database identity binding.

Ingress reserves bounded transport/control capacity without awaiting source filesystem operations, worker completion, durability, verification, or publication. The live adapter allows 16 MiB in flight and batches at most 4 MiB. Derivation caches at most 8 MiB or 1,024 source records and journals ordered work on disk; a cache miss catches up from the pinned canonical source during recording. Control admission is distinct from control execution. Exhaustion and worker/I/O failures are explicit recording failures, never permission to silently drop accepted records.

Standalone source recorders transfer only persisted bytes. A supplied worker also receives native source events for live derivation; observer callbacks receive owned bytes that remain valid after worker transfers. Admission charges include only the payloads used by that path and any observer copy. An accepted sync fence can still drain after admission overload, but terminal writer failure rejects it with the original recording error.

The derivation worker may combine up to 64 additional adjacent, monotonic watermark controls already written to the work journal. It never crosses candidate, ownership, binding, or close controls. Every combined sequence is acknowledged only after the latest watermark executes; the first nonmatching control remains available to ordered replay and late-ownership lookahead. This amortizes canonical seek/read work without changing authoritative windows or retaining a growing control history.

The source worker uses bounded vectored writes without copying native payloads. Each durability fence syncs source data; the parent directory tree is synced once after source creation, because later appends and the final header patch do not create directory entries.

Capture, restart recovery, and release benchmarks share the same Bun worker constructor and small-heap GC policy. This changes heap-growth behavior, not the explicit transport, control, source-cache, or checkpoint ceilings. Release measurements still enforce CPU, readiness, and additional RSS budgets.

LMU opponent-index instrumentation counts lap files written and read (`artifactsWritten`, `artifactsRead`, `playerArtifactsRead`) and companion reads (`companionOpens`). It also reports `processCpuUserMicros`, `processCpuSystemMicros`, and `peakProcessRssBytes`. CPU deltas cover the entire process during each build, including concurrent work; RSS is the sampled process-wide peak, not worker-thread memory. The CPU and memory fields do not measure isolated index-worker resource consumption.

Publication order is canonical durability, authoritative journal/binding durability, native conservation and independent semantic replay verification, archive durability, then an atomic fenced database member commit. Only that commit authorizes `lap-capture-ready`. Source native/header counts, all logical source records, and transport sequences are separate counters.

Unpublished gzip stages and position spools are regenerable scratch, not recovery authority. Closing a stage finishes its bytes for native and parser verification without a separate scratch-file durability fence. Every committed archive append is still synced before the database publication fence; restart derives any unfinished work from the retained durable source and journal.

The live worker pre-opens one spare gzip staging file and one source-position journal while the current member is recording. A confirmed boundary consumes those prepared resources and replenishes the spare asynchronously. The next member can accept records while the previous member closes, verifies, replays, and publishes; archive commits remain ordered. At most one finalization is outstanding alongside the active member. If another boundary arrives before that finalization completes, derived processing waits at the bounded capacity fence rather than growing an unlimited finalization queue. This does not promise zero handover latency when preparation or finalization falls behind.

Graceful close waits for active and outstanding finalization work before reporting a sealed capture. Failure stops further publication, reports the error without requiring another source frame, and discards unpublished stages, position journals, and unused prepared files. Prepared files are scratch only: they do not change detector ownership, readiness, canonical recording, or the indexed archive format.

Live capture layout 3 uses archive schema v5 and immutable committed snapshots. A reader validates member ranges, integrity, generation, and the committed archive length, then reads only the selected prefix/member. Later appends do not invalidate an older snapshot. This is not an exception to manifest v4's strict physical EOF check; legacy directory bundles and v4 archives retain their existing contracts.

Normal live close drains outstanding tail work and seals metadata; it does not schedule a second whole-session split or revisit completed members. Canonical source remains retained. Retaining both source and archive is not a storage-saving claim.

Restart recovery checks source device/inode and durable length, rotates the attempt fence, and streams journal controls by effective owned start with sequence ties. Its indexed keyset cursor retains bounded active candidate/window state, not full-history arrays. Delayed observations can reference any already committed lap, not just the last member. A persisted unpublished lap without durable authoritative ownership fails visibly rather than being absorbed into auxiliary data. Recovery preserves canonical suffix bytes and truncates only an uncommitted archive suffix.

An authoritative window may select a prepared running-start trim without a separate promotion event. Recovery restores that selection, conserves its tentative prefix as auxiliary data, releases discarded candidate reservations, and can resume when the prefix was committed before the crash.

Recording lifecycle notifications use opaque string capture epochs. Reconnect restores current recording, finalizing, sealed, or failed state; stale epoch events and terminal rollback cannot manufacture readiness. Previously committed laps remain usable after a later recording failure.

Behavioral fixture proof and numeric release approval are separate. The matched runner measures the legacy live recorder plus production post-session splitting against live derivation; subset or accelerated samples cannot authorize activation. Current commands and measurement limitations are documented in the [contributor guide](../contributing/telemetry-recordings.md#verify-incremental-live-capture). ADRs [0011](../adr/0011-package-owned-indexed-capture-splitting.md) and [0012](../adr/0012-indexed-session-lap-archive.md) describe the historical offline decisions; live layout 3 extends rather than rewrites them.

## Canonical session file

`packages/capture-formats/src/session/recorder.ts` writes one append-only file per session:

```text
[optional 0xFFFFFFFF u32][payload length = 4 u32][total frames u32]
[stored length u32, bit 31 set][captured UTC epoch milliseconds u64 LE][stored payload]
[stored length u32, bit 31 set][captured UTC epoch milliseconds u64 LE][stored payload]
...
```

The 12-byte capture meta header holds a frame count, **not** a format or source-contract version; historical files can omit it. New live captures timestamp each accepted source frame at UDP receipt, shared-memory triplet assembly, or native-frame poll, **before** parsing, queuing, or writing. The writer only persists the supplied time. Bit 31 in the four-byte stored-length prefix indicates an additional eight-byte unsigned little-endian UTC epoch-millisecond value before the payload; remaining bits contain the stored payload length (maximum 16 MiB). Older records retain `[u32 length][payload]` without a fabricated timestamp. Record offsets and sparse checkpoint distances include all prefix bytes. The first telemetry record creates the file; sessions with no records leave no file. `total frames`, when present, is patched when the recorder stops. A truncated final record does not invalidate earlier records for ordinary replay because each payload is length-prefixed; migration rejects truncated input. `.bin.gz` wraps the same bytes in gzip; record lengths and lap byte offsets refer to the **decompressed** stream.

Readers expose the optional acquisition timestamp as `frameTimeMs` (UTC epoch milliseconds), distinct from the simulator's `TimestampMS`.

The sparse adapter writes full source frames at session start, after context boundaries, and at most every 128 frames. LMU v2 (`LMSD`) and ACC/AC Evo (`KNSD`) retain their existing 64-byte-block layouts. Forza, F1, and iRacing use `RQSD` v1: bitmap over changed 32-byte blocks, exact source length, and checkpoint back-distance; a delta is stored only when smaller than raw. Packet identity and size must match the adjacent source frame. iRacing's existing SDK delta records often remain raw. Readers validate references and reconstruct exact source bytes before parser dispatch, including streaming Analyse replay and arbitrary lap-offset seeks. Exported lap windows rebase checkpoints for independent playback. Older builds cannot read newly sparse captures.

### Forza values read from the screen

Forza Motorsport sends no race length, tire compound or penalty. When RaceIQ reads them from the game screen ([ADR 0038](../adr/0038-read-standings-from-the-screen.md)), the UDP receiver appends the latest accepted values to the game's 331 bytes before the frame is parsed and recorded. `packages/game-fm-2023/src/screen-reading.ts` owns the 17-byte layout: magic `RQSR`, version, total laps, compound, penalty kind and penalty value, each with its own "not known" value.

- The game's bytes do not change, and a frame without any accepted value stays 331 bytes.
- Every frame carries the values, so a lap that is exported or split alone keeps them.
- Only the driver's own penalty is stored; nothing about other players is.
- A frame that may start another race gets no values from the race before it.
- The Forza parser accepts up to 400 bytes, so older RaceIQ versions read these recordings and ignore the values.

### F1 channels left out of recordings

New live F1 recordings leave out the MotionEx channels that no RaceIQ code reads. The EA specification says the MotionEx packet exists "with the goal of being able to drive a motion platform setup". `omitF1MotionPlatformChannels()` in `packages/capture-formats/src/f1-2025/stored-frame.ts` changes only the saved copy; live parsing keeps the original packet. Imports, seed conversion and raw UDP dumps save packets as they are.

| Left out of MotionEx | Bytes after the header | UDP 2025 | UDP 2026 |
| --- | --- | --- | --- |
| `m_suspensionAcceleration[4]` | 32–47 | NaN | NaN |
| `m_wheelCamber[4]` | 212–227 | Not stored | NaN |
| `m_wheelCamberGain[4]` | 228–243 | Not stored | NaN |

NaN means unavailable; it is never a measured zero. UDP 2026 packets keep their length because the parser rejects any other size.

| Kept | Why |
| --- | --- |
| Motion world position | Replay position and track map, for every car |
| Motion world velocity and yaw | Player velocity and heading; speed and heading of other cars |
| Motion g-forces, pitch and roll | Player acceleration and attitude |
| Motion forward and right direction vectors; g-forces, pitch and roll of other cars | No consumer, but EA describes this packet as physics data for all cars, so nothing shows they are only for motion platforms |
| MotionEx slip angle and slip ratio | Tire slip and combined slip |
| MotionEx lateral, longitudinal and vertical wheel force | `f1.motionEx`; vertical force also detects unloaded wheels in lap insights |
| MotionEx front wheel angle | `f1.motionEx.frontWheelsAngle` |
| MotionEx suspension position, wheel speed and angular velocity | Suspension travel, wheel rotation speed and yaw rate |
| MotionEx centre-of-gravity height, aero heights, axle roll angles, chassis yaw and pitch | `f1.motionEx` and the telemetry catalog |
| MotionEx suspension velocity, local velocity and angular acceleration | Saved parser checkpoints are rejected unless these are finite numbers |

**Migration:** none, and the capture format version is unchanged. The F1 parser has always read only the first 212 bytes after the MotionEx header, so older builds with sparse-capture support read the new packets, and older recordings replay as before. A new consumer of a left-out channel must stop omitting it and treat it as unavailable in recordings made until then.

### Full records, sparse deltas, and versions

Every telemetry record begins with a four-byte little-endian **stored payload length**; bit 31 flags an eight-byte UTC capture timestamp before the payload in new live recordings. The game source-frame bytes are unchanged, except for the [F1 motion-platform channels](#f1-channels-left-out-of-recordings). A full record's payload is that source frame, including any game-specific header or source-frame schema version. A sparse record's payload starts with a storage-codec magic:

Capture times preserve pauses and acquisition gaps through gzip, export, import, and replay across all six games. Replay uses recorded UTC when available; simulator `TimestampMS` remains independent for games with native session clocks. ACC/AC Evo replay derives packet wall-clock time from recorded UTC; sparse captures without it cannot recover original capture times. Readers preserve missing timestamps on sparse and imported records and never invent them. Existing UTC timestamps survive import unchanged. Inter-frame gaps indicate missing or delayed acquisition, not proof of slow disk writes; identifying recorder latency requires measuring capture-to-write or flush timing separately. Timestamped records add eight bytes per stored frame and are incompatible with older readers.

`SparseSessionRecorder` and `buildLapsZip` write a separate `RSP1` version-1 meta record after the first telemetry frame. This distinguishes captures produced in sparse format even when no delta is smaller than the source frame; readers skip the marker. Playback, reprocessing, and imports accept captures identified by `RSP1` or a known sparse codec record; unmarked full-frame legacy captures are unsupported. Seed migration converts checked-in legacy fixtures to sparse captures before shared import.

| Payload starts with | Meaning |
|---|---|
| `RQSD` (`52 51 53 44` hex) | Forza/F1/iRacing generic sparse delta; next byte is codec version `01` |
| `LMSD` | LMU sparse delta; existing layout, no RQSD version byte |
| `KNSD` | ACC/AC Evo sparse delta; existing layout, no RQSD version byte |
| No sparse magic | Full source frame |

`RQSD` v1 layout, **inside** the length-prefixed payload:

```text
["RQSD" 4 bytes][codec version u8 = 1][checkpoint back-distance u32 LE]
[original source-frame length u32 LE][changed 32-byte-block bitmap][changed blocks]
```

The checkpoint is the latest stored **full** frame. Back-distance counts bytes from the current record's length prefix to that checkpoint's length prefix; it validates the seek/reference. Changed blocks apply to the **immediately preceding reconstructed frame**, not directly to the checkpoint. Original length is the reconstructed full source-frame size, not the sparse payload size. A raw checkpoint is written at session start, after boundaries, and at least once every 128 frames, so seeking to a lap starts by finding a nearby full frame. A file may interleave full records and deltas.

Example using an observed 331-byte headerless Forza full record followed by an **illustrative identical** frame encoded as a sparse delta:

```text
full:   4b 01 00 00 | 00 00 00 00 40 50 3d 08 ...
        length 331   | original source-frame bytes (331 total)

sparse: 0f 00 00 00 | 52 51 53 44 | 01 | 4f 01 00 00 | 4b 01 00 00 | 00 00
        length 15    | "RQSD"      | v1 | back 335     | original 331 | bitmap
```

Here `335 = 4 + 331` bytes from sparse record prefix back to full record prefix. Eleven 32-byte blocks cover 331 bytes; their two-byte zero bitmap means no blocks changed. Decoder reproduces the complete 331-byte source frame. With optional meta header, the same two records start 12 bytes later; their relative back-distance remains 335.

Codec magic/version select **stored-payload decoding**. They are separate from game source-frame schema versions (for example, LMU/iRacing) and from `sessions.capture_format_version = 1`, a DB storage-format marker. The DB marker does not select decoder; readers inspect each payload's magic and validate supported codec layout/checkpoint before forwarding reconstructed frames to game parser.

Before each write, `Pipeline.processPacket()` snapshots the recorder byte offset and passes it to the active lap detector. Completed lap rows identify the first record and frame count; sparse lap seeks restore from its nearest checkpoint (at most 128 prior records).

Session rotation can occur while a detector handles a packet. `Pipeline` compares recorder epochs, writes the triggering frame to the new file when necessary, and patches the detector's current-lap offset. This keeps lap-one offsets in the correct recording.

### Replay time and Analyse behavior

All **new live recordings in all six supported games** carry `frameTimeMs` on each accepted source frame. Optionality exists for backward compatibility: older canonical recordings and imported records may lack acquisition time. `frameTimeMs` is acquisition UTC on the capture record, not a value encoded by the sparse codec or a simulator lap timer. `parseRawLapFramesFromSource()` restores the full source frame, parses it, and attaches the stored time to the packet. Sparse and full records use the same path. Imports, exports, and gzip retain timestamps when present; they cannot invent one for older records.

`resolveTelemetryReplay()` sets each semantic envelope's `observedAt` from that packet:

| Capture record | `observedAt` | Parsed packet time |
|---|---|---|
| New live frame (all six games), or any record with `frameTimeMs` | Actual acquisition UTC; `wall-clock` domain | `frameTimeMs` attached; ACC/AC Evo also set `TimestampMS` to this UTC value |
| Sparse/imported frame without `frameTimeMs`: FM/F1/iRacing/LMU | Simulator `TimestampMS`; `session` domain, if finite | Native simulator time remains unchanged |
| Sparse/imported frame without `frameTimeMs`: ACC/AC Evo | Lap persistence time; `wall-clock` domain, same fallback for each frame | Parser generates `TimestampMS` at replay time; original acquisition time is unrecoverable |
| Sparse/imported frame without `frameTimeMs`: other game with non-finite `TimestampMS` | Lap persistence time; `wall-clock` domain | Native packet time remains unchanged |

`receivedAt` is **lap-row persistence time**, not per-frame receipt time; adding `frameTimeMs` does not change it. The semantic resolver also uses `observedAt` for observation provenance and time-based freshness calculations. Do not subtract times from different domains or interpret a legacy lap's constant fallback as recorded sample cadence.

Current Analyse client copies `observedAt.milliseconds` into its frame model but does not display acquisition UTC or use it as a chart axis. Users should not expect a new time graph or changed lap boundaries/metrics. Recorded UTC makes replay timing metadata accurate; ACC/AC Evo `TimestampMS` and time-sensitive semantic values/freshness can differ for sparse captures without recorded UTC, whose parser uses replay time.

## Source records by game

| Game | Canonical raw record |
|---|---|
| Forza Motorsport 2023 | UDP datagram accepted by `parseForzaPacket()` |
| F1 25 | UDP datagram accepted by `F1StateAccumulator`; five or more make one game frame |
| ACC | `ACCP` packed physics, graphics, and static pages |
| AC Evo | `ACEP` packed physics, graphics, and static pages |
| iRacing | `IRIQ` versioned session or value-delta source frame |
| Le Mans Ultimate | `RQLMUSF` versioned player telemetry and scoring source frame |

Shared-memory packed triplets use:

```text
[magic u32][car ordinal i32][track ordinal i32]
[physics length u32][physics]
[graphics length u32][graphics]
[static length u32][static]
```

F1 sends each game frame as separate datagrams for motion, lap data, extended motion, car telemetry and car status. Every datagram is recorded, but the parser gives one snapshot per frame: on the last of the five, or, when one got lost, on the first datagram of another frame. That part then keeps its older value. Slower datagrams only update parser state, a late datagram of a finished frame is ignored, and a final classification gives its snapshot at once, together with the open frame when there is one. `rawFrameCount` counts datagrams, so an F1 lap has about 5.6 times as many records as snapshots. A lap window can start or end inside a frame: parser checkpoints carry the open frame since version 2, version 1 checkpoints load without one, and the trailing record of a lap is read twice: `openFrameSnapshot()` gives the frame it opened, which tells the lap time, and the frame it closed, when that one missed a datagram, stays the lap's last snapshot. The next lap does not start with that closed frame.

The framing keeps `SessionRecorder` game-agnostic. Each server adapter's `tryParse()` recognizes and decodes its own raw records.

LMU live capture and committed replay fixtures use native shared-memory source frames. DuckDB remains a separate manual historical-import path. See [LMU recording decision](lmu-recording.md).

## Replay, import, and reprocessing

`packages/backend-core/session-capture/reprocess.ts` opens a supported sparse capture, gunzips it when needed, walks length-prefixed records, calls the registered game parser, and feeds a fresh lap detector backed by a capturing database adapter. Matching lap windows update raw indexes and metadata in place; changed windows rebuild detected lap rows. Replacement matching uses source-window overlap rather than lap numbers, which can repeat for open-route attempts. Matched replacements preserve notes, favorites, and tune links; session identity and user metadata remain intact.

`packages/backend-core/session-capture/import-capture.ts` accepts sparse RaceIQ `.bin` / `.bin.gz` uploads, identified by the `RSP1` marker or a known sparse codec record. It gunzips input, reconstructs checkpointed payloads before parsing, and preserves segment markers and recorded UTC times. Full-frame legacy uploads and simulator dump containers are rejected. `buildLapsZip` re-encodes selected session windows as sparse captures so exported `.bin.gz` members remain importable even when no codec delta is smaller. Default seeds detect laps and verify split bundles in an isolated workspace, then import the completed split files and their lap bindings into the app database without queuing a split.

Development dump files are different, adapter-specific capture formats. Use [Telemetry recordings](../contributing/telemetry-recordings.md) for fixture capture and import commands; do not treat those dump containers as production session framing.

Recording tests and live UDP benchmarks use the original raw containers. `bun run fixtures:raw` reconstructs those containers from sparse fixtures and verifies the uncompressed digest. Seed import does not depend on this cache.

### Physical completed-session lap files

New split publications contain `manifest.json` and one physical sparse `.bin` file per persisted lap in an immutable attempt directory under `session-<sessionId>/`. Filenames identify the detector lap number, including lap 0; invalid and incomplete persisted laps are not dropped. Separate auxiliary `.bin` files conserve source records outside detected laps and rotate at 64 MiB, with at most one capture-record overshoot. Every lap file retains independent sparse checkpoints, parser bootstrap state, and explicitly non-owned completion context.

Directory manifest v3 records each relative `path`, encoded `byteLength`, source ownership ranges, and artifact-local `ownedFrameByteOffset`. Database layout version 1 stores the JSON path in `sessions.captureManifestFile`; `sessions.captureArchiveFile` is null. These layout versions are independent of sparse codec and source-frame versions. The writer buffers at most 128 writes or approximately 1 MiB before a vectored flush, with one-record overshoot, and syncs/closes each file before manifest publication.

Replay and export resolve the selected physical file, enforce contained relative paths and byte lengths, and include publication/file identity in caches. A missing or corrupt published file fails visibly; readers never silently fall back to the monolith.

Historical database layout 2 / manifest v4 bundles remain readable while awaiting startup consent. Migration rebuilds physical files from the retained canonical source, verifies them, and atomically replaces session/lap references. The old publication stays readable until the commit succeeds. A missing retained source leaves the bundle intact and reports the unavailable migration prerequisite in server diagnostics. Current-run sparse imports automatically publish physical files without joining startup consent.

The historical v4 `capture.bin.gz` reader still validates selected gzip-member framing, CRC, size, and exact compressed-byte consumption. It is not the new completed-session output format. The release-gated incremental live layout 3 described above remains separate.

The package verifies native bytes, order, timestamp presence/absence, source conservation, parser bootstrap, and owned/context windows through the production reader before publication. Closed and synced data and manifest files move together through the existing atomic directory rename and fenced DB transaction. Cancellation, stale attempts, failed writes, and failed transactions do not publish references. Recovery removes only unreferenced attempts.

Semantic artifact hashes cover selected capture bytes; new physical lap files use `storageEncoding: "identity"`. Retained session-source hashing remains separate. Sources are not retired by split publication. See the [package-owned splitting decision](../adr/0011-package-owned-indexed-capture-splitting.md).


## Compression and cleanup

`packages/backend-core/session-capture/compressor.ts` compresses inactive recordings 30 minutes after they finish. A single-file recording becomes `.bin.gz` and `sessions.rawFile` moves to that path. User-triggered compression has no age gate and may also sweep unreferenced `.bin` files. Reprocess and import readers restore the same sparse capture byte stream transparently.

Live recording bundles are compressed file by file with zstd under the same `.bin` name: temporary file, fsync, decode verification, then atomic rename. Files that older versions stored as gzip are converted the same way, and a file that zstd does not shrink stays as it is. The manifest and database rows do not change. Manifest `byteLength`, `sha256`, and offsets always describe decoded bytes. Readers detect the encoding from the leading bytes, never from the name, so a bundle with mixed encodings is valid at any moment. For LMU, the opponent index's recorded file dependencies are rebound to the swapped files, which avoids a rebuild; its lap files are already compressed and stay as they are. Older app versions cannot read compressed bundle laps.

Each lap file of a live recording is compressed in slices of about 250 metres, at least 20 and at most 120 per lap. Each slice is one zstd frame, and a piece table at the end of the file shows whether any is missing. Slice cuts fall only on frames stored whole. Other files, and laps that cannot be sliced, are cut every 4 MiB regardless of frames. The slice index in `lap_slice_indexes` keeps each slice's byte range, the time and distance it covers, and the parser state needed to start there. A lap gets an index only when every slice decodes to the same packets as the whole lap; any other lap, including every Gran Turismo 7 lap, keeps loading whole. The index is a rebuildable cache, tied to the file's identity. See [track-sliced recordings](../adr/0028-track-sliced-recordings.md) and [zstd recordings](../adr/0036-zstd-recordings-in-pieces.md).

`readLapRange()` in `packages/backend-core/db/lap-range-queries.ts` reads part of a lap by lap fraction, distance or time, and loads the whole lap when it has no usable index. `runLapRangeJob()` in `lap-range-fan-out.ts` runs one such read over many laps on the worker pool and returns only the computed values.

Unmarked legacy canonical `.bin` and `.bin.gz` uploads are unsupported. Seed scripts convert checked-in source fixtures into new sparse captures. `sessions.capture_format_version = 1` marks converted sparse recordings; persisted checkpoint-only converted captures use that provenance consistently in streaming and buffered replay, while untrusted uploads still require sparse markers/codecs. Source-frame schema versions remain unchanged.

### Compact captures

A compact capture stores the same records as a `.bin` capture in much less space. It was made for F1, where the packet types of one frame alternate: the sparse recorder compares a packet with the one before it, so it seldom finds a match. The [F1 recording pass](../operations/session-storage.md#f1-recording-pass) stores F1 sessions this way, one compact file per lap, about 30 minutes after they were recorded. Older app versions cannot read them.

A compact file replaces a `.bin` file under the same name; readers detect it from its first four bytes. All numbers are little-endian:

| Part | Contents |
|---|---|
| File header, 8 bytes | `RQCF`, version 1 |
| Chunks | Up to 4,000 records or about 8 MiB of packets each, about 11 seconds of F1 |
| Index, 28 bytes per chunk | Source start and end offset, stored length, record count, frame count |
| Trailer, 24 bytes | Chunk count, frame total of the source's META header, decoded source length, CRC-32 of index and trailer, `RQCE` |

A chunk is a 68-byte header (`RQCK`, version 1, counts, source range, section lengths, CRC-32 over header and stored sections) and three zstd sections:

1. **Side data:** the packet groups (length, packet count and value count of each), one order byte per record, capture times, positions that do not follow from the record before, and the stored bytes of every record that is not a frame.
2. **Bitmaps:** one bit per 8-byte word of each packet, set when the word changed.
3. **Values:** the changed words, XORed with the word before.

Packets with the same packet id and length form a group, and each packet is compared with the one before it in its group. Groups start again in every chunk, so a chunk can be read alone. Packet ids are not checked against a list, so unknown packets are kept.

Record offsets are those of the source file, so lap offsets, manifests and checkpoints stay valid. A read from an offset uses the index to skip the chunks before it without opening them. `readStoredFile()` and `loadSessionSource()` restore the exact source bytes: the stored offsets show which packets were sparse deltas, and those are encoded again. This works for the generic delta format that F1 uses, not for the Kunos and LMU ones. Any damage, missing index or unknown version is a read error. Slice indexes describe gzip members or zstd frames and do not apply to a compact file.

See [Session storage](../operations/session-storage.md) for lifecycle, orphan handling, and operational constraints.

Finished F1 sessions are stored as compact files by the [F1 recording pass](../operations/session-storage.md#f1-recording-pass). Exports contain the decoded records, so older versions can import them.

## Raw capture versus exported channels

RaceIQ session capture is intentionally larger than a channel-oriented format such as MoTeC `.ld`:

- A raw frame preserves every source byte, including fields RaceIQ does not decode yet. The only exception is the [F1 motion-platform channels](#f1-channels-left-out-of-recordings).
- A channel log stores only values selected and parsed by its exporter.
- Raw frames support future parser fixes and new derivations; omitted channel-log data cannot be reconstructed.

That trade-off does not imply higher measurement fidelity. Sample cadence, duplicate source frames, per-channel update rates, and source limitations still apply. See [Telemetry fidelity](../research/telemetry-fidelity.md).

## Reliability invariants

- Graceful shutdown flushes the session recorder and native readers before exit.
- Lap byte offsets always point to the length prefix of a canonical raw record.
- Parser and replay state are isolated per import/reprocess operation.
- Seed conversion parses legacy source frames and writes sparse captures; application replay and reprocessing accept sparse captures only.
- Compressed and uncompressed files must decode to the same record stream.

## Implementation map

- `packages/capture-formats/src/session/recorder.ts` — canonical append-only writer
- `packages/backend-core/telemetry/live-pipeline.ts` — raw write ordering and lap offsets
- `packages/capture-formats/src/kunos/pack-triplet.ts` — ACC and AC Evo records
- `packages/capture-formats/src/session/sparse-recorder.ts` — checkpointed encoder and production writer for all six games
- `packages/capture-formats/src/session/{lmu-sparse,kunos-sparse,generic-sparse}.ts` — source-byte-preserving delta codecs
- `packages/capture-formats/src/session/framing.ts` and `packages/backend-core/session-capture/source-loader.ts` — bounded seeks and streaming restoration
- `packages/capture-formats/src/iracing/source-frame.ts` — iRacing records
- `packages/backend-core/session-capture/import-capture.ts` — capture detection and canonical import entry
- `packages/backend-core/session-capture/import-pipeline.ts` — parser, detector, and persistence pipeline
- `packages/backend-core/session-capture/reprocess.ts` — detector replay and index refresh
- `packages/backend-core/session-capture/compressor.ts` — background compression
- `packages/backend-core/session-capture/recording-pass.ts` — reads one session once, writes its lap files and publishes them
- `packages/capture-formats/src/session/compact-{format,writer,reader}.ts` — compact captures: layout and limits, streaming writer, streaming reader

## ACC Broadcast metadata

ACC canonical captures retain raw Broadcast evidence in the same file as unchanged ACCP telemetry. Each ordinary ACCB v3 record immediately precedes one persisted telemetry frame, including frames with no new UDP events. Metadata does not increment telemetry record count; a lap byte offset may point at the metadata prefix. Frame indexing, range reads, gzip/plain offsets, ZIP export/import, and reprocess skip metadata when counting player frames while preserving its bytes.

All fields are little-endian:

```text
[0xffffffff u32][payloadBytes u32]
[ACCB magic 0x42434341 u32][version 3 u32]
[shared-memory frame receive time f64 Unix ms][event count u32]
repeated event:
  [sequence u32][receive time f64 Unix ms][kind u8]
  [payload length u32][payload bytes]
```

Event kinds are raw UDP datagram `1`, socket-open `2`, socket-close `3`, socket-error `4`, explicit-reset `5`, and queue-overflow `6`. Lifecycle payloads are empty. Every received protocol-v4 datagram is recorded before parsing, including malformed bytes. Pending capture bytes are capped at 8 MiB, below the source loader's 16 MiB record ceiling. Overflow invalidates joined evidence and recycles the transport so subsequent registration and complete fresh source data can establish recovery.

Version 1 and 2 records have the same layout and stay readable. Their recorder did not notice a session restart that kept the session index, so it requested no new entry list. Replay therefore detects a new session in them by index only, and from version 3 also by a phase or session clock that goes back.

Live output joins the same events to a frame as its record holds, so replay shows the opponents that were shown live.

Source prefixes are encoded lazily only when a frame is persisted. Rotation writes identical ordinary prefixes to both captures before acknowledging queued events. New recordings may begin with bounded compacted raw source evidence enclosed by existing segment-context markers; these baseline records contain no player frames. Their original sequences may have forward gaps from compaction, but duplicates/backward order are rejected. Ordinary stream sequence continuity is enforced independently after context ends.

A malformed complete ACCB record reports malformed source and iteration continues to player telemetry. Unknown metadata versions remain skippable. A physically truncated final envelope stops at that tail and preserves prior complete records. Legacy ACCP and ACCTEST v2/v3 remain valid and opponent-unavailable; no migration or companion file is needed.

The full-session replay profile derives capture status/counts and clock availability from actual records. A captured ACC clock requires a valid ACCB clock on every emitted player frame; legacy/mixed-clock replay uses nominal timing instead of claiming parser wall clock as recorded evidence. Current-frame source status and resolver state/freshness determine eligibility. Native ACC replay acceptance is still pending as described in the [capability ADR](decisions/opponent-callout-capabilities-and-phasing.md).
- `packages/capture-splitting/src/{archive,contract,index}.ts` — indexed gzip contract, bounded member reader, lossless writer and verifier
