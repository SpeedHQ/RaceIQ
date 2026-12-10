# Track laps pace: UI plan

Contract: [track laps pace and tyre filter](track-laps-pace-contract.md). Backend counterpart: [backend plan](track-laps-pace-backend-plan.md).

## Scope

Redesign the **Laps** tab of the track page in `packages/tracks-catalogue/ui/track/`. The Community tab, compare, delete, replay and the other track tabs keep their behaviour.

## Owned files

- `detail/pace-stats.ts`: pure session and trend maths.
- `detail/PacePanel.tsx`: replaces `detail/LapStatsPanel.tsx`.
- `detail/LapManagement.tsx`, `TrackDetail.tsx`, `detail/helpers.ts`.
- `packages/tracks-catalogue/contracts/laps.ts`, `contracts/host.ts`.
- `apps/client/messages/*.json`.

The UI can be built against fixture laps that include `tyreCompound`; the shipped page reads the real response only.

## Tasks

1. `buildPaceStats`: valid pace laps, last 100 by lap id, grouped by session in recording order; per session best, median, quartiles, sector bests, theoretical best.
2. `PacePanel`: headline stats, pace chart over the recent laps, theoretical best panel, trend tiles.
3. `LapManagement`: stats above one flat full-width table; **Gap to best**; race/qualifying toggle and tyre filter in the filter row.
4. `TrackDetail`: tyre and race/qualifying filter state applied to the one filtered lap list.
5. Messages in every locale.

## Acceptance criteria

- U1: stats, chart, tiles and table all read the same filtered laps (cars, division, race/qualifying, tyres). Stats use the last 100 valid pace laps after filtering.
- U2: the chart plots each of the last 100 valid pace laps in recording order, with the running best and a rolling 10-lap median; the x-axis is lap count, not date.
- U3: the theoretical best panel shows the total, the gap to the best lap, and the date and lap number of each best sector. It is absent when no lap has a full set of sector times.
- U4: each trend tile shows the latest session value, the change from the previous session, and a sparkline. With one session it shows the value only.
- U5: the table is one flat list of every lap with car and date columns; laps are not grouped by session.
- U6: select, compare with two ready laps, bulk delete, replay and processing status work as before; game-specific columns are unchanged.
- U7 (IC4): the **Tyres** filter appears only with two or more tyre options and narrows table and stats.

## Edge cases

| Case | Handling | Criteria |
| --- | --- | --- |
| No laps match the filters | Existing empty states in table and stats | U1 |
| One session | Tiles omit change and sparkline | U4 |
| No sector times, or sector count other than three | No theoretical panel or sector spread panel | U3, U4 |
| Lap slower than the 95th percentile | Left off the chart so it does not flatten the field; P95 line marks the cut | U2 |
| Invalid or non-pace laps | Listed in the table, excluded from stats and from best highlighting | U1 |
| All laps have `tyreCompound: null`, or the field is missing | No tyre filter | U7 |
| Narrow container | Existing Stats / Laps carousel; stats stack in one column | U6 |

## Verification

Extends `packages/tracks-catalogue/test/e2e/tracks.spec.ts` (seeded server, real page). Scenarios E1 to E4 replace the body of the real `all-laps` response with fixed laps so the expected numbers are known; E5 and the existing specs use the real response.

| Scenario | Setup | Action | Expected | Covers |
| --- | --- | --- | --- | --- |
| E1 | Three sessions, two cars, sector times, two compounds | Open Laps | Best, theoretical best (with sector bests), median, session count, sector median and loss, and one chart point per pace lap show the fixture values; no sector-best tiles | U1, U2, U3, U4 |
| E2 | Same | Pick one car, then one tyre | Lap count, best lap and session count change to the filtered values in stats and table | U1, U7 |
| E3 | Same | Open Laps | One flat table; first row is the fastest lap; car column present | U5 |
| E4 | One session, no sector times, no compounds | Open Laps | No theoretical panel, no tyre filter, tiles without change | U3, U4, U7 |
| E5 | Seeded F1 25 and ACC tracks | Request `all-laps` until settled | Every lap has a `tyreCompound` key; compound-bearing games return a non-null value | IC1, IC2 |
| Existing | Seeded games | Readiness refresh, compare, delete specs | Still pass | U6 |

Also: `packages/tracks-catalogue/test/unit/pace-stats.test.ts` for the maths edge cases, `bun run typecheck`, `bun run lint`, `bun run i18n:check-keys`, and desktop plus narrow screenshots of the real page.
