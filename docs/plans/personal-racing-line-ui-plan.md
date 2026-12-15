# Personal racing line: UI plan


Status: implemented and verified.
Contract: [personal racing line](personal-racing-line-contract.md). Backend counterpart: [backend plan](personal-racing-line-backend-plan.md).

## Scope

- In scope:
  - The **Analyse** workspace shows the personal line on the track map, a target speed trace in the telemetry chart, and a corner table for the open lap.
  - A grip envelope chart in the same workspace, so drivers see which speeds they have not pushed to the limit.
  - ACC, AC Evo and FM only, as the backend decides through statuses.
- Out of scope:
  - The live dashboard and HUD.
  - The Compare page.
  - The cars catalogue.
  - Any other game.

## Owned files

The per-lap page is the lap replay (`/$gameid/sessions/$sessionId/replay/$lapId` → `SingleReplaySession` → `SpectateView`); the `apps/client/src/components/analyse/Analyse*Panel` components are not on that route.

- `packages/lap-replay/contracts/host.ts` and `apps/client/src/features/lap-replay-host.tsx`: `usePersonalRacingLine(gameId, trackId, carId)` and `useLapRacingLine(gameId, lapId)` on `ReplayHost`, implemented in `apps/client/src/hooks/racing-line.ts`.
  - Hono RPC `client` from `@/lib/rpc.ts`, `X-Game-Id` header.
  - Polling on `computing` with `retryAfterMs`.
- `packages/lap-replay/ui/SpectateScene.tsx`, `SpectateSceneRuntime.ts` and the scene worker files: `spectate-personal-line` toolbar toggle, phase-coloured line, brake markers and excursion stretches.
- `packages/lap-replay/ui/SpectateTelemetryPanel.tsx`: target speed series on the speed row.
- `packages/lap-replay/ui/racing-line/` (new): `RacingLinePanel` with corner targets and grip envelope tabs; registered as `replay-racing-line-panel` in `SpectateView.tsx`.
- `packages/lap-replay-contracts/src/messages.ts` and `apps/client/messages/*.json`: every supported locale.
- Storybook stories in `apps/client/src/stories/racing-line/`, using contract-shaped fixtures.

## Tasks

1. **Queries.**
   - Types come from the backend contract schemas through `AppType`; no hand-written duplicates.
   - `computing` polls; `ready`, `insufficient-data` and `unavailable` stop polling.
2. **Track map overlay "Your optimal line".**
   - Draw `line.points` coloured by `phase`: brake, corner, throttle, full. Red brake markers sit at each `corners[].brakeAt` and green full-throttle markers at each `corners[].fullThrottleAt`, both ringed in white.
   - One callout banner, on the next marker ahead of the car: heading `BRAKE ZONE n · distance` or `THROTTLE ZONE n · distance`; value entry → apex speed (brake) or apex speed (throttle); detail the lap's brake or throttle offset and `timeDelta` from the lap comparison.
   - Shown only when the line is `ready`; the menu entry is disabled with a reason otherwise.
   - The bundled `racingLine` overlay stays separate, and both can be on at once.
3. **Target speed trace.**
   - Plot `line.speed` against the lap's projected `distance`, so it aligns with the driven speed at the same point on track.
   - Uses the user's speed unit and is hidden when not `ready`.
4. **Corner table.**
   - One row per corner. Name from the curated segment label for `segmentKey`; otherwise "Corner N".
   - Columns: target and yours for brake point, minimum speed and full throttle, plus deltas.
   - Delta colour follows the sign meaning, not the raw sign: braking earlier and lower minimum speed are time lost.
   - `null` shows "—" with a tooltip: no brake, or no full throttle in this corner.
   - Clicking a row scrubs the timeline to that corner's apex.
5. **Grip envelope chart.**
   - Lateral, braking and drive in g against speed. Saturated bins are solid; demonstrated bins are hatched, labelled "not at the limit yet".
   - For `insufficient-data`, show the fitted envelope with the reason and what to do: e.g. "Brake harder: no braking at the limit yet".
5a. **Track excursions.**
   - Mark `excursions[]` on the track map as a segment of the driven line, styled by `maxWheelsOut`.
   - The corner table shows a "Wheels off" badge when `wheelsOut` ≥ 2, with the tooltip "Off-track frames are excluded from your grip envelope".
6. **States.**
   - `computing`: inline skeleton with "Generating your line".
   - `insufficient-data`: reason text plus the envelope.
   - `unavailable`: one-line reason. "Not available for this game yet" for unsupported games; the panels collapse.
   - The panels never block the rest of Analyse.
7. **Copy.** All strings are Paraglide messages in every locale. One `UNRELEASED.md` Features bullet is shared with the backend plan.

## Edge cases

| Case | Handling | Criteria |
| --- | --- | --- |
| Line still computing when the lap opens | Poll, then render without a reload | U5 |
| Unsupported game (F1, iRacing, …) | Collapsed panels, overlay entry absent | U6 |
| Lap is not a basis lap (slow or invalid) | Comparison still renders against the key's line | U3 |
| Corner without curated segment | "Corner N" | U3 |
| `null` delta | "—" plus tooltip | U3 |
| Imperial units | Speeds in mph, distances in ft | U4 |
| Very long track (Nordschleife) | Overlay path drawn at the map's zoom-dependent decimation | U1 |
| Narrow viewport | Corner table scrolls horizontally inside its panel | U3 |

## Acceptance criteria

- U1 (IC5): with the overlay on, the personal line draws inside the track boundaries and is coloured by phase, with one brake and one full-throttle marker per corner and a callout on the next marker.
- U2 (IC5): the target speed trace and the driven speed agree in distance: the minimum of each lines up within one corner window at every corner.
- U3 (IC2): the corner table shows one row per corner with the documented sign colours and "—" for `null`.
- U4: the grip chart distinguishes saturated and demonstrated bins, and honours the unit setting.
- U4a: the Car profile tab lists every `generator` value from the contract (peak limit per axis with its speed, top speed, laps, frames, margin, spacing), overlays `generator.limits` on the grip chart and tabulates them by speed; each corner row shows its `apexLateral` and `entryBraking` in g.
- U5 (IC4): a `computing` response turns into the line without a reload.
- U6 (IC3): unsupported games and `insufficient-data` show their reason, and the rest of Analyse is unaffected.
- U7: each excursion with 2 or more wheels out shows on the map at its distance, and the corner it falls in carries the badge.

## Verification

- **Playwright E2E**, in `apps/e2e/tests/seeded/analyse/racing-line.spec.ts` (new, `seeded-routes` project). Seeded data, real backend.
  - Per game (ACC Brands Hatch, AC Evo Brands Hatch, FM track 5): open Analyse for a seeded lap, wait out `computing`, toggle the overlay, and assert U1–U4 through DOM and canvas test ids.
  - An F1 lap asserts U6. AC Evo lap 9 asserts U7.
  - Waiting through a real recompute asserts U5.
- **Storybook:** stories for every state of both new panels, with contract fixtures. Development only; they do not replace E2E.
- **Gates:** `bun run typecheck`, `bun run lint`, `bun run test:e2e --affected`.
