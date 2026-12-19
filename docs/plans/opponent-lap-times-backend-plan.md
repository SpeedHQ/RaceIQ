# Opponent lap times — backend plan

Contract: [opponent-lap-times-contract.md](opponent-lap-times-contract.md) · UI: [opponent-lap-times-ui-plan.md](opponent-lap-times-ui-plan.md)

## Scope

- Owns: `packages/shared/telemetry/live/gap-trend.ts` (types), `packages/live-engineer-core/src/**`
  (gap-trend tracker, AC Evo derived timing, race-event detector, catalog), per-game normalizers only
  where a native per-car field is not yet surfaced to the semantic frame (`packages/game-*/src`,
  `packages/telemetry-core/src/**`), backend tests, `UNRELEASED.md`.
- Excludes: client UI, Paraglide messages, DB schema (no persistence).

## Tasks

- B1: Add contract types; set new fields `null` everywhere first (keeps typecheck green).
- B2: Native lap pace per game (F1, iRacing, ACC broadcast, LMU, AMS2 if available): map per-car
  last/best/valid/class from the resolved semantic frame into `pace`, `playerPace`, `fastestLap`.
- B3: AC Evo derived timing: per-slot crossing detector using the existing centerline projection in
  `ac-evo-gap-source.ts`; interpolate crossing time between frames; discard per E2–E5.
- B4: Fastest-lap scope (E7) and invalid-lap handling (E6).
- B5: `lap-pace-neighbour` race event + engineer wording; regenerate `bun run race-engineer:catalog`.
- B6: Release note (Features).

## Acceptance

- BA1 (IA1, E6, E7, E9, E10), BA2 (IA2, E2–E5), BA3 (IA3, E1), BA4 (IA5) — tests through the live
  pipeline / replay entry points under each game's `test/e2e/` or `apps/backend/test/e2e/`, plus focused
  unit tests for the AC Evo crossing detector.
