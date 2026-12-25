# Driver risk levels: contract

Plans: [backend](driver-risk-backend-plan.md), [UI](driver-risk-ui-plan.md). Extends [gap trend contract](gap-trend-contract.md).

## Problem

Risk was binary (risky / not) and only spoken by the Race Engineer. Drivers want a graded level, shown in RaceIQ colours next to nearby cars and on the radar, with callout wording that matches the level.

## Wire shape

`packages/shared/telemetry/live/gap-trend.ts` (source of truth):

- `LIVE_RISK_LEVELS = ["clean", "low", "medium", "high"]`, `LiveRiskLevel`, `LiveFlaggedRiskLevel` (= not `clean`).
- `riskLevelFor({ incidentCount, trackCutCount })`: score = 2 x incidents + cuts. `high` when score >= 5 or incidents >= 3; `medium` when score >= 3; `low` when score >= 1; else `clean`.
- `isCalloutRiskLevel(level)`: true for `medium` and `high` only.
- `LiveRiskyCar.level: LiveFlaggedRiskLevel` (always `riskLevelFor` of its counts).
- `LiveGapTrendData.riskTracked: boolean`: true when the source grades risk (AC Evo today).
- `LiveGapTrendData.riskyCars`: every car with level `low` or above; empty when `riskTracked` is false.

## Semantics

- Level for a car id: `riskyCars` entry level; else `clean` if `riskTracked`; else unknown (render nothing, never `clean`).
- Counts are per session and only grow; reset clears them (level back to `clean`).
- Callouts (gap-call context and standalone risky-driver warning) fire only for `isCalloutRiskLevel`. The event payload carries `riskLevel` (`medium` | `high`) next to the reason; speech names only the risk colour: orange for `medium`, red for `high`. Gap-call risk context requires the neighbour within 5 seconds.
- Colours: `--risk-clean` green, `--risk-low` yellow, `--risk-medium` orange, `--risk-high` red. Radar keeps proximity fill tones; risk is an outline ring.

## Integration acceptance criteria

- RISK-1: AC Evo car with 1 cut shows `low` (yellow) in the relative widget and radar; no callout.
- RISK-2: 2 incidents or 3 cuts → `medium` (orange); callouts say orange risk.
- RISK-3: 3 incidents or score >= 5 → `high` (red); callouts say red risk.
- RISK-4: Game without risk data (`riskTracked: false`) shows no risk marker anywhere.
- RISK-5: Tracked car with no incidents/cuts shows `clean` (green) in the relative widget.
