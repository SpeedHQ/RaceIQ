# AC EVO free-roam Time Attack: UI implementation plan

Contract: [ac-evo-time-attack-contract.md](ac-evo-time-attack-contract.md). Backend counterpart: [ac-evo-time-attack-backend-plan.md](ac-evo-time-attack-backend-plan.md).

## Scope and ownership

- `packages/tracks-catalogue/ui/track/FreeRoamDetail.tsx`: the interactive map only; no route tabs.
- `packages/tracks-catalogue/ui/track/free-roam/FreeRoamRoutes.tsx`: route cards for one `kind` (Time Attack or sprint race), built on `TrackCardVisual`.
- `packages/tracks-catalogue/ui/track/free-roam/FreeRoamRoutePage.tsx`: per-route page shell (header, back, **Info** / **Runs** tabs for Time Attack, Info only for sprint races), laid out like `TrackDetail`.
- `packages/tracks-catalogue/ui/track/free-roam/TimeAttackRouteInfo.tsx`: Info tab — road map (left) with the route `path` and gates, facts panel (right) with length, corner count, legs and segments.
- `packages/tracks-catalogue/ui/track/detail/TrackLaps.tsx`: reusable lap history (pace stats + lap table) shared by the circuit Laps tab and the route Runs tab.
- `packages/tracks-catalogue/ui/track/FreeRoamHero.tsx` and `ui/TrackViewer.tsx`: free-roam card (not full width, **Interactive map** badge, recording count) over the Tracks page, as the `tracks._list.tsx` layout; the Circuits / Time Attack / Sprints tabs are its child routes (`tracks._list.index.tsx` → `TrackCircuits`, `tracks._list.time-attack.tsx`, `tracks._list.sprint-race.tsx` → `FreeRoamRouteTab`), so switching tabs re-renders only the content below and the free-roam card stays mounted.
- `packages/tracks-catalogue/ui/track/InlineTrackMap.tsx`: `focus` also accepts a bounding box to fit.
- `apps/client/src/routes/$gameid/tracks.$trackId.time-attack.$routeId.index.tsx`, `…time-attack.$routeId.runs.tsx` and `…sprint-race.$routeId.index.tsx`: file routes for the route Info and Runs pages.
- Data hooks via the tracks-catalogue host and Hono RPC; message keys in all `apps/client/messages/*.json` and the `TracksCatalogueSimpleMessage` union.

## Tasks and observable acceptance

|Task|Covers|
|---|---|
|U1 The free-roam page is the map only; route lists live on the Tracks page.|TA-1|
|U2 Route cards per kind like circuit cards: route outline, name, map, length, best time and car (Time Attack only), recording count (Time Attack only). A card opens the route page. The map key is the lowercase venue name (`Eifel` → `eifel`).|TA-2, TA-3, TA-11|
|U3 Route page (Info tab): header with back and Info/Sprints tabs like `TrackDetail`; map on the left opens zoomed to the route and draws `route.path` as a white line with muted gate badges (start, numbered checkpoints, finish); facts panel on the right with length (km, 2 dp), corner count, a legs table (S→1 … n→F: distance, corners, longest straight) and the corner/straight segments. Hovering a leg or segment highlights it on the map.|TA-3, TA-8, TA-9|
|U4 Runs page (`…/<routeId>/runs`, Time Attack only): renders `TrackLaps` with the route's `laps` — the circuit Laps view with pace statistics, S1–S3 columns from the route sectors, car filter, compare, delete and 25-row incremental loading; no community leaderboard. A row's Replay opens the saved lap. Tabs link the two pages.|TA-3, TA-4|
|U5 Tracks page: free-roam card(s) on top, marked **Interactive map** and counting recordings, open the interactive map; Circuits, Time Attack and Sprints tabs are routes; Time Attack and Sprints each list their own routes of every free-roam map.|TA-10, TA-11|
|U5 Loading, empty and 404 states use existing copy patterns.|TA-2, TA-3|

## Edge cases and E2E mapping

E2E lives in `packages/tracks-catalogue/test/e2e/tracks.spec.ts`. Scenario "AC EVO Eifel time attack history" stubs nothing on the UI side for real-integration runs; it seeds runs through the backend integration fixture (shared with backend plan) and checks:

|Case|Expected|
|---|---|
|Direct link to `/ac-evo/tracks/time-attack`|Time Attack tab open with 11 cards; Eifel map page has no Time Attack tab (TA-1).|
|Route with no runs|"0 recordings", no best time (TA-2).|
|Route with runs|Best time and run count match seeded runs; laps page orders fastest first (TA-3).|
|Unknown route id|Not-found message, back link works (TA-3).|
|Route page|Map left of facts; white `path` polyline with `route.path.length` points; map zoom > 1 on open; muted start/finish; legs rows = checkpoints + 1 and segment rows match the API values (TA-3, TA-8, TA-9).|
|Runs tab / Info tab|Runs page reachable from the route page and back; stubbed runs show the pace statistics and sector columns (TA-3).|
|Tracks page|Card on top on every tab, narrower than the page, "Interactive map" badge, recordings count; Sprints tab lists 6 `sr_*` routes and Time Attack 11 `ta_*` routes, never mixed; card opens the map (TA-10, TA-11).|
|Run click|Lands on the lap replay page (TA-4).|
|Lap deleted|Run disappears after refetch (TA-7).|
|3D view, scene reader unavailable (stubbed 503)|Road edges drawn (`data-free-roam-road-edges="true"`); status ends "Showing the road edges."; `/api/track-boundaries` with `routeId` returns the route's edges and path, `null` without it (TA-12, TA-13).|

Fixture-only development may use contract-shaped `page.route` stubs; the final run must hit the real backend. Current state: `tracks.spec.ts` lists the 11 routes and checks the route page (map, path, gates, legs, segments) un-stubbed against the real backend; the laps-page scenario stubs only the `runs` of one route (helper `stubTimeAttackRuns`, marked STUBBED DATA; the route and its gates come from the real backend). The integration owner replaces that stub with an imported capture.

## Verification and completion dependency

Completion depends on the backend endpoints (B6) and seeded runs (B3/B4). Run `bun run typecheck`, `bun run lint`, `bun run build:browser`, then `bun run test:e2e --project=tracks-catalogue packages/tracks-catalogue/test/e2e/tracks.spec.ts`.
