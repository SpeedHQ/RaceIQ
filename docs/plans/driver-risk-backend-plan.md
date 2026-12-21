# Driver risk levels: backend plan

Contract: [driver-risk-contract.md](driver-risk-contract.md).

## Scope

`packages/live-engineer-core/src/`: `ac-evo-gap-source.ts`, `gap-trend.ts`, `race-events/detectors/opponents.ts`, `race-events/types.ts`, `live-engineer-renderer.ts`, `callout-locales/*`, plus their tests. Not UI.

## Tasks

1. AC Evo source exposes every car with an incident or cut (not only threshold crossings); gap-trend fills `riskyCars` with `level`, and `riskTracked` (true only when the AC Evo source is active).
2. Risky-driver handler and gap-call risk context use `isCalloutRiskLevel`; payload adds `riskLevel`. Gap-call risk context only applies within 5 seconds.
3. Renderer and locales: colour-only wording (orange for medium, red for high) for gap-call context and standalone warning, all 7 locales.

## Acceptance

RISK-1..4 backend side: unit tests for `riskLevelFor` boundaries, `riskyCars`/`riskTracked` from the AC Evo source, callouts silent at `low`, medium vs high wording.
