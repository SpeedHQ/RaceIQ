# Lap detection

Each game adapter constructs an `ILapDetector` for its telemetry timing
semantics. All implementations emit the same session/lap callbacks and persist
raw frame offsets for replay.

## Adapter map

| Game | Detector | Boundary source |
| --- | --- | --- |
| Forza Motorsport 2023 | `LapDetector` | `LapNumber` transition |
| F1 2025 | `LapDetector` | `LapNumber` transition and F1 session UID |
| Assetto Corsa Competizione | `LapDetectorAcc` | `CurrentLap` timer reset |
| Assetto Corsa Evo | `LapDetectorAcEvo` | `CurrentLap` timer reset |
| iRacing | `LapDetectorIRacing` wrapping `LapDetector` | physical lap change gated on native timing rollover |

Factories live in each `packages/backend-core/games/<game>/index.ts`. Detector IDs are stored
with sessions; changing an ID marks older recordings eligible for reprocessing.

## Shared ordinal lifecycle

`LapDetector` (`packages/game-sdk/src/lap-detection/detector.ts`) drives
`OrdinalDetectorEngine` in `packages/telemetry-core/src/processor/`. The pure
decisions in `boundaries.ts`:

- `detectSessionBoundary()` handles car/track changes, session UID changes,
  lap/distance resets, and silence.
- `detectLapBoundary()` handles normal increments, skipped lap numbers, and
  backward movement.
- `detectLapReset()` distinguishes a final-lap completion from a restart using
  `LastLap`.

A decreasing `TimestampMS` within one lap marks that lap as `rewind`. A
packet-rate filter suppresses low-rate menu/post-race trickle after two seconds in
a row below 10 packets. It counts packets by arrival time, so a busy server does not
make queued packets look like a trickle, and F1's default 20 packets per second counts as
racing. The detector also
tracks fuel and tyre-wear history and can report debug state.

### Game lifecycle policy

The shared engine has no game branches. Rules that differ per game belong to the
game's `lapPolicy` (`LapLifecyclePolicy`). Live capture, reprocessing, and
checkpoint prediction read the same object. Every hook is optional:

| Hook | Default | Overridden by |
| --- | --- | --- |
| `resolveLapReset` | `detectLapReset()` | F1 (flashback), AMS2 (untimed line crossing) |
| `continuesSession` | every boundary reason starts a new session | F1 (same-UID lap reset), Forza (silence) |
| `isRepeatedFinish` | never | F1 |
| `retainLapOnSilence` | off: a lap silent for 10 s is flushed | Forza |
| `pitTransition` | none | Forza |
| `isRunningStart` | lap timer restarts after more than 5 s | AMS2 |
| `resolveIncompleteLapTime` | native lap timer of at least 10 s | AMS2 |
| `replayPackets` | every captured packet | F1 |
| `resolveSectors` | distance splits at track geometry | F1, LMU, AMS2, iRacing, ACC |

Batch processing does not load the server adapters, so it maps each game to its
policy in `packages/telemetry-processor/src/batch.ts`. A test fails when that map
and the adapters disagree.

## ACC: `LapDetectorAcc`

`packages/backend-core/games/kunos/lap-detector.ts` cannot rely on `completedLaps` alone because ACC
publishes that counter after the physical start/finish crossing. It detects a
boundary when the prior `CurrentLap` is at least 30 seconds and the next value
is at most 2 seconds. ACC publishes the completed lap's `LastLap` a few frames
after that reset, so the detector holds the lap until `LastLap` changes and
stores the reported time. If no new `LastLap` arrives before the next lap's
clock reaches 5 seconds, or the session ends first, the lap is stored with the
running `CurrentLap` peak.

ACC-specific rules:

- discard short or pit-only fragments when recording starts mid-lap;
- abandon the in-progress buffer when distance moves backward by more than
  100 metres;
- classify out-laps, in-laps, and pit laps from `pitStatus`;
- guard against duplicate async emits;
- finalise a stale shared-memory session after 10 seconds without packets.

Detector ID: `acc_lapdetector_v7`.

## AC Evo: `LapDetectorAcEvo`

`packages/game-ac-evo/src/lap-detector.ts` is a thin policy adapter over the shared
Kunos timer-reset, partial-lap, pit, duplicate-emit, and persistence lifecycle:

- unresolved car names receive stable discovered-car ordinals;
- track identity uses the exact source venue and configuration pair, normalized for lookup, with stable discovered ordinals;
- car and track metadata can be backfilled after shared-memory static data appears;
- Kunos per-frame validity can mark track-limit cuts;
- circuit laps split where `normalizedCarPosition` wraps past the start/finish line. AC Evo wraps it a frame or two before resetting `CurrentLap`; when the reset frame's `LastLap` confirms the crossing, those frames open the next lap and keep their native clock. Lap analysis, sectors, traces, and Replay time them from the line through `lapClockSeconds()`;
- Nürburgring `touristenfahrten` captures timed attempts as open routes. Source finish-count advances complete attempts even when consecutive times are equal; post-finish transit and reset jumps do not become laps.

AC Evo supplies source names, not stable numeric car/track IDs. Generated ordinals are internal persistence keys for session and tune links. Resolving either a new or existing source identity publishes its persisted row to the runtime name catalog before returning, so import and name APIs display source car/layout names without requiring a restart.

Detector ID: `ac_evo_lapdetector_v9`.

Tourist replay uses recorded route geometry, or the selected attempt's telemetry when no outline exists. The API returns `closed: false`, no pit lines, and route-relative thirds for sectors. Extracted Nordschleife edges share Tourist world coordinates but include a GP detour absent from the Tourist route. The primary boundary uses the longest continuous matching section, requiring at least 90% route coverage, points within 15 m of edge midpoints, and matching section length within 10%. Other supported runs, including the approach, are returned as `additionalSections` and drawn independently in replay's map and 3D scene. Only the missing Tourist connector remains telemetry-only; no edges bridge that gap. Maps retain distinct Start and Finish markers and route-relative overlays; closed GP geometry and curated GP corner fractions are not reused. Missing or unrelated recordings return no boundaries.

Tourist recordings retain telemetry's normalized (negated) X. Boundary matching reverses that X when comparing against raw extracted edges; the Tourist outline response also restores raw X. Replay then applies its existing display flip once to both outline and boundaries. This conversion is restricted to AC Evo `Nurburgring / Touristenfahrten`; other games and layouts are unchanged.

Outline resolution and boundary loading share `isAcEvoTouristLayout()` from AC Evo metadata after gating on `gameId === "ac-evo"`. Tourist outline resolution stays separate from closed-circuit fallbacks.

The supplied Tourist recording contains selected lap windows, not the continuous reset attempt. Missing historical telemetry cannot be reconstructed; controlled reset frames cover reset behavior.

## iRacing: `LapDetectorIRacing`

iRacing changes its physical lap counter before publishing authoritative
`LastLap`. `packages/game-iracing/src/lap-detector.ts` temporarily defers the first frames
of the next lap. It releases them to `LapDetector` only when `LastLap` changes
or the native SDK lap timer rolls over.

The first attached fragment is suppressed because RaceIQ may connect anywhere
around the circuit. If authoritative timing never arrives, deferred frames are
discarded rather than turning a sampled timer peak into a result. Unexpected
lap-number transitions must persist for two packets, filtering isolated zeroed
SDK frames without hiding a genuine restart or rewind.

Detector ID: `iracing_lapdetector_v3`.

## Shared contract

`packages/backend-core/lap-detection/types.ts` defines:

```ts
interface ILapDetector {
  readonly detectorId: string;
  readonly session: SessionState | null;
  feed(packet: TelemetryPacket, rawByteOffset?: number): Promise<void>;
  flushStaleLap?(): Promise<void>;
  flushIncompleteLap?(): Promise<void>;
  finalizeCurrentSession?(): Promise<void>;
  setCurrentLapByteOffset?(offset: number): void;
  getDebugState?(): Record<string, unknown>;
}
```

Optional fuel and tyre-wear histories are available on detectors that support
them.

All detectors use shared lap-quality assessment and sector computation before
persisting. End-of-stream import calls `flushIncompleteLap()` when implemented,
so a trailing partial lap is saved invalid rather than treated as complete.

## Tests

- `packages/telemetry-core/test/unit/lap-analysis/detection/lap-boundary-reset.test.ts` covers pure
  boundary decisions.
- `packages/telemetry-core/test/unit/processor/lifecycle-policy.test.ts` covers the default
  lifecycle rules and policy hooks.
- `apps/backend/test/unit/lap-analysis/lap-detector-ac.test.ts` covers ACC timing, partial starts,
  pit laps, session restarts, and duplicate protection.
- `packages/game-iracing/test/unit/iracing-sdk-lap-sectors.test.ts` covers iRacing timing-gate
  behavior.
