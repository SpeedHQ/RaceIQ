# Assetto Corsa Competizione adapter

RaceIQ reads ACC through local Windows shared memory and the ACC Broadcasting Network Protocol. Shared memory remains the player telemetry source; the registered UDP client supplies competitor facts for live voice triggers. RaceIQ and ACC must run on the same machine.

## Source contract

| Page | Mapping | Reader size | Typical source cadence | Purpose |
|---|---|---:|---:|---|
| Physics | `Local\\acpmf_physics` | 800 bytes | 300 Hz | inputs, motion, suspension, tyres, brakes, damage |
| Graphics | `Local\\acpmf_graphics` | 1,588 bytes | 60 Hz | timing, position, pits, flags, electronics |
| Static | `Local\\acpmf_static` | 688 bytes | session change | car, track, engine, fuel and suspension constants |

The graphics parser accepts the 1,320-byte legacy base layout and reads extended fields only when available. Raw offsets and vendor definitions belong in the [ACC v1.8.12 specification](../external/acc/acc-shared-memory-v1.8.12.pdf); `packages/capture-formats/src/acc/structs.ts` is RaceIQ's executable layout.

## Broadcasting Network Protocol

`AccBroadcastClient` registers protocol version 4 with ACC at `127.0.0.1:9000`. Override the endpoint or passwords with `ACC_BROADCAST_HOST`, `ACC_BROADCAST_PORT`, `ACC_BROADCAST_PASSWORD`, and `ACC_BROADCAST_COMMAND_PASSWORD`.

The client saves every datagram and connection change. `ParsingProcessor` joins them by ACC `carIndex` for each player frame and attaches a source-status snapshot to `packet.acc`. Competitor arrays are attached only for a complete available source. The semantic resolver exposes competitor identity, class, lap count, pit/location, world position, speed, last-lap time, and validity to the existing live engineer engine.

Broadcast datagrams are retained as ACCB metadata in the same canonical file; the ACCP shared-memory payload is unchanged. Missing or incomplete Broadcast data disables opponent candidates without suppressing player telemetry. Capture instrumentation starts and stops with ACC, independently of voice release flags.

### Which source owns what

- Player car, track, session type and lap data come only from shared memory. Broadcasting never starts, ends or renames a RaceIQ session.
- Opponent identity comes only from Broadcasting: the `carIndex` within one connection, one session and one entry list.
- The two join where shared memory's `playerCarID` equals a Broadcasting `carIndex`. Without a match no opponents are attached. `focusedCarIndex` is not used for the join, because a spectator camera changes it.
- `cupPosition` is a place within the driver cup, not the car class, so it is parsed but not published.
- `broadcastLastLapTime` and `broadcastBestLapTime` are `0` when ACC reports no lap time.

### Joining on the frame clock

Events wait in the capture buffer until a player frame is processed. A frame sees exactly the events received up to its own time, and those are the events recorded before it, so live output and replay show the same opponents. An event that arrives after its frame joins the next one. Freshness is measured on the frame clock.

### When rows are dropped

- **New session.** Another event or session index, or a phase or session clock that goes back, clears the entry list and all cars. Car updates name no session, so they are ignored until a new entry list arrives. The client asks for one at most once per second. Replay of ACCB versions 1 and 2 uses the indexes only, because those recordings hold no new entry list after a restart that kept them.
- **Reused car index.** Another car model, race number or team under a known index deletes that car's timing. A driver swap keeps it.

### Connection

RaceIQ checks the connection every two seconds while ACC runs.

- A refused registration is sent again on each check. The reason is logged once.
- After 5 seconds without a readable message, a registered client closes its socket and registers again on a new one. If no session update follows, it waits 5, 10 and then 30 seconds before the next attempts.
- Before it closes, a registered client sends command 9 with its connection ID. The public SDK names this command but not its body, so the layout is assumed and not yet confirmed on the real game.
- At most 8 MiB of events and 6,000 player frames wait for processing. When the event buffer overflows, opponents are `malformed` until the client has reconnected and received a complete grid.

## Read and parse flow

```text
Windows mappings                      ACC Broadcasting UDP
  -> BufferedKunosMemoryReader          -> AccBroadcastClient
  -> TripletAssembler                   -> AccBroadcastCaptureBuffer
  -> StatusCheckProcessor                    |
  -> ParsingProcessor  <---------------------+  events up to the frame's time
       parseAccBuffers, packTriplet("ACCP")
  -> Pipeline.processPacket
```

Both sources run in the live worker, on the thread that also parses and records ([ADR 0025](../../adr/0025-live-telemetry-worker.md), [ADR 0031](../../adr/0031-acc-sources-join-on-the-frame-clock.md)). A lost Broadcasting connection does not affect player frames.

`apps/backend/src/runtime/native-sources.ts` checks for the ACC process every two seconds and tells the live worker, which starts or stops both sources with the game. `BufferedKunosMemoryReader` polls the pages at their native cadences and retries unavailable mappings every ten seconds. `TripletAssembler` snapshots the latest complete triplet on a 10 ms timer.

`StatusCheckProcessor` passes live or paused states. Parsing normalizes the source into `TelemetryPacket`, resolves car and track names to RaceIQ ordinals, and preserves ACC-specific values under `packet.acc`.

## Normalization

Important conversions in `parseAccBuffers()` include:

- speed from km/h to m/s;
- acceleration from g to m/s²;
- throttle and brake fractions to the shared 0–255 input scale;
- steering from `-1..1` to the shared signed input scale;
- ACC gear enum to RaceIQ's neutral/forward-gear convention;
- lap times from milliseconds to seconds;
- suspension travel normalized against static-page maximum travel;
- pit flags combined into `in_pit`, `pit_lane`, or `out`.

RaceIQ also maps local angular velocity, wheel load, camber, tyre middle temperature, slip ratio, slip angle, combined slip, ride height, and other extended fields. Do not copy a field list into this page: use the generated [telemetry catalog](../../../packages/shared/telemetry/catalog/generated/TELEMETRY_CATALOG.md) and [compatibility matrix](../../../packages/shared/telemetry/catalog/generated/telemetry-catalog-matrix.md).

## Recording and replay

Shared-memory pages are not replayable by themselves, so the adapter stores a packed source frame:

```text
["ACCP" magic][car ordinal][track ordinal]
[physics length][physics bytes]
[graphics length][graphics bytes]
[static length][static bytes]
```

The packed bytes enter the common session recorder. Replay and import call the same adapter `tryParse()` path, which unpacks and parses the original pages again. See [Telemetry recording](../../architecture/telemetry-recording.md).

## Boundaries

- Shared memory is Windows-local; ACC Broadcasting Protocol uses a separate localhost UDP registration.
- Graphics and physics pages update independently. A packed triplet is a snapshot of the latest page values, not an atomic simulator transaction.
- ACC reports `completedLaps` late. Lap detection uses the current-lap timer reset instead of treating that counter as the boundary. See [Lap detection](../../architecture/lap-detection.md).
- ACC SDK reserves physics `tyreWear[4]` fields but marks them unused. RaceIQ reports tire wear and degradation unavailable instead of treating zero placeholders as fresh tyres.
- Extended ACC layouts may grow. Keep minimum-size checks and optional reads aligned with `packages/capture-formats/src/acc/structs.ts`.

## Implementation map

- `packages/game-acc/src/shared-memory.ts` — reader and processor wiring
- `packages/game-kunos/src/buffered-memory-reader.ts` — Windows mappings and polling
- `packages/game-kunos/src/triplet-assembler.ts` — latest-page assembly
- `packages/game-kunos/src/triplet-pipeline.ts` — status, dump, parse processors
- `packages/capture-formats/src/acc/structs.ts` — offsets and layout sizes
- `packages/game-acc/src/parser.ts` — source normalization
- `packages/capture-formats/src/kunos/pack-triplet.ts` — packed replay frame
- `packages/game-acc/src/lap-detector.ts` — ACC policy over shared Kunos lap lifecycle
- `packages/capture-formats/src/acc/broadcast-protocol.ts` — protocol v4 binary encoding/decoding
- `packages/game-acc/src/broadcast-client.ts` — UDP registration and receive lifecycle
- `packages/capture-formats/src/acc/broadcast-state.ts` — entry-list/realtime join and semantic snapshot

## ACC Broadcast capture

Canonical ACC sessions interleave an ACCB v3 metadata record immediately before each persisted ACCP frame, including zero-event batches. Versions 1 and 2 have the same layout and stay readable. ACCB stores raw protocol-v4 datagrams before parsing, socket lifecycle events, their Unix-ms receive timestamps, and the shared-memory frame receive time. Existing ACCP and ACCTEST v2/v3 recordings remain player-only; readers that do not reconstruct opponents skip metadata.

Each new recording can also contain bounded, compacted raw source context inside the existing segment-context markers. This preserves the acknowledged connection, registration, session, roster, and car evidence needed to replay an independently opened second recording without reconnecting the live client. Context retains original bytes, timestamps, and ordered sequence numbers; it is not a synthesized opponent snapshot.

Broadcast capability is fail-closed: `available` requires a connected and registered source, current realtime session, complete aligned entry-list identities and realtime rows, the current player, and at most 64 unique cars. `unavailable` means no complete source; `stale` means no realtime-session update for more than 1,000 ms; `malformed` means invalid protocol/capture evidence, sequence loss, or capture overflow. A car's individual timeout sets its connected flag false while a fresh whole source remains available. Session change or source loss clears joined facts; malformed recovery requires fresh complete evidence.

Replay applies ordered events through a replay-local instance of the live state machine, then uses the captured frame clock and shared-memory player ID. Source status reaches live standings, Engineer Replay, and engineer availability without becoming a catalog semantic. Legacy/malformed captures retain usable player packets. See [recording architecture](../../architecture/telemetry-recording.md#acc-broadcast-metadata) for exact framing and [the capability ADR](../../architecture/decisions/opponent-callout-capabilities-and-phasing.md) for the still-blocked native acceptance gate; fixture parity is not native-game certification.
