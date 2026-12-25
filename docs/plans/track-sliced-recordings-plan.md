# Track-sliced recordings: plan

ADR: [0028](../adr/0028-track-sliced-recordings.md). This plan is backend only. The 100-lap replay built on it has its own [contract](sliced-replay-contract.md), [backend plan](sliced-replay-backend-plan.md) and [UI plan](sliced-replay-ui-plan.md).

Status: approved, in progress. Ships in its own PR after #727.

## Outcome

Reading one part of a lap unpacks only that part. A question about one corner over 100 laps stops loading 100 whole laps, and zoomed-in lap comparison loads only the stretch on screen. Values stay identical to today's whole-lap load in every game.

## Current state

- Live recordings store one `.bin` file per lap (manifest version 3). #727 gzips each file as a single stream, so any read unpacks from the start.
- `SparseCaptureEncoder` already writes a full frame at least every 128 frames, and sparse frames only refer back to their latest full frame. Cutting at existing full frames needs no recorder change and no extra snapshots.
- `getLapById` decodes the whole lap. `get-lap-window` does this even when it is asked for a small track range.
- `POST /api/laps/aligned-telemetry` already accepts a track range for zoomed-in detail (0.1 m steps), but `alignedLapSetJob` decodes every whole lap to answer it.
- No AI tool compares one corner across many laps.
- Corner coaching, line spread and the first load of a lap comparison read every corner of every lap. Range reads do not help them.

## Scope

In:

- sliced gzip files for live-recorded laps
- a slice index
- a range reader with whole-lap fallback
- `get-lap-window` range reads
- range reads for zoomed-in aligned telemetry
- keeping recently read slices in memory
- parallel loading on the existing worker pool
- a new AI tool, `compare-corner-across-laps`
- slicing laps that are already compressed

Out:

- DuckDB, a corner table and compact laps
- returning F1 packets from several workers for one whole lap: phase 0 showed that copying them takes longer than decoding them
- imports (`.ibt`, MoTeC) and older whole-session recordings, which keep loading whole laps
- opponent data in range reads
- changes to the recorder or to stored telemetry values

## Design

### File

- Each lap file keeps its name and becomes several gzip members back to back. Decompressed bytes are identical to the original file.
- The first member's gzip header carries an extra field with the total decoded length. `storedFileHasDecodedLength` reads that field when it is present and uses the trailer otherwise. The trailer of a sliced file describes only the last member.
- Checked on Bun 1.5.0: `gunzipSync`, `Bun.gunzipSync`, `DecompressionStream` and `createGunzip` all read joined members with this extra field as one stream.

### Slices

- Slices follow recording order. A new slice starts at the first full frame after the car reaches new ground beyond the next 5% of the lap. Rolling back over a boundary never starts one.
- Bootstrap and context records before the lap stay in the first slice. Trailing context stays in the last.
- Each slice stores the lowest and highest position it contains, so a stretch driven twice is found in both slices.
- Positions are stored on the axes that consumers use: the game's own lap fraction where one exists, distance driven as a fraction of the lap's total, and seconds since the start of the lap. A request names its axis. No track-map projection is added.

### Index

A new SQLite table, `lap_slice_indexes`, has one row per lap and is deleted with it. SQLite avoids changing the sealed capture manifest. Each row holds:

- file identity, index format version and the game's `TELEMETRY_PARSER_VERSIONS` value
- per slice: compressed offset and length, decoded offset, first packet number, packet count, time range, position ranges and saved parser state
- lap facts a slice cannot know by itself: first and last distance, packet count, and whether distance and clock only move forward

The index is disposable. Any mismatch, missing row or unreadable value means a whole-lap load.

### Verification before use

When a lap is sliced, the builder decodes it whole, then decodes every slice on its own from its saved state. Every packet must match exactly. If one does not, the lap gets no index and keeps loading whole. This protects laps whose data no test recording covers.

Slicing runs in the background when no session is active, reuses the verified replacement from `gzip-swap.ts`, and stops when recording starts. Decoding runs on the existing worker pool, not the main thread.

### Range reader

`readLapRange(lapId, { axis, start, end })` returns packets, the first packet number and the lap facts. It reads the matching slices plus one packet on each side for interpolation. `start > end` wraps past the finish line. The result must equal the same packets taken from `getLapById`.

It falls back to a whole-lap load when:

- the lap has no valid index
- the lap needs whole-lap timestamp repair (`rebaseLegacyTimestamps`)
- the requested axis is unavailable for the lap

LMU range reads leave out opponents and say so in the result. A caller that needs opponents loads the whole lap.

### On-demand detail

`alignedLapSetJob` uses the range reader when the request has a range and the alignment index is already cached, which is the case after the overview has loaded. Without a cached alignment index it loads whole laps as today, because alignment needs the whole lap. The response is byte-identical either way.

### Slice memory

Decoded slices share the existing lap cache budget and its least-recently-used eviction. A whole lap already in memory answers range reads directly. `cacheDelete` for a lap also removes its slices.

### Parallel loading

- **Many laps:** requests covering several laps, such as one corner or one replay moment over 100 laps, are split across the existing worker pool. Each worker decodes its slices and returns only the values asked for, as typed arrays that are transferred, not copied, or as computed results. Packets never cross threads on this path.
- **One whole lap:** callers that need packets can decode a lap's slices on several workers and join them in order, applying the running-start trim and delayed finish once. Enabled per game only where the complete load, including copying, is at least 1.5 times faster. Phase 0 rules this out for F1; LMU is the likely candidate.
- Jobs already on a pool worker decode on their own thread, so the pool never waits on itself. The pool's total worker limit, priorities and recording rules stay in force.

### AI tool

`compare-corner-across-laps` takes a corner name or number and up to 100 lap ids on the same game and track. For each lap it returns time through the corner, entry, minimum and exit speed, braking point, throttle point, and whether the pass was clean. Results are computed values, not samples. Missing values are reported as unavailable. A pass with a spin, reversing or a pit visit is flagged and left out of averages.

## Per-game behaviour

| Game | Position axis | State saved per slice | Main risk |
|---|---|---|---|
| Forza | Distance driven | None | No native fraction; pit stops |
| ACC | Distance driven, plus native fraction if exposed | None | Delayed finish frame; laps without recorder clock |
| AC Evo | Native fraction and distance | Parser checkpoint | Our distance is added up from speed, so it depends on earlier frames |
| F1 25 | Lap distance | Accumulator checkpoint | One moment spans several packets; a cut can fall between them |
| AMS2 | Lap distance | Parser checkpoint | Running start is trimmed; trailing context frames |
| LMU | Lap distance | None saved today | The frame decoder holds context between frames; opponents live in a second file |
| iRacing | Native fraction | Parser checkpoint | Session info arrives rarely and must be carried into each slice |
| GT7 | Decided by the phase 0 check | Parser checkpoint | Not sparse-encoded; no real recording available |

LMU has no saved parser state. If phase 0 shows a slice needs decoder context from earlier frames, the context frame is stored in that slice's index entry. LMU stays on whole-lap loads until its parity test passes.

## Acceptance criteria

- **AC1 Same bytes:** a sliced file decompresses to exactly the original file in every existing reader, export and repair path.
- **AC2 Same values:** for every supported game, each range read equals the same packets from a whole-lap load, field by field. For LMU this excludes opponent fields.
- **AC3 Same results:** `get-lap-window` returns identical output with and without an index, including packet numbers and paging.
- **AC4 Safe fallback:** any missing, stale or damaged index gives the whole-lap result, never an error or a partial lap.
- **AC5 Corner tool:** `compare-corner-across-laps` matches values computed from whole laps, and flags unclean passes.
- **AC6 Recording first:** slicing never runs during a session and never blocks the main thread with decoding.
- **AC7 No loss:** a crash or failed check at any point leaves the original file readable.
- **AC8 Existing laps:** laps compressed by #727 open unchanged and are sliced later in the background.
- **AC9 Size:** sliced files are at most 3% larger than the single-stream files, and the index at most 2% of the file, per game.
- **AC10 Speed:** one corner over 100 laps is at least 5 times faster than today for F1 and LMU, and no game gets slower. Whole-lap loads are at most 5% slower.
- **AC11 On-demand detail:** a zoomed-in aligned telemetry request covering at most 10% of the track, with laps not in memory, is at least 3 times faster for F1 and LMU, with a byte-identical response.
- **AC12 Slice memory:** repeating a range read decodes nothing, memory stays within the existing limit, and deleting or reprocessing a lap removes its slices.
- **AC13 Parallel loading:** one slice from each of 100 laps loads at least 2 times faster on 4 workers than on 1, with identical values in the same order. Parallel whole-lap loading is on only for games where it is at least 1.5 times faster, and returns exactly the same packets.

## Edge cases

| ID | Case | Handling | Criteria |
|---|---|---|---|
| E1 | Spin, reversing, driving the same stretch twice | Slices stay in time order and store position ranges, so all passes are returned | AC2, AC5 |
| E2 | Rocking over a slice boundary | Only new ground starts a slice | AC2, AC9 |
| E3 | Pit stop or long standstill inside a lap | One longer slice; the pass is flagged | AC2, AC5 |
| E4 | Out-lap, unfinished lap, short lap | Fewer slices; one slice is valid | AC2 |
| E5 | Corner across the finish line | A wrapped range reads the first and last slices of the same lap | AC2, AC3 |
| E6 | Position missing, not a number, or jumping | Frames without a position widen the slice to match any request; no position on the lap means fallback | AC2, AC4 |
| E7 | Running start trimmed from the lap | Packet numbers are counted after the trim | AC3 |
| E8 | Delayed finish frame added after the lap | Belongs to the last slice | AC2 |
| E9 | Old laps needing timestamp repair | Not indexed; whole-lap load | AC4 |
| E10 | Cut between F1 packets of one moment | Accumulator state is saved and the result verified | AC2 |
| E11 | Session restart or segment boundary inside the file | Slice starts with fresh parser state, as whole-lap decoding does | AC2 |
| E12 | Parser version changes | Index is ignored, then rebuilt without rewriting the file | AC4 |
| E13 | Downsampling, reprocessing or opponent removal rewrites the file | File identity no longer matches; ignored, then rebuilt | AC4 |
| E14 | File damaged in one slice | Checksum fails; the reader falls back, and the whole-lap load reports the existing error | AC4 |
| E15 | Crash between file swap and index write | File is valid without an index; the next pass builds it | AC7 |
| E16 | Session starts while slicing | Work stops and the original file stays | AC6, AC7 |
| E17 | Lap or session deleted while being read or sliced | Index row is deleted with the lap; the reader returns "lap not found" as today | AC4 |
| E18 | Disk full | Temporary file is removed; the original stays | AC7 |
| E19 | Two readers use LMU at once | Each slice read resets and owns its decoder, so the shared `sourceDecoder` is not used | AC2 |
| E20 | Zoom range before the alignment index is cached, or after it is evicted | Whole-lap load as today | AC11 |
| E21 | Zoom into laps where only some have a slice index | Indexed laps use range reads, the others load whole; same response | AC11 |
| E22 | Lap is reprocessed or deleted while its slices are in memory | Its slices are removed with the lap's cache entry | AC12 |
| E23 | A caller changes a returned packet | Cached slices follow the same sharing rule as cached laps, so one caller cannot change another's data | AC2, AC12 |
| E24 | One lap fails, or the request is cancelled, during a parallel load | Other laps still return and the failed one is reported as unavailable; cancelling stops queued work | AC4, AC13 |
| E25 | Pool is busy, or a recording starts | The pool's existing priority and recording rules apply; results stay correct, only slower | AC6, AC13 |

## End-to-end validation

Extend the existing capture integration tests. Each test records through the real capture path or a real recording fixture, compresses with the real compressor, then reads through `getLapById`, the range reader and the AI tool. Nothing in that path is mocked.

### Shared parity suite

One suite runs for all eight games:

1. **S1 Bytes:** compare decompressed bytes and SHA-256 with the original file. (AC1)
2. **S2 Every slice:** for every lap, compare each slice with the same packets from the whole lap. (AC2, E4, E7, E8)
3. **S3 Ranges:** compare 5% windows around the lap, windows across slice boundaries, a wrapped window, and 200 windows from a fixed random seed. (AC2, E5)
4. **S4 Tool output:** compare `get-lap-window` with and without an index, including all pages. (AC3)
5. **S5 Corner tool:** compare with values from whole laps. (AC5)
6. **S6 Wrong state:** decode a slice with its saved state removed. For games that need state, the check must fail, which proves the suite can detect a missing state. (AC2)
7. **S7 Zoomed detail:** call the aligned telemetry route for two laps with and without slice indexes, at the start, middle and end of the track, and compare response bytes. (AC11)
8. **S8 Slice memory:** repeat a range read and confirm that nothing is decoded; then delete and reprocess the lap and confirm the slices are gone. (AC12)

### Per-game cases

| Game | Recordings | Extra cases |
|---|---|---|
| Forza | `fm-2023-2026-04-09T21-55-03-186Z`, `fm-2023-with-pitting` | Pit stop (E3), no native position (E6) |
| ACC | `acc-2026-04-23T16-42-16-158Z` | Delayed finish (E8), frames without recorder clock (E9) |
| AC Evo | `session-ac-evo-mid-2026-04-21T20-24-34-810Z`, `ac-evo-eifel-restart-2026-12-12` | Session restart (E11), accumulated distance at every cut |
| F1 25 | `f1-2025-2026-04-22T11-42-43-029Z` | A cut between each packet type of one moment (E10) |
| AMS2 | `ams2-race-pit-stop`, `ams2-invalid-finish-pit-timer-clear`, `ams2-qualifying` | Running start (E7), pit stop (E3), invalid finish, trailing context |
| LMU | `lmu-2026-10-22T21-59-41-929Z`, `lmu-2026-09-22T21-18-23-218Z`, `lmu-real-opponents-2026-10-22` | Two readers at once (E19), opponents complete after slicing, player fields equal without opponents |
| iRacing | `iracing-daytona-am-vantage-gt3-pit`, `iracing-road-america-gt3` | Session info carried across slices, pit stop (E3) |
| GT7 | Generated frames through the real parser and recorder | Full suite on generated data |

Gaps to close or report:

- GT7 has no real recording. It stays on whole-lap loads until one passes the suite.
- The iRacing Road America recording has only 138 frames. If the Daytona recording has no complete lap, iRacing needs a new one before it is enabled.

### Shared edge and failure tests

| Scenario | Covers |
|---|---|
| A generated lap that spins at 52%, rolls back to 48% and continues, for one game per position axis | E1, E2, AC5 |
| Missing, non-numeric and jumping positions | E6 |
| Old parser version, changed file, corrupt index row, damaged slice | E12, E13, E14, AC4 |
| Stop after each write step, then restart | E15, AC7 |
| Session starts during slicing; lap deleted during a read and during slicing; failed write | E16, E17, E18, AC6 |
| Lap compressed by #727 opens, is sliced, and opens again with equal values | AC8 |
| Export, downsample, repair and opponent removal on a sliced lap | AC1, E13 |
| Zoom with no cached alignment index, and with only one of two laps sliced | E20, E21, AC11 |
| Reprocess, delete and memory limit with slices in memory | E22, E23, AC12 |
| 100 slices with 1 and 4 workers, with one damaged lap, a cancelled request and a busy pool; parallel and normal whole-lap loads compared packet by packet for every game | E24, E25, AC13 |

Run `bun run typecheck`, the affected test files and one benchmark pass at the end. Completion needs every criterion and edge case covered by a passing test. Record the results here.

## Phases

0. **Prove it.** Done; see [phase 0 results](#phase-0-results).
1. **Write and read.** File format, length check, index table, builder, range reader and the shared parity suite. Enable each game only once its suite passes.
2. **Use it.** Switch `get-lap-window` and zoomed aligned telemetry to range reads, add `compare-corner-across-laps`, and add parallel loading.
3. **Existing laps.** Slice laps already compressed, in the background.
4. **Finish.** Full validation, benchmarks, `docs/architecture/telemetry-recording.md`, `docs/architecture/lap-cache.md` and `UNRELEASED.md`.

Phases 1 to 4 and the 100-lap replay are one PR, separate from #727, with one commit per phase. Subagents implement separate parts and an independent reviewer checks the result.

## Phase 0 results

Longest lap in one real recording per game, cut into 20 slices at full frames the recorder already writes. "Same values" compares every packet field with the whole-lap decode.

| Game | Frames | Growth | Saved state | Whole lap, ms | One slice, ms | Same values |
|---|---:|---:|---:|---:|---:|---|
| Forza | 6,649 | 0.3% | none | 13 | 0.5 | Yes |
| ACC | 7,501 | 0.2% | none | 40 | 1.9 | Yes, except `TimestampMS` |
| AC Evo | 6,697 | 0.2% | 1.8 KB | 55 | 2.6 | Yes, except `TimestampMS` |
| F1 25 | 28,804 | 0.2% | 24.9 KB (0.9%) | 151 | 6.6 | Yes |
| AMS2 | 1,442 | 0.5% | 0 KB | 15 | 1.4 | Yes |
| iRacing | 1,944 | 1.1% | 25.7 KB (3.4%) | 27 | 1.3 | Yes |
| LMU, no opponents | 1,423 | 1.7% | none | 31 | 1.1 | Yes |

- `TimestampMS` in ACC and AC Evo is a decode-time clock. The lap loader replaces it from the recorder or lap clock, which the test script did not do. The parity suite must cover it.
- AC Evo, F1 and iRacing give wrong values without their saved state, so S6 applies to those three games.
- AMS2 had only 12 full frames in this short lap, so it got 12 slices.
- iRacing state passes 2% of this short lap's file. A full lap needs checking; repeated session info may have to be stored once per lap.
- An LMU recording with opponents had only 155 frames and 2 slices. Values matched, but it says nothing about size or speed.
- Copying decoded packets between threads took 188 ms for F1, more than decoding the lap, so workers must return selected values instead of packets.
- GT7 was not tested because no recording exists.

## Final results

`bun run bench:lap-range --runs 3`: 100 F1 laps of about 27,000 packets, made from 3 recorded ones and in no app cache. Medians.

| Request | Workers | Whole laps | Slices |
|---|---|---|---|
| One corner across 100 laps | 1 | 12.7 s | 2.6 s |
| One corner across 100 laps | 4 | 6.4 s | 1.2 s |
| 5 s replay window of 100 laps | 1 | 14.9 s | 2.6 s |
| 5 s replay window of 100 laps | 4 | 6.6 s | 1.2 s |
| 300 m zoom of 3 laps | 4 | 573 ms | 108 ms |

- **AC9:** on a full lap of each game, files grow by at most 0.3% and the index adds at most 0.85%. Very short or 10 Hz iRacing laps exceed the index limit (up to 3.4%) but not by a meaningful size. A slice holds at least 128 frames to keep that low.
- **AC10:** one corner across 100 laps takes 1.2 s instead of 12.7 s on the single worker used before.
- **AC11:** 5.3 times faster.
- **AC13:** 4 workers are 2.2 times faster than 1. A corner job uses at most 3 of them, so that replay stays responsive. Whole laps are not loaded in parallel: F1 loses more to copying than it gains, and LMU slices do not hold the opponents.
- **RB3:** a 5 s window of 100 laps misses the 1 s target by 0.2 s and stays well under the 5 s it plays for.
- LMU speed was measured only in phase 0 (28 times faster for one slice).

## Risks

- **Wrong values without an error.** This is the most serious risk. It is covered by verification of every lap when it is sliced, exact per-game parity tests and S6.
- **Older RaceIQ versions.** A version with #727 but without this change rejects sliced files, because it reads the length from the trailer. Add support for the length field to #727 before release, or note that downgrading is not supported.
- **Slicing cost.** Each lap is decoded about twice more in the background. Phase 0 measures this for F1 and LMU.
- **State size.** 20 saved states per lap could be large for F1 and iRacing. AC9 limits it; fewer slices is the first fix.
- **Whole-lap features stay as slow as today.** Compact laps are the next step if that matters.
