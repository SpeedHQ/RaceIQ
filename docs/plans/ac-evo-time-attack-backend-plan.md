# AC EVO free-roam Time Attack: backend implementation plan

Contract: [ac-evo-time-attack-contract.md](ac-evo-time-attack-contract.md). UI counterpart: [ac-evo-time-attack-ui-plan.md](ac-evo-time-attack-ui-plan.md).

## Scope and ownership

- **Extractions repo** (`SpeedHQ/extractions`): `freeRoamRoutes(read, folder, prefix)` exports `free-roam/eifel.time-attacks.json` (`ta_*`) and `free-roam/eifel.sprint-races.json` (`sr_*`, gates `ch_start`/`ch_<n>`/`ch_finish`).
- **Route endpoints**: `packages/tracks-catalogue/server/time-attack-routes.ts` serves both kinds via `getAcEvoFreeRoamRoutes(map, kind)`; only Time Attack routes carry recorded runs.
- **Route data and matching**: `packages/game-ac-evo-metadata/src/racing/free-roam/time-attacks.ts` loads the asset and owns `matchTimeAttackRun(routes, path)` (route by spawn, splits by closest approach, reset detection). Pure; unit-tested.
- **Parser**: `packages/game-ac-evo/src/parser.ts` exposes the native phase string as `acc.acEvo.sessionPhase` (`packages/shared/telemetry/kunos.ts`); regenerate the telemetry catalog.
- **Lap engine**: `packages/telemetry-core/src/processor/kunos-engine.ts` gains an `openRouteFinished(packet)` option; `packages/game-kunos/src/lap-detector.ts` exposes it and an `onLapPersisted` hook; `packages/game-ac-evo/src/lap-detector.ts` treats free roam as an open route, finishes on `Waiting_For_PitBox`, and records the run.
- **Ingest**: `packages/game-ac-evo/src/shared-memory.ts` free-roam branch feeds `Session` and `Waiting_For_PitBox` frames to the normal parse/process path and everything else to `publishLiveFrame`. Keep peer-owned `withKunosRawDumpTap` and the live-only path intact.
- **Storage**: `packages/db/schema.ts`, migration v87 in `packages/db/migrations.ts`, `packages/db/time-attack-queries.ts`; `DbAdapter.insertTimeAttackRun` (optional) implemented by `RealDbAdapter` and `CapturingDbAdapter`.
- **API**: `packages/tracks-catalogue/server/time-attack-routes.ts`, mounted with the other tracks-catalogue routes.

## Tasks and acceptance mapping

|Task|Covers|
|---|---|
|B1 Route asset + loader, `key`/`timeAttacks` on `AC_EVO_FREE_ROAM_MAPS`.|TA-2, TA-8|
|B2 `matchTimeAttackRun`: spawn ≤ 30 m, splits per contract.|TA-5|
|B3 `sessionPhase` channel; catalog regenerated.|TA-5, TA-6|
|B4 Engine finish hook; restart handled by the existing timer-reset path (`car reset`).|TA-5, TA-6|
|B5 Ingest gating by phase.|TA-6|
|B6 Migration v87, queries, adapter method; insert for every finished run with a matched route, valid or not.|TA-5, TA-7|
|B7 Two read endpoints with the contract's shapes and errors.|TA-2, TA-3, TA-4|
|B8 Route `leftEdge`/`rightEdge` from the extractions repo; served on the route detail and, with `routeId`, on `/api/track-boundaries`.|TA-12, TA-13|

## Edge handling

|Case|Handling|
|---|---|
|Restart mid-run|Phase leaves `Session` without finishing; next `Session` frame's timer reset closes the attempt as an invalid `car reset` lap.|
|Pause|Paused frames keep phase `Session` and a frozen timer; the lap's time is the frozen timer at finish, so pause time never counts.|
|Car reset (~55 m jump)|Engine keeps the run (timer continues); the AC EVO lap detector's car-reset check saves the lap invalid (`car reset`); the run row stays, never the route's best.|
|First frame outside every spawn|Lap saved, no run row; logged once.|
|Checkpoint never approached|Split `null`.|
|Leaving free roam mid-run|Existing session finalization flushes the incomplete lap as incomplete; no run row.|
|Unknown map/route on the API|404 with the contract error body.|

## Verification

- Unit: `packages/game-ac-evo-metadata/test/time-attacks.test.ts` (matching, splits, no match); engine hook in `packages/telemetry-core` tests.
- Integration: `apps/backend/test/integration/runtime/ac-evo-time-attack.test.ts` replays a committed, compact slice of the real capture (start of the finished run through `Ended`, every Nth frame, plus a restarted attempt) through `AcEvoSharedMemoryReader` and the real database; asserts the aborted attempt and the finished run (123.545 s, one car reset) are both invalid `car reset` laps, one `time_attack_runs` row on `ta_meuspath_nurburg_uphill` with 11 splits for the finished run only, `runCount: 1` with `best: null`, both API responses, and cascade on lap delete. The peer test `ac-evo-free-roam.test.ts` stays green.
- `bun run typecheck`, `bun run telemetry:catalog:check`.
