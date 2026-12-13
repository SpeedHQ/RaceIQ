# Single-pass session replay

## Problem

Startup runs six queued jobs. Four of them read the same capture for different derived data:

- `historical` and `stale-laps` re-detect laps with the bare lap detector (`reprocess.ts`). The lap writes in
  `lap-reprocessing-queries.ts` set `fuelPerLap`, `tyreWear` and `tyreCompound` to `null`. Race results are not
  touched.
- `reprocessSessionUnlocked` then iterates the capture a second time to build `frameOrdinals`.
- `tyre-compounds` decodes lap telemetry again to restore the compound. Fuel and wear are never restored.
- `race-results` hashes the file and decodes the full telemetry again through `reconcileSessionResult`.
- `lmu-identity` opens LMU captures again for the car and track identity.

Import already derives all of this in one pass: `LiveTelemetryPipeline` produces laps, `setLapMetrics` and the
session identity, and then `reconcileSessionResult` runs.

## Outcome

A session that is stale in any respect is replayed once through the current full pipeline. That one pass produces
every derived output and stamps it current. Below the classification cutoff nothing changes: the cutoff stays a
cutoff.

## Acceptance criteria

- **AC1 One decode.** Replaying a stale session iterates its capture exactly once: one frame scan, counted with
  `countSourceFrameScanned`. Lap matching, metrics, identity and the race result all come from that pass.
- **AC2 Complete output.** After a replay, every lap has `fuelPerLap`, `tyreWear` and `tyreCompound` as the
  pipeline computed them (not `null`). The session has the current detector version and the current
  `RACE_RESULT_PROCESSOR_ID` result, and its car and track identity are resolved (including LMU).
- **AC3 Any staleness means a full replay.** A session is stale when any of these holds: its detector version is
  `NULL` or not current; its race-result processor is not current; a compound-capable game has a lap with
  `tyreCompound IS NULL`. Each case runs the same full replay. Identity is resolved during every replay but is not a
  staleness signal: a capture without identity would otherwise be replayed on every startup, which breaks AC5.
- **AC4 User data survives.** Lap IDs, notes, favorites, tune links and time-attack runs are kept under the current
  in-place and replace rules.
- **AC5 Idempotent.** A second startup selects zero sessions and scans zero frames.
- **AC6 Cutoff and missing capture.** Sessions at or below `classificationMigrationMeta.cutoffSessionId`, or
  recorded in `classificationMigrationRecordings`, are never selected. A missing raw file is counted as
  `missingCapture`. It does not crash startup and does not block the other sessions. Only sessions that have never
  been detected (`lapDetectorVersion IS NULL`) block startup when their capture is missing or fails. A session that
  already has detected laps keeps its previous data, is counted as `unavailable`, and does not block startup.
- **AC7 One queue stage.** `STARTUP_QUEUE` becomes `replay-stale` only. The `historical`, `stale-laps`,
  `lmu-identity`, `race-results`, `stale-race-results` and `tyre-compounds` stages are removed, along with the code
  that only they use.
- **AC8 Manual reprocess.** The existing manual reprocess route uses the same replay and gives the same results.
- **AC9 Live capture.** A session whose capture is recording, finalizing or recovering is deferred, not replayed.

## Edge cases

| Case | Handling | AC |
|---|---|---|
| Replay detects 0 laps but the session has existing laps | Keep the current guard: throw and preserve the laps. | AC4 |
| Identity changes during replay | Use the replace strategy with the new car and track, as today. | AC2, AC4 |
| `.ibt` and MoTeC sources | The same unified replay path; offsets keep their encoding as today. | AC1 |
| Race-result-only staleness | A full replay (user decision). | AC3 |
| Unreadable or corrupt capture | Count it as failed. The session keeps its old data, and the stage reports it as blocked. | AC6 |
| Session with no raw file above the cutoff | Count it as `missingCapture`. | AC6 |
| A `stale-race-results` notification already persisted by an older version | Stop sending it. The client handler becomes dead, so remove it in the same change. | AC7 |

## Approach

1. **Replay core** (`session-capture/reprocess.ts`). Stream the capture once into a `LiveTelemetryPipeline` backed
   by `CapturingDbAdapter` and `NullWsAdapter`, with the packet-rate filter bypassed. In the same loop:
   - tap the packets into a `RaceSourceAccumulator`;
   - record the frame ordinals for lap matching.

   Then commit in this order:
   1. laps, through the existing in-place or replace matching, carrying `capturingDb.lapMetrics`;
   2. the identity;
   3. the race result built from the accumulator;
   4. the version stamp.
2. **Race results** (`race-results/reconcile.ts`). Split `reconcileSessionResult` into a read step (unchanged for
   import and live) and a publish step that takes an already-filled accumulator.
3. **Lap writes** (`db/lap-reprocessing-queries.ts`). Write the supplied metrics instead of `null`.
4. **Stale selection** (`db/session-queries.ts`, `session-capture/reconcile.ts`). Use one predicate built from AC3,
   bounded by the cutoff. Merge the historical pass into it.
5. **Startup** (`runtime/startup-jobs.ts`, `runtime/startup-worker-entry.ts`). One `replay-stale` worker stage.
   Delete `tyre-compound-backfill.ts`, `lmu-session-identity-backfill.ts`, `backfillAllRaceResults`,
   `backfillStaleRaceResults` (if unused elsewhere), the stale-race-results notification and its client handler.
6. **Tests.** Update `stale-session-jobs.test.ts` and the reprocess tests. Add the E2E scenarios below.
7. **Release notes.** Add a `Fixes` entry in `UNRELEASED.md`: fuel and tyre wear are no longer lost after a lap
   re-detection.

## E2E scenarios

Each scenario runs the real startup worker or the real reprocess entry against a temp `DATA_DIR`, using committed
`.riqdump` fixtures.

| ID | Setup | Action | Expected |
|---|---|---|---|
| E1 | A session with an old detector version | Startup | One frame scan; laps, metrics, result and version are current. |
| E2 | A session that is current except for an old race-result processor | Startup | A full replay; lap IDs and notes kept; result is current. |
| E3 | A session with a current version but `tyreCompound NULL` laps | Startup | Replayed; compounds are set. |
| E4 | An LMU session with numeric car and track IDs | Startup | Replayed; identity resolved. |
| E5 | A session below the cutoff with an old version | Startup | Untouched. |
| E6 | A stale session whose raw file is deleted | Startup | `missingCapture=1`; other sessions finish. |
| E7 | Run after E1–E4 | Second startup | Zero sessions selected; zero frames scanned. |
| E8 | A stale session with a live capture recording | Startup | Deferred. |
| E9 | Manual reprocess route | POST | Same output as E1. |

## Verification

- `bun run typecheck`
- The focused test files for reprocess, the startup jobs and race-results reconcile
- `bun run test:e2e --affected`
- `fallow audit`

## Risks

- **Pipeline side effects.** `LiveTelemetryPipeline` has side effects during replay: dev state, history seeding and
  capture splits. Use `prepareOnly`, `skipHistorySeeding`, `skipDevState`, `enqueueSessionCaptureSplits: false`,
  and assert that no extra sessions are written.
- **Metric drift.** Metrics computed by the pipeline may differ from the stored values on sessions that were never
  stale. That is expected: only stale sessions are replayed.
