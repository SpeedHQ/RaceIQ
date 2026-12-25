# Home dashboards contract

Plans: [UI](home-dashboards-ui-plan.md), [backend](home-dashboards-backend-plan.md). Integration owner: coordinator. Visual source of truth: [all-games home, Debrief tab](../mockups/home-dashboard.html) and [per-game home](../mockups/home-dashboard-per-game.html). The mockups' left nav and top tab strip are not part of the design; the app shell stays unchanged.

## GET /api/dashboard

Request is unchanged: `from`, `to`, optional `X-Game-Id`. Types live in `packages/shared/racing/sessions/dashboard.ts`. Additions:

| Field | Meaning |
|---|---|
| `totals.distanceMeters` | Track length times laps over the same laps as `totals.laps`, for tracks of known length. `null` when no lap has a known length. |
| `totals.newPersonalBests` | Track, car and game combinations whose best valid lap in the period beats every earlier owned valid lap of that combination. A first-ever valid lap counts. |
| `recentSessions[].laps` | Timed laps of the session in driving order, `{ seconds, isValid }`; drawn as the lap bars of a recent row. A free-roam run holds only its own lap. Also on `latestSession`. |
| `recentSessions[].finishingPosition` | Confirmed finishing position of a race session, otherwise `null`. |
| `recentSessions[].isPersonalBest` | `true` when the session's best valid pace lap is the driver's current all-time best for the same game, track (or free-roam route) and car, whatever the period. On a tie only the earlier session holds it, or the earlier run within one free-roam visit. `false` without a valid pace lap or a known track and car. Also on `latestSession`. |
| `latestSession` | Newest owned session of the scope, **ignoring the period**. `latestRecapSessionId` equals its `id`. |
| `activity` | Exactly 112 UTC days, oldest first, ending on the UTC day containing the instant just before `to`. Independent of `from`. |
| `game` | `null` without `X-Game-Id`. Otherwise `personalBests` (all time, up to five tracks, most driven first) and `cars` (in the period, up to three, most driven first). |

`name` fields are resolved in the route handler, like the existing recent-session names, and are `null` when unknown. Free-roam routes carry `route` and are separate entries, as in the existing distribution.

## Sector gaps

Derived in the client from `/recap`; no extra request. For each sector, the gap is the best lap's time minus the driver's fastest time there on the same track, car and game (`min(sessionBestSec, allTimeBestSec)`). Sectors keep lap order and use the status colours of the track map. Unavailable when the recap has no sectors, when the best lap has no full sector times, or when there is only one valid lap and no earlier session to compare. Never estimate.

## Acceptance

- H1 All-games home matches the Debrief mockup at 1600, 1280 and 390 px viewports when fed the mockup's numbers, apart from the app shell.
- H2 Per-game home matches the per-game mockup under the same conditions, for every game.
- H3 Every number comes from the API. Missing data renders a dash or an empty state, never a stand-in value.
- H4 Latest activity, personal bests and the activity calendar do not change with the period. A period without laps on a per-game home shows the empty panel with a button to the week.
- H5 Totals, new PBs, current-PB flags, positions, activity, car totals and sector gaps are correct against a hand-computed database fixture, including invalid laps, sessions of other drivers and free-roam runs.
- H6 The left nav is byte-for-byte unchanged.

## End-to-end evidence

- E1 (H1, H2): real app routes with the dashboard responses replaced by the mockups' numbers, captured and compared with the mockups.
- E2 (H3, H4): seeded database, real server, real routes: `/` and each game home, every period, no console errors.
- E3 (H5): `apps/backend/test/integration/db/dashboard-queries.test.ts` plus `apps/client/test/unit/dashboard-insights.test.ts` for sector gaps.
- E4 (H6): `git diff` shows no change to app shell or nav files.
