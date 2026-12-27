# Compare on replay parts: UI plan

Status: proposed, waiting for approval. Contract: [progressive replay](progressive-replay-contract.md), already shipped for the single-lap Replay page. This is a UI plan: it uses the existing API unchanged, so there is no backend plan. If F1 25 needs server work (task 1), that gets its own backend plan first.

## Goal

Compare's overview, charts and Spectate view read laps from replay parts instead of full frames. Parts store a value once with the frames where it changes, so the browser never builds an object for every value of every frame.

## Baseline

One lap, measured with the app's own code. Server times are medians after warm-up; browser figures come from Node, not a page. Part values are read on demand, so some of the unpacking saved moves to the first read.

| Lap | Compressed size, full → parts | Unpacking, full → parts | Memory, full → parts | Server, full → first part / all parts |
|---|---|---|---|---|
| LMU 76 s | 4.5 → 3.5 MB | 270 → 2.6 ms | 101 → 10 MB | 824 → 71 / 563 ms |
| F1 25 | 1.7 → 1.2 MB | 361 → 0.2 ms | 159 → 3 MB | 401 → 656 / 666 ms |
| ACC | 2.6 → 1.3 MB | 76 → 0.2 ms | 39 → 3 MB | 133 → 128 / 133 ms |
| Forza | 1.9 → 1.0 MB | 83 → 0.2 ms | 27 → 2 MB | 83 → 86 / 88 ms |
| iRacing | 2.0 → 1.0 MB | 84 → 0.3 ms | 43 → 3 MB | 164 → 176 / 184 ms |

Compare loads two laps.

## Scope

In:

- `apps/client/src/components/comparison/CompareOverview.tsx` and `apps/client/src/lib/lap-overview.ts`
- `apps/client/src/components/comparison/ComparisonCharts.tsx`
- `packages/lap-replay/ui/SpectateSession.tsx` and `packages/lap-replay/ui/spectate-replay.ts`
- `packages/client-platform/src/hooks/replay-parts.ts`

Out: other cars' laps in LMU, exports, the motion-only first load of Compare Spectate, and `GET /api/laps/:id`. They keep their current routes.

## Tasks

1. **Measure pages first.** Record load time and memory of the three Compare views for every game in a browser. Find out why F1 25 parts take longer on the server than the full lap. Stop and report if the pages gain too little.
2. **Share loaded laps.** Let the overview, charts and Spectate view use one loaded copy of each lap, so switching views does not download it again.
3. **Overview.** Compute the summary from part channels, reading only the channels it needs and each stored change once.
4. **Alignment.** Let the lap preparation align a parts-backed lap to the comparison traces, with the same samples as today.
5. **Charts.** Read aligned values from the part channels.
6. **Spectate.** Load details from parts after the motion-only load. Keep the iRacing placement step, which needs the whole lap.
7. **Remove** the full-frame path from Compare once no Compare view uses it.

Tasks 3 and 4 are independent. Tasks 5 and 6 need task 4.

## Acceptance criteria

- **A1** The overview shows the same numbers as today for every game.
- **A2** Charts show the same values at the same distances as today. LMU's player car index, an identity number, is the one channel parts leave out.
- **A3** Spectate shows the same positions, inputs and panel values as today.
- **A4** Compare no longer requests `semantic-telemetry` for the two selected laps, except the motion-only load and exports.
- **A5** Opening Compare is no slower than the task 1 baseline for any game, and uses less memory.
- **A6** Switching between views does not download a lap again.

## Edge cases

| | Case | Handling | Criteria |
|---|---|---|---|
| E1 | One lap loads and the other fails | Keep today's error and retry; show no half comparison | A1, A2 |
| E2 | Overview while parts are still loading | Show the loading state until both laps are complete, so no partial totals appear | A1 |
| E3 | A held or stale reading | Use the stored quality of each value, so only fresh values count, as today | A1 |
| E4 | A counter that resets during the lap | Read changes in order; the last valid value wins, as today | A1 |
| E5 | A value that repeats across a part boundary | Count it exactly as today: per frame while fresh, never while stale | A1, A2 |
| E6 | The recording changes while loading | Reload the part list, as the Replay page does | A3 |
| E7 | Same lap picked on both sides | Compare does not allow it, so nothing loads | A6 |
| E8 | Driver changes laps or leaves mid-load | Cancel the remaining requests and ignore late parts | A3, A4 |
| E9 | iRacing laps | Place both laps only when complete | A3 |

## Verification

Parity tests run the current and new code on real laps of every game and compare results (A1 to A3, E3 to E5).

Playwright, against the real server, extending the specs in `apps/e2e/tests/seeded/compare/` and `packages/lap-replay/test/e2e/compare/`:

| Scenario | Expected | Covers |
|---|---|---|
| S1 Open the overview, charts and Spectate for each seeded game | Values match the recorded laps; only parts are requested for details | A1 to A4 |
| S2 Switch between all three views and back | No lap is requested twice | A6 |
| S3 Fail one part of lap B, then retry | Error shown, then the full comparison | E1 |
| S4 Hold back lap B's last part | Overview stays loading, then shows final numbers | E2 |
| S5 Change the part list revision mid-load | The comparison reloads and finishes | E6 |
| S7 Change lap B while it loads | Old requests are cancelled; only the new lap appears | E8 |
| S8 Open iRacing Spectate | Both cars are placed on the track | E9 |

Task 1 is repeated at the end for A5. The work is done when every criterion and edge case has a passing result.

## Risks

- Alignment is the hardest step: a wrong frame lookup shifts charts by a few metres without failing visibly. The parity tests compare every sample, not a selection.
- F1 25 could open more slowly if task 1 finds no fix. In that case F1 25 stays on full frames until its backend plan is done.
