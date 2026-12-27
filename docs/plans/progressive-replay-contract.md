# Progressive replay loading: contract

Status: approved. ADR: [0029](../adr/0029-load-replays-in-parts.md). Plans: [server](progressive-replay-backend-plan.md), [UI](progressive-replay-ui-plan.md). Builds on [lap slices](sliced-replay-contract.md) (#735).

## Goal

A replay becomes usable as soon as the part under the cursor is loaded. The rest fills in while the driver watches.

## Baseline

Cold replay page, headless browser, longest seeded lap, 7950X. Times are from the data request.

| Game | Data arrives | Timeline usable |
|---|---|---|
| F1 25 (82 s) | 1.4 s | 2.7 s |
| ACC (132 s) | 0.6 s | 1.2 s |
| iRacing (137 s) | 1.7 s | 2.6 s |
| LMU (103 s) | 4.1 s | 5.6 s |
| AMS2 (113 s) | 0.9 s | 1.1 s |

With a warm server the same F1 lap takes 0.75 s: 0.18 s decoding, 0.39 s resolving channels, 0.03 s findings, 0.11 s JSON. AC Evo and Forza need a separate baseline: AC Evo did not open in this run, and the longest Forza lap has only 3 frames.

After the data arrives, the browser spends about 0.35 s of an F1 load on parsing, unpacking and preparing it, and about 0.28 s creating the 3D scene before the timeline shows (software rendering).

## Approach

The client asks for parts of a lap in separate requests. There is no long-lived stream. Each part is an ordinary cacheable response and one worker job, so jumping ahead only changes which part is requested next, and leaving the page cancels what is left.

The server sends parts ready to draw. Today it sends JSON (39 MB for one F1 lap), and the browser parses it, builds an object for every channel of every frame, then works out lap time, merges repeated clock ticks and derives car positions. The server does that work instead and sends binary columns the page reads in place.

## API

All requests need `X-Game-Id`. Errors use the codes of `GET /api/laps/:id/semantic-telemetry`.

`GET /api/laps/:id/replay-parts`

```ts
interface ReplayPartsResponse {
  revision: string;        // changes when the recording, parser or linked setup changes
  frameCount: number;      // frames of the whole lap
  requestedSemanticIds: string[];
  sectorTimes: SemanticLapTelemetry["sectorTimes"];
  sectorStarts: SemanticLapTelemetry["sectorStarts"];
  maximumGapSeconds: number | null; // longest silence playback may bridge
  parts: { firstFrame: number; frameCount: number; startSeconds: number; endSeconds: number }[];
}
```

`GET /api/laps/:id/replay-parts/:index?revision=…` returns one part as `application/vnd.raceiq.replay-part`: a small JSON header, then one typed array per channel.

The types and the reader and writer are in `packages/lap-replay-contracts/src/replay-part.ts`.

- Every recorded frame is in the part. A channel that repeats its value stores only the changes: 27,146 F1 frames hold 4,372 distinct moments.
- Samples are the moments the replay plays: lap time, distance, uninterrupted run, whether the pose was updated, and the frame they came from.
- The frames between two samples, and the sample's own frame, are the sample's readings. Frames without a usable lap time count too; the browser used to leave those out.
- Runs count from 0 in each part. `continuesRun` says whether the first sample continues the previous part. The page adds the offsets, because parts arrive in any order.
- Numbers keep full precision. Missing, stale and unavailable values stay distinct from zero.
- iRacing car placement stays in the browser: it needs the track projection the page already has.

`GET /api/laps/:id/replay-summary?revision=…` returns what needs the whole lap: findings, detector coverage and suspension stops.

- Parts are ordered, do not overlap and cover every frame exactly once.
- Joining all parts and the summary gives the same replay model as preparing the `semantic-telemetry` response in the browser.
- A lap without a usable slice index has one part: the whole lap.
- A stale `revision` returns `409` with code `REPLAY_CHANGED`; the client starts again from `replay-parts`.
- `semantic-telemetry` stays for Compare details, exports and opponents.
- A lap that no longer exists returns `404` with code `LAP_NOT_FOUND`. The page then shows the existing error instead of the loaded parts.

## Acceptance criteria

- **P1:** For every game, joined parts plus summary equal today's prepared replay, sample by sample and channel by channel.
- **P2:** From request to usable timeline takes at most half the baseline for F1, iRacing and LMU laps with slices, and no game gets slower.
- **P3:** Loading the complete lap takes at most 10% longer than today.
- **P4:** Playback never shows data from a wrong position. At a part that is not loaded it waits and says so.
- **P5:** Jumping to an unloaded position loads that part before the others.
- **P6:** Whole-lap results appear only when complete, never as partial totals.

## Edge cases

| Case | Behaviour | Criteria |
|---|---|---|
| No slices: Gran Turismo 7, downsampled, damaged index, not compressed yet | One part, loads as today | P1, P3 |
| Recording compressed or repaired while loading | `409 REPLAY_CHANGED`, reload, keep the cursor position | P1, P4 |
| One part fails | Loaded parts stay usable; that stretch shows an error with Retry | P4 |
| Clock runs backwards (rewind, flashback) | One part, as slices already treat it | P1 |
| Playback catches up with loading | Pause at the edge, continue when the part arrives | P4 |
| Several fast jumps | Only the last position is loaded first; older requests are cancelled | P5 |
| Lap deleted while loading | Existing "Lap not found" state | P4 |
| Live lap still recording | Unchanged: `semantic-telemetry` | P3 |

## End-to-end scenarios

Run against the compiled server in `packages/lap-replay/test/e2e/analyse/progressive-replay.spec.ts`, reusing the generated F1 recording from the 100-lap spec.

- **S1** (P2, P6): hold every part but the first. The timeline, map and charts work in the first part, and findings show as loading.
- **S2** (P4): play to the edge while the next part is held. Playback waits, then continues without a jump.
- **S3** (P5): make several fast jumps. The part at the last position is requested first.
- **S4** (P4): fail one part. The rest stays usable and Retry loads it.
- **S5** (P1): recompress during loading. The page recovers at the same position.
- **S6** (P1, P3): open a lap without slices. It behaves as today.
- **S8** (P4): delete the lap while it loads. The page says that the lap was not found.
- **S7** (P1): after loading, the page state equals a page that loaded the whole lap.
