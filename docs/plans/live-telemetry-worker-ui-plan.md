# Live telemetry worker: UI plan

Contract: [live-telemetry-worker-contract.md](live-telemetry-worker-contract.md). Backend: [plan](live-telemetry-worker-backend-plan.md). ADR: [0025](../adr/0025-live-telemetry-worker.md).

## Scope

`apps/client/src/hooks/`: `useWebSocket.ts` and a live-socket helper. No visual change and no new copy.

## Tasks

1. Connect to the advertised live socket on `http:` pages and report `attached` on `/ws`.
2. Feed its messages through the existing telemetry handling, including the overlay's newest-frame-only path.
3. Report detached and retry with backoff when it closes; keep showing `/ws` telemetry meanwhile.
4. Drop repeated or older frames of the same stream.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| HTTPS page or blocked port | Stay on `/ws` | AC1, AC7 |
| Worker restarts on another port | Follow the new advertisement | AC3 |
| `/ws` closes | Close the live socket and clear telemetry as today | AC3 |

## Verification

Helper tests against a real WebSocket server; E1 and E3 of the contract use the same client rules.
