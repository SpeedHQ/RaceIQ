# Race time left — UI plan

Contract: [race time left](race-time-left-contract.md). Acceptance A1, A3, A4 (display), A5 (display); scenario E3.

## Scope

Owned: `packages/frontend-pure/src/live-telemetry-view.ts`, live dashboard components under `apps/client/src/components/` (shared timing readout used by all live dashboards), `packages/race-strategy/ui/PitEstimate.tsx`, `PitEstimateHeader.tsx`, `LiveRacePlanPanel.tsx`, `packages/race-strategy/ui/live-messages.ts`, `apps/client/messages/*.json`, related stories/fakeData.
Not owned: backend files in the backend plan. Develop against contract-shaped fixtures; no fake production fallbacks.

## Tasks

1. `timing.timeLeftS` in the live telemetry view (contract normalization).
2. "Time left" readout on every live dashboard, hidden when undefined.
3. Pit estimate: laps to go (with time/laps source), fuel to finish, fuel to add, "No stop needed".
4. Live plan panel: live finish lap for timed plans.
5. English strings plus all locales (translation via subagent rule).

## Verification

Coordinator runs E3 in a browser (desktop + 390 px), `bun run typecheck`, `bun run lint`.
