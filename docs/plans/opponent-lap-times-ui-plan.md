# Opponent lap times — UI plan

Contract: [opponent-lap-times-contract.md](opponent-lap-times-contract.md) · Backend: [opponent-lap-times-backend-plan.md](opponent-lap-times-backend-plan.md)

## Scope

- Owns: a "Lap pace" panel on the live telemetry dashboard (`apps/client/src/**`), `en.json` strings,
  story/fixtures in `apps/client/src/stories/fakeData.ts`, Playwright spec under `apps/e2e/`.
- Excludes: backend, overlays package, non-`en` locales (translated separately).

## Tasks

- U1: Read `context.gapTrend` from the existing telemetry store; render rows: Ahead, You, Behind
  (last, best, delta colored faster/slower) and Fastest lap (time, holder or "You", class/overall label).
- U2: "Timed by RaceIQ" badge when `source === "derived"`.
- U3: Hide panel when `playerPace`, both `pace`, and `fastestLap` are null (E1); show "—" for null cells (E8).
- U4: Reuse existing shadcn/dashboard card components and lap-time formatter.

## Acceptance

- UA1 (IA4): Playwright with a contract-conforming frame shows correct values, derived badge, hidden state.
