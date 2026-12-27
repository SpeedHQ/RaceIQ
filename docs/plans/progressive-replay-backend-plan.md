# Progressive replay loading: server plan

Status: approved. Contract: [progressive replay loading](progressive-replay-contract.md). UI: [UI plan](progressive-replay-ui-plan.md).

## Scope

`packages/lap-replay/server/`, `packages/lap-replay-contracts/`, job types in `packages/worker-pool/config.ts`, and the lap-range reader in `packages/backend-core/db/`. The recording format does not change and there is no migration.

## Tasks

1. **B1 Prove parity first.** Decode real laps of every game part by part and compare them with the whole-lap replay (P1). The risk is state carried between frames: channel freshness, `lapPolicy.replayPackets` and the raw capture identity. A game that cannot match keeps one part. Stop and report if F1, iRacing or LMU cannot match.
2. **B2 Prepare on the server.** Move the lap clock, tick merging, run and distance steps of `prepareSpectateLap` into `packages/lap-replay/shared/prepare-samples.ts`, run it in the part job and write the part format. After both sides are done, `prepareSpectateLap` uses the same module, so there is one implementation. Steps that look at neighbouring frames need the end of the previous part.
3. **B3 Parts list.** Build `replay-parts` from the slice index. Join neighbouring slices so that a part has enough frames to be worth a request.
4. **B4 Part and summary jobs.** One worker job per request, above background work. The summary reads the cached lap when there is one.
5. **B5 Cold start.** Measured F1 load is 1.4 s cold and 0.75 s warm. Find out how much is worker start and warm a worker when a session page opens, if that helps.
6. **B6 LMU.** Decoding is 1.2 s of its 1.8 s. Check that player-lap parts avoid most of it, because LMU slices do not contain opponents.

## Verification

- Parity for every game against real recordings (P1), including laps without slices, a damaged index and a clock that runs backwards.
- `409 REPLAY_CHANGED` after compression and repair.
- Load-time benchmark per game, before and after, cold and warm (P2, P3).
- Scenarios S1 to S7 with the real server.
