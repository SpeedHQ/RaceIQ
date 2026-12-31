# Driver page: UI plan

Approved design: `docs/mockups/matrix-accent/driver2.html#2`. Contract: [driver-page-contract.md](driver-page-contract.md). Backend: [driver-page-backend-plan.md](driver-page-backend-plan.md). Look: `apps/client/DESIGN.md`.

## Scope

`/$gameid/driver`. The page is about the driver: no track or corner names, no map. Not in scope: the filter by car, track and period, a start date for a focus, figures per corner, chart restyling.

## Behaviour

- **U1 Layout.** Left: Style fingerprint, then Pace trend. Right: the coaching page of the chosen category, then the AI summary. Columns are about 1 to 1.9; below 1100px workspace width 1 to 1.35. Below 768px one column: fingerprint, coaching page, pace, AI summary. At 1671x1306 with up to three habits nothing scrolls; smaller windows scroll the page. No sideways scroll at 390px.
- **U2 Header.** Title, career numbers and two buttons: **All {game} laps** and **Details**. Without the filter, **All {game} laps** does what it does today: it opens Sessions. It has no arrow and no menu.
- **U3 Category picker.** The radar always shows all six categories. Each label is a real button of at least 92x46px (44px high on phones) with the name, score and change, a visible focus ring and `aria-pressed`. Tab moves through them in the order of the traits; Enter and Space choose. The drawing itself is hidden from screen readers. A category the game does not support is muted, reads "Not in this game", and can still be chosen.
- **U4 Choice.** The page opens on Next; without Next, on braking. The choice is in the address as `?trait=<id>`, replacing the entry, so coming back from an example lap keeps it.
- **U5 Coaching page.** Name, score in dots, change, what lowers it, and the weekly score chart. Then the first three findings in the server's order as habits. Further findings follow as single lines with name and count.
- **U6 Habit.** Finding name, what to do, how; then How often, What it does, Practise with a target, How you know it worked, and one link to an example. A finding that does not change the score says so and shows only How often and Practise.
- **U7 How often.** "48 of 100 laps", or "3 of 6 laps" under 10 checked. Compared with the previous period only when the server sends it. Time lost and the early or late split only when present. Good and bad colours, and "Fewer than …" under How you know it worked, only when the finding is `judged`.
- **U8 Weekly chart.** Drawn like the Pace trend: same line, points and colours, same 26 weeks. A `null` week is a gap; the line never crosses it. Hidden from screen readers, with one spoken summary.
- **U9 Fingerprint and pace.** Under the radar Strength and Next, and "{analysed} of {eligible} laps analysed" with **Analyse remaining laps** when laps wait. Pace trend keeps its chart, pace change and clean rate.
- **U10 AI summary.** An outlined card, so written text never looks measured: headline, summary, run date, and **Refresh AI summary**.
- **U11 Nothing moves.** All six categories share one place that is as high as the highest of them, so choosing one moves nothing, in any language. Hidden ones cannot be focused or read out. Empty states keep the same cards in the same places.

## Where today's parts go

| Today | New place |
|---|---|
| Career record | Header, with the notes on partial distance and sessions still being counted |
| Style fingerprint | U3, U9. "Not measured" lines move onto the labels |
| Strength and Next cards | Under the radar |
| What to work on | Removed; its findings are the habits of their category |
| AI suggestion per fault | Not shown; the fixed advice replaces it |
| Pace trend | U9 |
| AI summary, its status, date, errors, "older format" note | U10 |
| Refresh AI summary in the header | Into the AI card |
| Details at the bottom | A dialog from the header: driving style gauges, confidence, data caveats, run history, and the "90 days before" line. Loaded when opened, as today |
| Notice for no laps or no recent laps | Removed; each empty card says what it needs |
| Analyse remaining laps, progress, failure | Under the radar, unchanged |

## States

Every card stays in place with its title and frame, and one short line that says what is missing. No invented numbers.

| Id | Case | What the page shows |
|---|---|---|
| E1 | Months of data | Everything |
| E2 | A few laps | Scores as a dash, "Drive {n} more laps to see this." from `samplesNeeded`; findings already show as "3 of 6 laps" |
| E3 | Laps not analysed (`not-analysed`) | "Analyse your laps to see this." and the button under the radar; never asks to drive |
| E4 | Not sent by the game | Muted label; the coaching page says the game does not send it. No target, no advice, never asks to drive more |
| E5 | No laps at all | Frames and dashes, career numbers 0 |
| E6 | Measured, nothing found | "No fault recurred in your analysed laps."; score and chart stay |
| E7 | Scored, but no week reaches its minimum | Empty chart with "No week has 10 laps yet.", or the text for sessions or races |
| E8 | One week with a score | One point, no line |
| E9 | Analysing | Count goes up, button off; afterwards the numbers change in place |
| E10 | Analysing stopped | Existing error with the button to continue |
| E11 | AI writing | Old summary stays; button reads "Refreshing…" |
| E12 | AI failed | Error, last good summary stays |
| E13 | No AI provider | The server's reason; Refresh off; the rest works |
| E14 | Overview loading | Frames in their final size and a loading line, no dashes that look like results |
| E15 | Overview failed | Error with retry in place of the measured cards; the AI summary stays |
| E16 | Refresh of the overview failed | The loaded numbers stay |
| E17 | `?trait=` unknown | Dropped from the address, then as without it |
| E18 | Game changed | Numbers and choice of the old game never show |
| E19 | Finding without texts | Cannot compile: the texts are a complete record over `DRIVER_FINDING_IDS` |

## Advice texts

Source: `docs/mockups/matrix-accent/driver2-advice.js`, 33 entries, one per finding id. Five texts each, 165 keys:

`driver_advice_<id with _ for ->_<part>`, with `part` one of `do`, `how`, `car`, `run`, `goal`. Example: `driver_advice_driving_coasting_do`.

- 164 texts come from the source. `driver_advice_score_consistency_goal` is empty there because it depends on the driver: "Lap times within {seconds} s of your average", with 90% of the current spread.
- Finding names use the existing `driver_fault_*` keys, without the wheel. Four new names: `driver_fault_score_trail_braking`, `…_score_consistency`, `…_score_clean_laps`, `…_score_racecraft`.
- About 40 more keys for the labels, states and "what lowers it" lines.
- Eleven distances in ten texts are in metres, also for drivers who use miles.
- A driver checks the advice in English before it is translated. Then one translation run covers all languages.

## Tasks

- **S1** `packages/client-platform/messages/en.json`: all texts; later the other 15 languages through the translation agent.
- **S2** `apps/client/src/components/driver/finding-advice.ts` (new): the record from finding id to name and five texts. `detector-labels.ts` goes when nothing else uses it.
- **S3** `TraitRadar.tsx`, `StyleFingerprintCard.tsx`: six category buttons, Strength and Next, coverage.
- **S4** `WeeklyChart.tsx` (new, taken out of `PaceTrendCard.tsx`): one chart for pace and scores, with gaps. The pace line then also stops at empty weeks.
- **S5** `CoachingPage.tsx`, `HabitCard.tsx` (new): U5 to U8 and the empty states. Example links go to `/$gameid/sessions/$sessionId/replay/$lapId`, or the session's Analyse page without a lap.
- **S6** `DriverProfilePage.tsx`, `DriverProfileView.tsx`, `CareerRecord.tsx`, `AiSummaryCard.tsx`, `DriverDetails.tsx`, `routes/$gameid/driver.tsx`: layout, header, dialog, `trait` in the address.
- **S7** Remove `FocusCards.tsx`, `FaultsCard.tsx` and message keys nothing uses.
- **S8** `apps/client/src/stories/DriverProfile.stories.tsx`: one story each for E1 to E7 and E11 to E15.
- **S9** Tests below; `UNRELEASED.md`; `user-docs/guides/driver-profile.md` (choosing a category, reading a habit, Refresh and Details moved); `apps/client/DESIGN.md` (outlined card for AI text, chart gaps).

S1, S2 and S4 can start after the shared types (backend T1). S3, S5 and S6 can use data shaped like the contract until the backend is done.

## Verification

| Covers | Where |
|---|---|
| U3 to U8, E1 to E8, E17, E19 | `apps/client/test/unit/driver-profile-cards.test.tsx` |
| U2, U10, E9 to E16, E18 | `apps/client/test/unit/driver-profile-page.test.tsx` |
| U2 to U5, Details, I1, I2 | Extend `apps/e2e/tests/seeded/driver/profile.spec.ts`: choose a category by click and by keyboard, compare its score and first finding with the endpoint, open the example lap, go back, open Details, open Sessions |
| I3, I4, and U7, E2 to E4 with real answers | The same browser journey on seeded games with laps to analyse, few laps, and no grid positions |
| U1, U11 | In the running app at 1671x1306, 1440x900, 1280x800, 1000x800 and 390x844: choose all six categories and compare the position of every card before and after; repeat at 1280x800 in German |

The unit tests that check removed cards go with them. The page is done when the browser journey passes, not when stories look right.
