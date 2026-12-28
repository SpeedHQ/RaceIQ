# Gap trend: UI plan

Contract: [gap-trend-contract.md](gap-trend-contract.md) · Backend: [gap-trend-backend-plan.md](gap-trend-backend-plan.md)

## Scope

Owned files:

- `apps/client/src/lib/overlay-widgets/relative.ts`: `RelativeRow` gains `trend?: LiveGapTrendNeighbour`; the nearest ahead / behind row takes `frame.context.gapTrend.ahead/behind` when the identity matches (`carId === row index` for identity games; role row for AC Evo). No client-side slope computation.
- `apps/client/src/components/streaming/widgets/RelativeWidget.tsx`: trend marker per row: ▲/▼ arrow plus `0.3 s/lap`. Colour: player gaining (ahead closing, behind opening) uses the success token; player losing uses the warning token; `stable` shows a neutral dash; `direction: null` shows nothing.
- `apps/client/src/components/streaming/overlay-sample.ts` and `apps/client/src/stories/fakeData.ts`: sample `gapTrend` so the editor preview and stories show the marker.
- `apps/client/messages/*.json`: `overlays_relative_trend_gaining`, `overlays_relative_trend_losing`, `overlays_relative_trend_per_lap` (for the accessible label and value). English is written by the main session; other locales via one translator subagent.
- Tests: `apps/client/test/overlay-widgets/relative.test.ts`; `apps/e2e/tests/seeded/live/overlay-widgets.spec.ts`.

Out of scope: the radar widget, the live dashboard, layout sizes, new widget ids.

Depends only on `packages/shared/telemetry/live/gap-trend.ts` (backend task 1). It can be built against contract-shaped fixtures in parallel with the backend.

## Acceptance criteria

| ID | Criterion | Contract |
|---|---|---|
| U1 | The ahead/behind row shows an arrow and value that match `context.gapTrend` for that side. | C1, C2 |
| U2 | Colour encodes the player's outcome, not the raw sign (ahead closing = gaining; behind closing = losing). | C2 |
| U3 | `gapTrend` absent, `null`, or a side `null`/`direction: null` → the row renders exactly as today. | C3, C4 |
| U4 | A trend whose `carId` does not match the displayed row is not shown on that row. | C4 |
| U5 | The marker has an accessible label in the active locale. | — |

## E2E scenarios

Shared by both plans; the main session owns execution. Real backend replaying committed recordings (`RECORDING_BY_GAME`, `REPLAY_QUERY` in `overlay-widgets.spec.ts`; extend the replay to ≥ 14 s of packets if needed).

| ID | Setup | Action | Expected | Covers |
|---|---|---|---|---|
| E1 | `/overlay?widget=relative`, ACC race recording with a neighbour | Replay | Within 12 s a trend marker with an accessible label appears on the ahead or behind row | C1, U1, U5, B2 |
| E2 | Same page, iRacing recording | Replay | Same as E1 | C1, B1 |
| E3 | Same page, FM 2023 recording | Replay | No trend marker; widget text unchanged from today | C3, U3, B4 |
| E4 | Overtake (R1), identity mismatch (U4), colour mapping (U2) | Not reproducible deterministically from recordings → `relative.test.ts` with contract fixtures plus backend tracker tests | as U2/U4/B3 | C4 |

If a committed recording has no neighbour gaps long enough to fill the window, report it and use the closest available game; do not fake frames in the E2E.

## Verification

- `bun test apps/client/test/overlay-widgets/relative.test.ts`
- `bun run test:e2e` limited to `overlay-widgets.spec.ts` scenarios E1–E3.
- Visual check of the Relative overlay in the browser, with and without a trend.
- `bun run typecheck`, `cd apps/client && bun run lint`.
