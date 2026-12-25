# iRacing Race Engineer parity plan

Status: approved. Backend only: no UI or API contract change.

ADR: [Decision record](../adr/0027-iracing-callouts-from-lap-distance.md)

Reference: CrewChiefV4 `c1563a9`, `iRacing/iRacingGameStateMapper.cs` and `Events/`.

Out of scope: pit commands, UI changes, lucky-dog and wave-by calls (the reference marks that data as unreliable).

## Acceptance criteria

| Id | Behaviour |
|---|---|
| A1 | The AI lap context reports `PlayerCarMyIncidentCount`, never the `PlayerIncidents` bitfield. |
| A2 | The furled bit (`0x80000`), with or without black, reads as a slow-down order. Disqualify still reads as black. |
| A3 | Fuel capacity is `DriverCarFuelMaxLtr` times `DriverCarMaxFuelPct`. |
| A4 | Engine warnings are silent off track, on pit road, with no voltage, or in the first 60 s of a session. A stalled engine hides the other warnings. |
| A5 | The final-lap call comes when the player crosses the line under the white flag, once per race. A lapped car that meets the chequered flag before it crosses under white gets no call; predicting it risks a false one. |
| B1 | Position and finish calls use class position. |
| B2 | Pit entry and exit markers, which are never spoken, fire once per crossing of pit road. |
| B3 | Rain changes are detected from precipitation. |
| B4 | A faster class behind or a slower class ahead is called once per approach, from lap distance, with at least 30 s between calls in the same direction. |
| C1 | Time remaining and fuel to the finish work in timed races and allow for the white-flag lap. |
| C2 | A warning is given when 4 and then 2 incident points remain before the limit. |
| C3 | The debris flag is called once per showing. |
| C4 | The assigned row is called while pacing. The lane is left out because iRacing's grid-side data is unreliable. |
| D1 | Gap, battle and nearby-car pace calls work from live relative gaps, whatever order the driver roster is in. |

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Start/finish wrap | Lap distance difference is wrapped to half a lap | B4 |
| Pitted, off-world, pace or same-class car | Skipped | B4 |
| No class lap time | No call | B4 |
| Joining mid-session, or towed to the pits | First reading only sets the baseline | A5, B1, B2, C2 |
| Unlimited session time, or a lap-limited race | No time call | C1 |
| Unlimited incidents, or the limit missing | No call | C2 |
| Team race | Team incident count is compared with the limit | C2 |
| Fill percentage missing | Full tank is used | A3 |
| No pace row or line | No call | C4 |
| Car off track, out of the world, or the pace car | No gap | D1 |
| Lapped or other-class car nearby | Treated as the car ahead or behind on track, as in other games | D1 |

## Tasks

1. Adapter: A1 and A3, plus the semantic ids the live frame must carry.
2. Shared event registry, phrases and renderer: `incident-limit`, `pace-lineup`, and the `slow_down` and `debris` flags.
3. Race control and car health: A2, A4, C2, C3, C4.
4. Session, strategy and conditions: A5, B1, B2, B3, C1.
5. Opponents: B4.
6. Regenerate the coverage matrix and update the release notes.

## End-to-end validation

Extend `apps/backend/test/live-engineer/`. Each criterion and edge case gets a scenario of encoded iRacing source
frames, driven through the iRacing parser, live projector, detector and policy to the rendered line.
The iRacing recordings are replayed to catch false calls. The work is complete only when these pass.
