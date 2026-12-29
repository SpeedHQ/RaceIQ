# Driver profile overview: UI plan

Contract: [driver-profile-overview-contract.md](driver-profile-overview-contract.md) · Backend: [plan](driver-profile-overview-backend-plan.md)

Status: implemented, both steps.

## Scope

Reorganise the Driver page around the overview, using existing app styling
rather than the marketing site's. One fixed 90-day comparison, no period filter.

## Page layout

On wide screens the fingerprint sits left, with Strength, Next and the faults to
its right; the pace trend and AI summary share the row below. On narrow screens
everything stacks in this order:

1. **Career record.** One line: laps recorded, distance driven, wheel time,
   circuits learned. Distance follows the user's unit setting. Partial distance
   and pending sessions get a short note.
2. **Style fingerprint.** Only the graph, with score and change on each label,
   following the contract's graph rules. No bars or rows. A caption gives the
   90-day comparison and lap coverage. **Analyse remaining laps** shows when
   `analysedLaps < eligibleLaps`.
3. **Strength and Next.** Two cards with trait and score. Strength shows its
   change, for example "Up 6 points on the previous 90 days". Next shows its most
   frequent finding, for example "Understeer scrub on 61 of 214 laps"; with no
   finding, show the score only.
4. **What to work on.** Up to five faults with laps affected and time lost when
   known. In step 2, each fault also shows its AI action.
5. **Pace trend.** Weekly chart, pace change and clean-lap rate.
6. **AI summary.** The page's single AI card, with its status and run date. The
   page header keeps the only refresh button.
7. **Details.** Collapsed: physics gauges labelled "latest 30 laps", data
   caveats and AI run history.

## What happens to current sections

| Now | After |
| --- | --- |
| Recent vs previous 30-lap chart, movement card, lap bars | Replaced by the weekly pace trend |
| Consistency tile | Replaced by the consistency trait |
| Fixed-English measured advice | Removed; Strength, Next and faults replace it |
| Recurring patterns | Becomes What to work on |
| AI summary card and separate AI status card | One card |
| Style gauges, caveats, run history | Kept in Details |

## Step 1 tasks

1. Add focused components under `apps/client/src/components/driver/` for the
   fingerprint graph, faults, pace trend and details. Remove
   `DriverTrendOverview.tsx` and any messages left unused. Draw the graph as
   inline SVG; no new chart dependency. Check that translated labels fit.
2. Add `useDriverProfileOverview` to `apps/client/src/hooks/driver-profile.ts`
   through Hono RPC, keyed by game id. Invalidate it wherever the existing
   profile query is invalidated.
3. Enable `useDriverProfile` only once Details opens. The refresh button and
   game name must stop depending on it: use overview laps in the current window
   and the game registry.
4. Add the backfill mutation: page until `nextAfterLapId` is null with `since`
   set to `windows.previous.from`, show progress, stop on error or unmount, then
   invalidate the overview.
5. Give the overview and Details separate loading, error and retry states.
6. Label the AI summary "latest 30 laps" until step 2 ships.
7. Add English messages, including labels for detector ids (never render the
   server's English text), then translate all supported locales.
8. Rework `DriverProfile.stories.tsx` with full, new-driver, unsupported, partly
   analysed, two-trait and no-AI fixtures.
9. Update the seeded Driver E2E specs for the new layout and add E1-E13 and E16.
   Existing assertions on removed headings are replaced, not kept alive.
10. Add a Driver Profile guide to `user-docs/guides/`, link it from
    `user-docs/README.md`, and add one `### Features` bullet to `UNRELEASED.md`.

## Step 2 tasks

1. Show each AI action beneath its fault, marked as AI. Hide actions whose fault
   is no longer listed.
2. Mark old-prompt summaries out of date and offer refresh. Remove the "latest
   30 laps" label for new runs only.
3. Add messages, translations and scenarios E14 and E15. Update the guide and
   the existing release-note bullet.

## Accessibility

The graph shape is decorative; screen readers get a list of all six traits with
score and change, or the reason. Deltas state "up" or "down" to screen readers
and never rely on colour. Trail-braking delta stays neutral. The
pace chart has a text summary. Details is a native disclosure or existing
accessible component. Backfill progress uses a polite live region.

## Verification

Build against contract-shaped fixtures while the backend is in progress. At the
end of each step, run its contract scenarios against the real server, check
desktop and mobile once in the browser, and run `bun run typecheck`,
`bun run lint` and `fallow audit`.

## Acceptance

Owns AC8, AC9, AC10 and the client halves of AC6 and AC12; renders AC1-AC5 and
AC11. Handles EC1, EC2, EC4, EC7-EC15 and EC17-EC20. A step is complete only when its
contract scenarios pass against the integrated app.
