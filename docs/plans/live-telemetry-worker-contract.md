# Live telemetry worker: contract

Plans: [backend](live-telemetry-worker-backend-plan.md), [UI](live-telemetry-worker-ui-plan.md). Decision: [ADR 0025](../adr/0025-live-telemetry-worker.md). Issue: [#679](https://github.com/SpeedHQ/RaceIQ/issues/679).

## Problem

Anything that blocks the backend main thread freezes the live overlay and stops the reader from sampling the game.

## Boundary

The live worker owns reading, parsing, lap detection, strategy tracking, recording control, frame projection and a live socket. Main owns the API, `/ws`, SQLite write admission, maintenance and AI. Main also decides what the worker reads: it sends the running games and the UDP address, and sends them again to a restarted worker.

## Live socket

- Advertised on `/ws` as `{ "type": "live-socket", "port": 53122 }` when a client connects while the worker has telemetry (a shared-memory game runs, or a UDP game sent packets in the last two minutes), and to every client whenever that changes. `port` is `null` otherwise.
- URL: `ws://<same host as /ws>:<port>/ws`. The worker applies the `/ws` Host, Origin and cross-site rules against main's address, so the same callers are accepted and rejected.
- Server to client only: `telemetry-schema`, `telemetry-frame` and `telemetry-idle`, with their existing shapes. On connect the latest schema, then the latest frame, are sent. Client messages are ignored.

## `/ws` relay

- Main relays the worker's schema, frames and idle messages on `/ws` so clients that cannot reach the live socket keep working. Relay frames may be late or skipped while main is blocked.
- A client attached to the live socket sends `{ "type": "live-socket", "attached": true }` on `/ws`. Main then stops relaying worker telemetry to that client. `attached: false`, or closing `/ws`, restores it; main immediately resends the latest schema and frame.
- All other messages, including telemetry replayed on main, stay on `/ws` for every client.

## Ordering

- Frames on one connection never go back in time. During a handover between the two sockets a client drops a frame whose `receivedAtMs` is earlier than that of the frame it already shows.
- While a database write or finalization is waiting, the worker publishes frames built from the newest source frame. Their `context` (sectors, pit, markers) repeats the last computed values. Queued source frames are then processed in order without being shown again.

## Persistence

- Laps of a session are saved in completion order. A failed save is retried before the next lap of that session is saved. After the last retry fails, `recording-failed` is sent for the session.
- If the source queue overflows, `recording-failed` is sent once and the live display continues.
- When a game quits or another starts, its session closes before the next game is read.
- If the worker crashes, the unfinished lap is lost, saved laps and their recording are kept, and a restarted worker opens a new session.

## Rollout

All live games: Assetto Corsa Competizione, Assetto Corsa Evo, iRacing, Le Mans Ultimate and Automobilista 2 from shared memory, Forza Motorsport and F1 25 over UDP. `RACEIQ_LIVE_WORKER=0` keeps them on the main thread. Dump and raw recording modes always use the main thread, and so do E2E servers unless `RACEIQ_LIVE_WORKER=1`.

## Acceptance criteria

- AC1: Blocking main for 500 ms causes no gap over 100 ms between frames at a connected client.
- AC2: Laps, sector times, validity and recordings match the main-thread path for the same capture.
- AC3: If the worker crashes, it restarts, the overlay recovers, and the error is logged.
- AC4: A slow or failed lap save never loses, duplicates or reorders a lap; a permanent failure is reported.
- AC5: Quitting or changing session mid-lap closes the recording correctly.
- AC6: Frames queued during a stall are processed in order. If the queue overflows, the recording is reported as failed.
- AC7: It works in the compiled Windows app, and the live socket enforces the `/ws` access rules.
- AC8: Changing the UDP port, a port in use, damaged packets and Forza pit stops behave as on the main-thread path.
- AC9: ACC broadcast data, iRacing IBT capture and LMU opponents work as on the main-thread path.

## End-to-end scenarios

Owner: backend plan. Real server, worker, SQLite and WebSocket client; each game replays a recording: memory pages through its reader, or UDP datagrams to the bound port.

| Id | Scenario | Expected | Criteria |
|---|---|---|---|
| E1 | Block main for 500 ms, during driving and at session start | No frame gap over 100 ms; frames never go back; every source frame recorded in order | AC1, AC6 |
| E2 | Replay one capture through both paths | Same laps, sectors, validity and recorded frames | AC2 |
| E3 | Kill the worker mid-lap | Error logged, worker restarts, client gets frames again, new session recorded | AC3 |
| E4 | Delay, then fail, a lap save | Order kept, one row per lap; permanent failure reported | AC4 |
| E5 | Stop, and separately change session, mid-lap | Recordings closed and readable | AC5 |
| E6 | Overflow the queue | `recording-failed` sent once; frames continue | AC6 |
| E7 | Compiled build runs E1; cross-origin connection to the live socket | Same timing; connection rejected | AC1, AC7 |
| E8 | Restart the listener on a new port, on a port in use, and send damaged packets and a Forza pit stop | New port receives, error reported, later packets processed, one session | AC8 |
| E9 | Send ACC broadcast data, turn iRacing disk logging on, record LMU opponents | Main shows and indexes them | AC9 |
