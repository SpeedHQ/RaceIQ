# Luna lap comparison evaluation

## Constructive corner coaching

`bun run ai:model-eval --compare-luna` ran the same Brands Hatch pair three times in each order. All six reports called `read_compare_pair` and `read_compare_segments`, identified the correct winner, and returned the same ten corner instructions for the same physical driver. Luna ranked the instructions; telemetry code determined their location, direction, and magnitude.

Each report contained three braking experiments and seven line experiments. At Clark Curve the suggestion was to try braking 14 m earlier than the driver's existing marker. At Stirling's Bend it was to try a line 2.3 m tighter at corner exit. The audit checked 70 segment metric pairs and 14 timing entries per report, plus the direction, magnitude, location, and target driver of all ten instructions.

Controlled-path tests cover wider and tighter lines at entry, apex, and exit, mirrored corners, reversed lap order, earlier and later brake onset, clipped or absent brake events, and tied laps. These checks establish measurement and rendering consistency. One recorded pair does not establish general accuracy, available track width, or that copying a faster lap’s line or brake point saves time.

## Tool-first comparison

Luna retrieved the ordered pair and segment measurements in all six final runs. The server calculated the winner, signed differences, and numeric coaching targets; the model selected which measured differences to highlight. The old grading prompt was withheld from Luna and used as an independent reference for the final report audit.

| Same Brands Hatch pair, three runs per order | Previous | Tool-first |
|---|---:|---:|
| Correct whole-lap winner | 6/6 | 6/6 |
| Runs retrieving measured comparison evidence | 0/6 | 6/6 |
| Report lookup or report generation calls | 30 | 0 |
| Provider-reported Luna steps | 26 | 18 |

**Accuracy.** All 420 segment metric pairs matched the fixture reference: full-throttle distance share, first and last braking points, minimum speed, and mean absolute steering. The audit checked A, B, signed differences, units, and missing values. All 84 unavailable segment times were omitted, not shown as measured zeros. All 28 published coaching tips matched the retrieved reference value and targeted the slower physical lap. At Druids with lap 3 as A, full throttle now reads A 30.6%, B 38.4%, a difference of −7.8 percentage points.

**Focus quality.** The final batch produced 29 proposed priorities and 28 published tips. Each run selected Druids, but Luna chose different metrics there. It selected Surtees and Westfield in all three forward runs and only one reversed run. The measurements survive the swap; the priority list does not. Without segment timing or a measured response to a drill, these are experiments, not proof of where the driver lost 2.292 seconds.

**Failure handling.** An intermediate batch rejected an entire report for an invalid focus list. The final renderer keeps only the first supported selection per segment. If no proposed priority has evidence, it refuses the proposal instead of inventing advice. A complete report still requires successful pair and segment reads.

`bun run ai:model-eval --compare-luna` passed all six final live cases. The focused route, tool, eval, and changelog tests passed (40 tests); `bun run typecheck` passed. Live generation exercised the production agent factory, not the browser.

## Previous comparison

**Verdict: correct lap winner in 6/6 live runs, but not all coaching claims were grounded.** Luna identified lap 3 as faster in both label orders. Every verdict acknowledged that the supplied segment times could not locate the gain. Manual review caught a reversed throttle comparison that the deterministic audit missed.

## Live cases

ACC Brands Hatch, recorded fixture `acc-brands-hatch-2026-04-10`. Lap 2 took 90.362 s; lap 3 took 88.070 s. The same 2.292 s gap changes sign when the labels swap. Repeats measure consistency, not coverage across tracks.

| Lap A / Lap B | Expected winner | Cases started | Verified Luna responses | Tool calls |
|---|---|---:|---:|---:|
| 2 / 3 | B | 3 | 3 | 15 |
| 3 / 2 | A | 3 | 3 | 15 |

All 26 provider-reported model steps identified `gpt-6-luna`. Across six runs, the agent made 12 single-lap report lookups, 12 fixture-disabled generation requests, and six comparison report lookups. These results cover the unavailable-report path, not coaching with cached analyses.

**Live coaching evidence.** All 84 reported segment deltas matched the supplied zero values. The audit marked 89 checks supported, none incorrect, and 163 ungraded. This is not a clean bill of health: in reversed order, repeat 1, Luna wrote at Druids that “Lap A reached full throttle over a larger portion of the segment.” The source shows **A 30.6%, B 38.4%**. The phrase escaped the automated direction check. Treat whole-lap direction as verified on this pair; check corner advice against the underlying values.

## Regrade of the earlier prompt-only run

This is one saved response for laps 2 / 3. It is **not** one of the six live agent cases. The winner scorer now gives **1/1**, previously **0/1**, for “Lap A is 2.292s slower by the listed lap times.” The earlier failure was a scorer error, not a model error.

| Finding | Luna output | Recorded evidence |
|---|---|---|
| Correct timing caveat | “cannot show where that 2.292s was gained” | All 14 supplied segment timing rows contain zeros. They cannot allocate the measured whole-lap gap. |
| Reversed throttle comparison | “reaches full-throttle duration less often (47.6% versus 42.1%)” | At Paddock Hill, A’s full-throttle share was **higher** than B’s, not lower. |
| Unsupported event sequence | “Both laps lift at 471m and return to full throttle at 458m” | At Druids, 458 m precedes the lift by 13 m. That first full-throttle event cannot establish recovery after the lift. |

The claim audit emitted 42 checks: 15 supported, 2 incorrect, 25 ungraded. Fourteen supported checks merely matched the supplied numeric segment deltas. **Do not interpret these counts as overall coaching accuracy.** The deterministic rules recognize a subset of English phrasings; unmatched text is not a pass. The report does not assess setup recommendations, generalization to other circuits, or whether following the advice improves lap time.

## Reproduce

On macOS, connect ChatGPT Subscription in the RaceIQ instance whose data directory will supply the account. From the repository root:

```sh
EVAL_RACEIQ_ACCOUNT_DIR="/path/to/connected/raceiq/data" bun run ai:model-eval --compare-luna
```

The launcher creates and removes a separate temporary fixture database. Each run binds the two recorded laps to the Compare Engineer’s pair and segment tools. No user laps are graded. Each JSON result records lap order, requested and observed model, tool calls, and either a failure or the selected priorities, final report, and audit. Missing or unexpected model identity, incomplete generation, unsupported claims, and failed checks produce a nonzero exit.

Focused checks: `bun test apps/backend/test/unit/ai/evals/compare-claims.test.ts apps/backend/test/unit/ai/evals/model-eval-datasets.test.ts --timeout 60000` (10 passed). The scorer regressions cover reversed labels, contradictory verdicts, the two observed coaching errors, and invented segment gains.

## Lap Analysis Chat and Driver Coach

Live `gpt-6-luna` passed 11/11 checks through the production chat routes on one recorded ACC Brands Hatch lap pair. Both agents called `get_corner_coaching` before answering each technique question. The tool selected the reference and calculated the instruction; Luna explained how to test it.

| Scenario | Lap Analysis Chat | Driver Coach |
|---|---|---|
| Lap 2, Clark Curve braking | Try 14 m earlier | Try 14 m earlier |
| Faster lap 3, Surtees entry, driver asks to go wider | Try 5.1 m tighter, not wider | Try 5.1 m tighter, not wider |
| Single lap, no matching line | Repeat existing line unchanged | Repeat existing line unchanged |
| Position channels removed | No line change suggested | No line change suggested |
| Braking with positions removed | Brake cue still available | Brake cue still available |
| Drill proposal and later confirmation | Not applicable | No write on proposal; one drill after confirmation |

Earlier runs exposed two errors: Driver Coach confused the displayed lap number with its database ID, and Luna repeated 5.1 m as 1.5 m. The server now resolves an explicitly numbered lap within the active branch and returns a ready-to-use instruction for the named corner.

Reproduce with `bun run ai:model-eval --coaching-luna` using a connected ChatGPT Subscription account. This is one fixture and one passing run, not a general accuracy estimate or proof of a faster line. Removing positions preserved braking advice but changed its estimated distance from 14 m to 28 m; those estimates are not interchangeable.
