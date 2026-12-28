# Race-time strategy UI implementation

Contract: [race-time strategy contract](race-time-strategy-contract.md). ADR: [Race plans optimise projected race time](../adr/0022-race-plans-optimise-projected-race-time.md). The contract owns types, endpoints, acceptance criteria (C1–C25), scenario cases (S1–S15, L1–L22), quality cases (Q1–Q20) and E2E scenarios (E1–E28); this plan maps UI work to them.

## Scope

UI owns the planner, live race-plan cards, session review and settings surfaces in `packages/race-strategy/ui/` plus `apps/client/messages/` strings. It starts after backend P0 lands the contract types, building against contract-shaped fixtures in stories until the backend endpoints exist. Fixtures never ship as production fallbacks. Excluded: backend models, persistence, and the contract's non-goals. The existing planner **Recalculate** action and the adaptive pit window from [strategy adherence](strategy-adherence-contract.md) keep their behaviour.

Prerequisite: ADR 0022 is accepted.

## Tasks

1. **Planner** (`RaceStrategyPlanner.tsx`, `race-plans.ts`, `PlanSummary.tsx`) — U1–U4:
   - Generate calls `POST /api/race-plans/optimize` over HTTP, passing the live `sessionId` when one is active. Options and projections are computed on the server; the client does not import or run the optimiser.
   - **Strategy options**: show the returned options (up to 4) as rows, in the style of an F1 strategy preview: label, a stint bar per option coloured by compound with stop laps marked and each pit window shaded (reuse `PlanTimeline.tsx` / `StrategyTimelineVisuals.tsx`), stops, projected race time, Δ to recommended, total pit time, confidence, and tags (**Recommended**, **Fastest**, **Fewest stops**). The recommended option is preselected. Choosing an option loads its stints into the editable draft; nothing is saved until the driver saves. `basis: "fewest-stops"` gets a "pace not yet learned" badge; `confidence: "low"` with `basis: "race-time"` gets a "few laps measured" badge. Show backfill progress while `pending > 0`.
   - **Total race time** per option: `projection.raceSeconds` as h:mm:ss, the most prominent number on the row, with its uncertainty (± `marginSeconds`) and the split into driving time and total pit time (`pitSeconds`). Δ to recommended sits beside it. Timed races show laps completed first, then total time.
   - Per-stint **Expected conditions** select (dry/damp/wet/very wet). Values come back filled on each ranked plan; a stint with `conditionsSource: "forecast"` is marked "from forecast". Changing the select makes it a driver value on the next Generate. Hidden for Forza and AC Evo.
   - **Minimum pit stops** and **Maximum pit stops**: two optional number fields, empty by default (F1 prefills the minimum per the contract). Minimum above maximum shows a field error and blocks Generate and save. A 422 caused by the maximum shows "cannot finish within the maximum pit stops".
   - A compound invalid for its stint's conditions shows the existing invalid-plan treatment and blocks save.
2. **Live race-plan card and pit window** (`RaceStatusPanel.tsx`, `PitWindow.tsx`, `StrategyAdherence.tsx`, `race-planner-state.ts`) — U5–U8:
   - Current stint comes from `RacePlanExecution.currentPlanStintIndex`, not lap number. Remove the lap-based `racePlanProgress` use for live progress.
   - Next stop and markers use `remainingStopLaps`. Show "re-anchored" or "recalculated" state, and a warning when `activeFeasible` is false.
   - Replacement plan — U12: when `replacement` is set, the card switches to the new plan at once and shows a notice naming the reason ("New plan: stopped 6 laps early") with a link back to the original through the existing plan picker (`RacePlanPicker.tsx`). The plan list refreshes on `replacementPlanId` and marks the plan as created live from its original.
   - Box suggestion: "Faster: box lap N (−X s)".
   - Last stop per wheel: tyre change match or off plan; compound match, off plan, or not checked.
   - Adopt button sends `executionRevision` and `planUpdatedAt`; a 409 shows "plan changed, refresh" and refetches.
   - Live state comes only from the `race-strategy-snapshot` WebSocket message, stored in the telemetry-side Zustand store and rendered as is. Drop a snapshot whose `revision` is not newer. No refetch, no polling, no client-side plan maths for live racing; remove the client's live use of plan projection and stop matching.
3. **Session review** (`SessionRaceStrategy.tsx`, `StrategyHistory.tsx`) — U9, U13: planned vs actual stops table with lap delta, service done, and per-wheel verdicts; per stop the in-lap loss, out-lap loss, stationary time and total pit loss, or "not measured" when the out-lap never completed; where a replacement plan was created, the lap and reason.
4. **Settings** (Settings → **Games** tab, beside the tyre thresholds exercised by `settings-ui.spec.ts`) — U10: pit-time fallbacks (lane loss, service base, fuel seconds per unit, tyre change seconds, energy seconds per full refill), labelled as used only until stops are measured.
   - **Pit time in the plan** (`PlanSummary.tsx`) — U11: each ranked plan shows total pit time (`projection.pitSeconds`) and whether it is measured or from settings (`PaceEvidence.pitTime.source`).
5. **Copy**: new `en` strings in `apps/client/messages/en.json`; other locales via one `locale-translator` subagent pass.
6. **Stories**: extend `RaceStrategyComponents.stories.tsx` and the live dashboard stories with contract fixtures covering re-anchored, recalculated, infeasible, off plan, not checked, cold start, few laps measured, and wet forecast.
7. **Pit-lane entries and tyre changes** (live card, session review) — U15: list every pit-lane entry as **Pit stop**, **Drive-through** or **Stop-go** with its lost time; only pit stops count in the stop counter. Per stop, per wheel: tyre changed, not changed, or "cannot tell".
8. **Damage** (live card) — U16: section shown only when the sim reports damage: "measuring" until 2 clean laps, then seconds per lap, cost to the flag, repair time with its source, and the advice (carry on / repair at next stop / box to repair). Repair advice arrives as a recalculated plan and uses the existing Adopt. Hidden for Forza and iRacing.
9. **Data source**: the live card reads the pushed snapshot (task 2); session review of a finished session reads `GET /api/race-strategy/snapshot` through Hono RPC. Nothing is derived in the client.
10. **Strategy event list** (live card, session review) — U18: the stored strategy events from the snapshot, newest first on the live card and in full in session review (`StrategyHistory.tsx`). Wording comes from Paraglide messages keyed by `eventKey`, filled from the payload. It is a record, not an alert.
11. **New plan callout** — U19, U20: no new UI. The race engineer branch's radio dock and audio queue (`packages/live-engineer/ui/`) already show and play any callout the engine sends; this work adds only the Paraglide message for the new line's text key in every locale. Nothing in the client listens to strategy events to raise its own notification or sound, and the client does not infer a callout from the snapshot.

Milestones (contract "Delivery milestones"): **M1** = task 1 and the planner parts of tasks 4–6; **M2** = tasks 2, 3, 7, 9 and their copy and stories; **M3** = tasks 8, 10, 11. Each milestone's U criteria and E2E scenarios pass before the next starts. The contract's open decisions D1–D8 are defaults; a change to one updates the affected U criteria with it.

## Acceptance criteria

| ID | Observable result | Contract | E2E |
|---|---|---|---|
| U1 | Generate lists up to 4 strategy options that differ in stops or compounds, each with label, compound stint bar, pit windows, projected time, Δ, confidence and tags; choosing one loads it as the draft | C4 | E1, E14 |
| U2 | Cold start shows "pace not yet learned"; measured-but-thin evidence shows "few laps measured"; backfill progress visible while pending | C5, C13 | E2, E10, E15 |
| U3 | Expected conditions shown per stint, forecast-sourced ones marked; hidden for Forza and AC Evo | C12 | E2, E3 |
| U4 | Minimum and maximum pit stops fields feed Generate; invalid compound for conditions blocks save | C6, C18 | E3, E21 |
| U5 | Live card follows execution stint index and remaining stop laps through on-plan, one-lap-off and drive-through cases | C7 | E4, E9, E17 |
| U6 | Per-wheel change and compound verdicts shown for the last stop | C8 | E6, E11 |
| U7 | Recalculated state, box suggestion and infeasible warning shown; no flicker between states | C9 | E7, E13, E16 |
| U8 | Adopt updates the card to the adopted plan; stale adopt shows the refresh message | C10 | E7 |
| U9 | Session review shows planned vs actual stops after restart | C11 | E8 |
| U10 | Pit-time fallbacks editable in Settings and used by Generate until stops are measured | C3 | E1, E2 |
| U11 | Each ranked plan shows its total pit time and whether it is measured or from settings; changing a pit-time setting changes the next Generate | C3 | E1, E2, contract Q15 |
| U12 | An off-plan event switches the live card to the replacement plan with its reason; the plan list shows it as created live; the driver can return to the original; with no feasible plan the card warns instead | C15, C16 | E5, E6, E11, E12, E16, E18, E19 |
| U13 | Session review shows in-lap loss, out-lap loss, stationary time and total pit loss per stop, or "not measured" | C17 | E20 |
| U14 | Min above max is refused in the form; options never fall outside the limits; the live card warns when `stopLimitExceeded` | C18 | E21 |
| U15 | Pit-lane entries listed by kind with lost time; drive-through and stop-go never counted as stops; per-wheel tyre changed / not changed / cannot tell shown per stop | C19 | E9, E22 |
| U16 | Damage section shows measuring, then cost per lap, cost to the flag, repair time and advice; absent where the sim reports no damage | C20 | E23 |
| U17 | Live card updates from WebSocket pushes alone, shows current state on connect and reconnect, and never shows an older revision | C22 | E25 |
| U18 | Strategy events appear in the event list on the live card as they happen, in order, and in session review | C23 | E26 |
| U19 | With the race engineer absent or disabled, the strategy card, plans and event list look and behave the same | C24 | E27 |
| U20 | A replacement plan created live shows "New plan created." in the radio dock and plays its clip once, without waiting for pit exit, through the existing voice settings; nothing repeats on reload | C25 | E28 |

## Quality acceptance

Contract Q8, Q10 and Q12 are visible in the UI and are asserted in the scenarios below. UQ1–UQ7 are the UI's quality bar; each is pass/fail in the shared E2E run.

| ID | Quality case | Method | Pass when |
|---|---|---|---|
| UQ1 | Advice is never shown as more certain than it is | E1, E2, E15 | Every plan with `confidence: "low"` or `basis: "fewest-stops"` carries its badge everywhere it appears: planner, live card, session review (contract Q10) |
| UQ2 | Live card is calm | E5, E7, E13, E16 live replay | Card state changes only when `executionRevision` changes; no layout shift when it does; at most one state or plan change between triggers (contract Q8); a replacement plan notice stays until dismissed or the next stop |
| UQ3 | Live card is current | E4, E7 | Card reflects a new execution state within 1 s of the WebSocket message |
| UQ4 | Readable while driving | Planner and live card at 320 px, 768 px and desktop widths | No horizontal overflow or clipped text; box suggestion and next stop lap visible without scrolling on the live card |
| UQ5 | Accessible | Automated accessibility scan and keyboard pass on planner, live card, session review and settings | No serious or critical violations; every new control has a label and is reachable and operable by keyboard; verdict states are not conveyed by colour alone |
| UQ6 | Complete copy and units | All supported locales; metric and imperial settings | No missing message keys; times, fuel and deltas use the driver's units and the app's existing formatters |
| UQ7 | Existing planner unchanged | Existing race-strategy E2E specs | Pass without edits other than selectors for moved controls (contract Q12) |

## Edge cases owned

| Case | Handling | Criteria |
|---|---|---|
| No execution state (plan not applicable) | Existing card without execution rows | U5 |
| Unknown compound | Compound "not checked", never "off plan" | U6 |
| Recalculated plan ends (gain gone) | Card returns to re-anchored without flicker, keyed by `executionRevision` | U7 |
| No feasible plan live | Warning on the card; no Adopt button | U7 |
| No forecast | Conditions select shows the default with no forecast mark | U3 |
| Fewer than 4 options (one compound, short race) | Only the returned options are shown; a single option shows no comparison columns | U1 |
| Faster option inside the margin | Shown with **Fastest**, not preselected; recommended stays first | U1 |
| No-stop option (short race) | Row shows "0 stops", one stint bar, no pit windows, total pit time 0 | U1 |
| Stint longer than the compound was ever run | Option shows "few laps measured" and its wider ± on total race time | U1, U2 |
| Cold start (`raceSeconds: null`) | Total race time shows "not estimated yet" with the "pace not yet learned" badge; stops and total pit time still shown | U1, U2 |
| Timed race | Laps completed shown before total race time on every option | U1 |
| Limits leave one option | Single row, no comparison columns, note "limited by pit stop rules" | U1, U14 |
| Pit stop limit exceeded live | Warning on the live card naming the maximum; replacement plan still shown | U14 |
| Damage still measuring | "Measuring" shown, no number, no advice | U16 |
| Damage with no repair time known | Cost shown, no repair advice | U16 |
| Tyre change cannot be told | "Cannot tell" on that wheel; no off-plan mark | U15 |
| WebSocket reconnect mid-race | Card shows the snapshot sent on reconnect; values from before the drop are replaced, not merged | U17 |
| Snapshot arrives out of order | Older revision dropped | U17 |
| Several events at once | All added to the list in `id` order; none dropped | U18 |
| Voice muted or voice pack not installed | Radio dock behaves as the race engineer branch defines; strategy UI unchanged | U19, U20 |
| Page reloaded just after a callout | Event stays in the list; the callout is not replayed | U20 |

## Verification

- E2E E1–E28 except the backend-only assertions, run against the real backend per the contract, with the UQ1–UQ7 assertions added to the scenarios named in the Quality acceptance table. The live card and session review show the contract's L1–L6 outputs in stories built from those exact values. Desktop and mobile widths in one pass. Visual check of the live card and planner in the running app.
- `bun run typecheck`, `cd apps/client && bun run lint`.
- Done when U1–U20 and UQ1–UQ7 pass in the shared E2E run, recorded here.

## Verification outcome

Not started.
