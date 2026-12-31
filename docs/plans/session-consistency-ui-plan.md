# Session Consistency: UI plan

Approved design: "3 Gap first". It replaces the session Time loss view and shows how far each lap is from the driver's best lap, and where. UI only: no route, API or storage change. The route stays `time-loss`, so saved links keep working. Page language: [DESIGN.md](../../apps/client/DESIGN.md). Compare, replay and their Time loss panels stay as they are.

Charts keep the colors, lines and fills they have in the app. Only size and position may change.

## Behavior

- **T1 Name.** The session view and the Experiments review tab are called Consistency. Compare and replay keep Time loss.
- **T2 Reference.** A switch compares with "Best lap" (default) or "Theoretical best". It changes the headline, corner strip, map, chart and corner card together. The best lap is the fastest valid lap. The theoretical best adds up the best time in every corner section across the valid laps, and each section's reference trace comes from the lap that set it.
- **T3 Laps.** "All laps" (default) or one lap. All laps averages the laps that count. The best lap can be chosen only against the theoretical best. Up to six laps are pills; more become a list.
- **T4 Headline.** The gap in dot digits, a line saying what it is, the reference time, and the average or chosen lap time. For one lap the corner gaps add up to its official lap time gap.
- **T5 Chart.** Full width at the top, "Time gap" (default) or "Speed". Time gap draws every chosen lap against a zero line, in the look of the existing time delta lane. Speed uses the existing speed chart look, with its loss and gain fill when one lap is chosen. The selected corner is shaded.
- **T6 Corner strip.** One button per corner with its gap. The corner with the biggest loss is selected first and again after a switch change.
- **T7 Map.** The track colored by gap per corner with the three biggest losses labeled, and the same modes as Compare: Speed, Line, Brake, Throttle, Grip, Balance, Fuel, Tire wear. Modes a game does not send are disabled and say so.
- **T8 Corner card.** Corner, gap, one sentence, and a row per lap with gap, brake point and slowest speed, plus the reference. The sentence says whether time is lost on every lap, varies a lot, is steady, or the best lap was beaten there. It links to Coaching where the game supports it and time is lost.
- **T9 Narrow.** One column: headline, chart, strip, map, card. The strip scrolls sideways inside itself; the page never does.

## Edge cases

| Case | Expected | Covers |
|---|---|---|
| Fewer than two valid laps | Today's message that a second valid lap is needed | T2, T3 |
| Invalid lap | Never counted and never the reference; not offered | T2, T3 |
| Very slow lap (over 107% of the best) | Can be chosen, but is not in the average or the theoretical best; the page says how many laps count | T3, T4 |
| Free-roam routes | Only laps of the same route are compared | T2 |
| No corners for the track | Whole lap only; Theoretical best is hidden, strip and corner card are left out | T2, T6, T8 |
| A lap's telemetry is missing or fails | That lap is left out; when all fail, today's error with Retry | T5 |
| Part of a lap was not recorded | Today's note about time no corner shows | T4 |
| Long session | Every lap that counts is included without freezing the page; labels on the chart only when they fit | T3, T5 |

## Tests

Unit tests in `packages/session-analyse`: gap math (corner gaps add up to the lap gap, theoretical best, slow and invalid laps, no corners), both switches changing headline and strip, corner selection, and the messages for missing data. Replace tests of the removed view. The main session checks T1 to T9 in the running app at 1440, 1000 and 390 and runs the affected existing browser journeys. No new browser journey.

## Open

Debrief adds up best sectors for its theoretical best, so its number can differ from this page. Whether Debrief changes is not decided and is not part of this plan.
