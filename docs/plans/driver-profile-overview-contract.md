# Driver profile overview: contract

Plans: [backend](driver-profile-overview-backend-plan.md) · [UI](driver-profile-overview-ui-plan.md)

Status: implemented, both steps.

## Outcome

The Driver page opens with the view shown in section 04 of
<https://getraceiq.com/features/progression>: career record, six-trait style
fingerprint, 90-day movement per trait, one strength and one next focus. Every
number is measured from the driver's own laps in the selected game. A trait
without enough evidence reads "Not measured", never zero.

The page is reorganised around that view, in this order: career record, style
fingerprint, Strength and Next, what to work on, pace trend, AI summary,
collapsed details.

Delivery has two steps, each shippable alone:

1. **Overview and page rework.** New endpoint, one 90-day period for all headline
   numbers, repeated AI and trend cards removed.
2. **Grounded AI advice.** The AI summary uses the same traits and faults the
   page shows, and may suggest actions for them.

Out of scope: period filters, a cross-game profile, AI-generated scores, and
detector changes.

## Endpoint

`GET /api/drivers/profile/overview`, header `X-Game-Id` required.

- Missing or invalid header: `400 { "error": string }`, matching `/api/drivers/profile`.
- No laps: `200` with zero career totals, every trait unmeasured, `strength` and `next` null.
- Reads cached and aggregated data only. It never decodes telemetry or calls a model.
- Separate from `DriverFingerprint`, so persisted AI runs and their pool keys do not change.

```ts
export type DriverTraitId =
  | "braking" | "trail-braking" | "throttle"
  | "consistency" | "tyre-management" | "racecraft";

export type DriverTraitUnavailableReason =
  | "not-enough-evidence" | "not-analysed" | "unsupported-by-game";

export interface DriverTraitWindow {
  /** Integer 0-100; null when unmeasured. */
  score: number | null;
  /** Units named by `DriverTrait.sampleUnit`. */
  samples: number;
}

export interface DriverTrait {
  id: DriverTraitId;
  sampleUnit: "laps" | "sessions" | "races";
  current: DriverTraitWindow;
  previous: DriverTraitWindow;
  /** current.score - previous.score; null when either is null. */
  delta: number | null;
  /** Set exactly when current.score is null. */
  unavailableReason: DriverTraitUnavailableReason | null;
  /** Largest contributing detector in the current window. */
  topDetector: { id: string; label: string; lapsAffected: number; lapsChecked: number } | null;
}

export interface DriverProfileOverview {
  version: 1;
  gameId: GameId;
  career: {
    laps: number;
    drivenSeconds: number;
    /** Null when no driven track has a known length. */
    distanceMeters: number | null;
    /** Laps included in distanceMeters; below `laps` means a partial distance. */
    distanceLaps: number;
    circuits: number;
    sessions: number;
    /** Sessions still being added to or removed from these totals. */
    pendingSessions: number;
  };
  windows: {
    current: { from: string; to: string };
    previous: { from: string; to: string };
  };
  /** Both windows, except `currentAnalysedLaps`: the laps `faults` were read from. */
  coverage: { eligibleLaps: number; analysedLaps: number; currentAnalysedLaps: number };
  /** Always six, in DriverTraitId order. */
  traits: DriverTrait[];
  strength: DriverTraitId | null;
  next: DriverTraitId | null;
  /** At most five; see "What to work on". */
  faults: DriverProfileFault[];
  pace: DriverPaceTrend;
}

export interface DriverProfileFault {
  /** Detector id. The client owns its translated label. */
  id: string;
  trait: DriverTraitId | null;
  lapsAffected: number;
  lapsChecked: number;
  /** Median measured loss per affected lap; null when never quantified. */
  medianTimeLossS: number | null;
}

export interface DriverPaceWindow {
  paceLaps: number;
  /** Median gap to the driver's own best for the same car and track. */
  medianPacePct: number | null;
  /** Valid laps / eligible laps, 0-1. */
  cleanRate: number | null;
}

export interface DriverPaceTrend {
  current: DriverPaceWindow;
  previous: DriverPaceWindow;
  /** Negative is faster. */
  paceDeltaPct: number | null;
  cleanRateDelta: number | null;
  paceDirection: TrendDirection;
  /** Oldest first, 7-day buckets ending at `now`, covering both windows. Empty weeks have paceLaps 0. */
  weeks: { from: string; paceLaps: number; medianPacePct: number | null }[];
}
```

Types live in `packages/shared/racing/driver-profile/overview.ts`. The backend
plan owns that file.

## Windows

- Current: `[now - 90 d, now)`. Previous: `[now - 180 d, now - 90 d)`. UTC, by lap `createdAt`.
- `now` is injected into the pure builder.
- `coverage` spans both windows, matching what the analyse action processes.
- The client refetches the overview while `pendingSessions` is above zero.
- Eligible laps: driver-owned laps from the existing profile scope that pass
  `isPaceLap`. Dirty laps count, because faults on them are evidence.

## Trait scores

| Trait | Score | Minimum per window |
| --- | --- | --- |
| Braking | Fault score over `tire-lockup-*`, `driving-brake-traction-loss`, `driving-late-braking-overshoot`, `driving-coasting`, `driving-brake-drag` | 10 checked laps |
| Trail braking | Brake zones carried into steering / all brake zones, x 100, from `driving-trail-brake` | 10 laps with brake zones |
| Throttle application | Fault score over `tire-spin-*`, `driving-throttle-traction-loss`, `driving-early-throttle`, `driving-binary-throttle`, `driving-throttle-micro-lifts` | 10 checked laps |
| Consistency | Median of per-session `repeatabilityStats` consistency; sessions need 3 or more valid pace laps on one car and track | 3 sessions |
| Tyre management | Fault score over `tire-overheat-*`, `tire-core-overheat-*`, `tire-wear-imbalance`, `driving-understeer-scrub`, `driving-oversteer-slide` | 10 checked laps |
| Racecraft | Races finished at or ahead of the grid position / races with both positions known, x 100 | 5 races |

**Fault score.** Each checked lap takes a penalty equal to its worst listed
finding: info 1/3, warning 2/3, critical 1, none 0. Score is
`100 x (1 - mean penalty)`, rounded. Worst-per-lap avoids the near-100 scores
that averaging many rarely firing detectors would produce.

**Checked lap.** Has current-version cached insights, and at least one of the
trait's detectors is available. Unavailable detectors never count as clean.

**Trail braking is descriptive.** More is not always better. It has a score and
a delta, but cannot be the strength or next focus, and its delta has no
good/bad colour.

**Racecraft needs a native grid position.** Only F1 25 supplies one today.
Other games return `unsupported-by-game`. Do not infer a grid slot from
telemetry.

**Reason precedence** when the score is null: `unsupported-by-game`; then
`not-analysed` when analysing the remaining eligible laps could reach the
minimum; then `not-enough-evidence`.

## Strength and next

- Candidates: measured traits except trail braking. With fewer than two, both are null.
- `strength`: highest score. `next`: lowest score. Ties use trait order.
- All candidates equal: both null.
- Strength copy comes from the trait's `delta`: points up, points down, or no
  change. With no previous score it reads "New". It never names a fault.
- Next copy comes from `topDetector`. No AI, no invented cause.

## Style fingerprint graph

- One axis per measured trait, in trait order. Axes run from 0 to 100.
- Each label shows the trait, its current score and its delta, or "New".
- Unmeasured traits get no axis. Each is named below the graph with its reason.
- Fewer than three measured traits cannot form a shape: show no graph, and list
  all six traits as text with their score or reason.
- The previous-period outline is drawn only when every trait on the graph has a
  previous score. A missing score is never drawn as 0.

## What to work on

- Source: current-window checked laps, ranked by the existing `rankWeaknesses`
  rules. Descriptive detectors stay excluded.
- Faults with a measured time loss come first, then the rest by frequency and
  severity. The two groups are never merged into one invented score.
- `lapsChecked` counts only laps where that detector was available.

## Pace trend

- Pace is relative to the driver's own best on the same car and track, as in the
  existing trend. The benchmark uses all recorded laps.
- Direction keeps the existing 0.25 percentage-point threshold. Fewer than 10
  pace laps in either window gives `unavailable`.
- Consistency appears only as a trait, so the page has one consistency number.

## Grounded AI advice (step 2)

Today's prompt deliberately sees trend numbers only and forbids advice. Step 2
relaxes that rule, within these limits:

```ts
export interface DriverProfileSummary {
  headline: string; // 1-80 characters
  summary: string; // 1-600 characters
  advice: { faultId: string; action: string }[]; // 0-3 items; action 1-240 characters
}
```

- Input is the `DriverProfileOverview`, so AI text and page share one evidence set.
- Every `faultId` must be in the supplied `faults`, at most once. Otherwise the
  run fails validation; bad items are not silently dropped.
- The model may not invent scores, times, corners, cars or tracks, and never
  changes ranking, Strength or Next.
- Stored runs without `advice` read as an empty list. New output must include it.
  `parseStoredDriverProfileSummary` returns the summary plus `grounded`, which is
  false for those older runs; the page marks them out of date.
- The pool key includes a prompt version, so runs from the old prompt show as
  out of date. No run starts automatically because of the upgrade.
- The page works fully without an AI provider.

## Analysing older laps

`POST /api/lap-insights/backfill` gains optional `gameId` and `since` (UTC
instant). Omitting both preserves current behaviour. The response is unchanged;
clients page with `nextAfterLapId` until it is null.

## Example trait

```json
{
  "id": "braking", "sampleUnit": "laps",
  "current": { "score": 82, "samples": 214 },
  "previous": { "score": 76, "samples": 131 },
  "delta": 6, "unavailableReason": null,
  "topDetector": { "id": "driving-coasting", "label": "Coasting", "lapsAffected": 48, "lapsChecked": 214 }
}
```

## Acceptance criteria

- **AC1** Career totals cover the full history of the selected game only.
- **AC2** Six traits always appear in order, each with a score or a stated reason.
- **AC3** Each delta equals the difference of the two displayed window scores, or is absent.
- **AC4** Strength and next follow the rules above and name measured evidence.
- **AC5** Unsupported, unanalysed and thin evidence are distinct and never shown as 0.
- **AC6** The driver can analyse remaining laps from the page, and the traits update.
- **AC7** Loading the overview decodes no telemetry and makes no model call.
- **AC8** Physics gauges, caveats, AI refresh, run states and run history remain
  available, and saved AI runs still display.
- **AC9** The page is usable at mobile width, by keyboard and by screen reader, in every locale.
- **AC10** All headline numbers use the same 90-day windows. Consistency and AI
  status each appear once.
- **AC11** What to work on lists ranked, measured faults and works without AI.
- **AC12** (step 2) AI advice refers only to faults shown on the page.

## Edge cases

| ID | Case | Handling | AC |
| --- | --- | --- | --- |
| EC1 | No laps | Zero totals, all traits unmeasured, empty-state copy | 2, 5 |
| EC2 | No laps older than 90 days | Scores shown; delta null, reads "New" | 3 |
| EC3 | Lap exactly on a window boundary | Half-open windows; counted once | 3 |
| EC4 | Laps imported without cached insights | `not-analysed` plus the analyse action | 5, 6 |
| EC5 | Stale insight version | Treated as unanalysed | 5, 6 |
| EC6 | Detector unavailable for a game | Left out; trait unmeasured if none remain | 5 |
| EC7 | Track length unknown | Partial distance labelled; null when none known | 1 |
| EC8 | Dashboard summaries pending | `pendingSessions` shown as still updating | 1 |
| EC9 | Backfill fails, is interrupted, or reports failed laps | Error shown; retry resumes because finished laps are cached | 6 |
| EC10 | Game switched during a request | Query key includes game id; no cross-game data | 1 |
| EC11 | Overview request fails | Error with retry; header, session link and Details still work | 8 |
| EC12 | Details request fails | Error inside Details only | 8 |
| EC13 | Laps exist, but none in 180 days | Career shown; traits and pace unmeasured; prompt to drive | 2, 10 |
| EC14 | No faults found | Says none recurred; if no current-window lap was analysed, says that instead | 11 |
| EC15 | Saved run from the old prompt | Summary shown without advice, marked out of date | 8, 12 |
| EC16 | AI cites an unknown or repeated fault | Run fails; previous good summary stays | 12 |
| EC17 | Faults change after an AI run | Advice for a fault no longer listed is hidden; run date shown | 12 |
| EC18 | Fewer than three traits measured | No graph; all six traits listed as text | 2, 5 |
| EC19 | Some graphed traits have no previous score | Previous outline omitted; those labels read "New" | 3, 5 |
| EC20 | Strength fell, or has no previous score | Card says so plainly; no fault shown | 4 |

## End-to-end scenarios

Run against the real server and seeded database, extending
`apps/e2e/tests/seeded/driver/`. The backend owner provides seed data; the UI
owner writes and runs the scenarios after integration.

| ID | Setup and action | Expected | Covers |
| --- | --- | --- | --- |
| E1 | Each seeded driver game; open Driver | Rendered totals, scores, deltas and reasons equal the API response | AC1-5, AC8, EC6, EC7 |
| E2 | Controlled laps in both windows and on their boundary | Exact expected scores, deltas, strength and next | AC3, AC4, EC3 |
| E3 | Laps in the current window only | Scores shown, delta reads "New" | EC2 |
| E4 | Uncached and stale laps; click analyse | Progress shown, then coverage rises and traits update | AC6, EC4, EC5 |
| E5 | Game with no laps | Empty state, no zero scores | EC1 |
| E6 | F1 25 and one other game | Racecraft measured with 5 races; other game says not supported | AC5 |
| E7 | Force overview 500, then backfill 500 | Section error only; retry works | EC9, EC11 |
| E8 | Switch game while the request is delayed | Only the new game's values appear | EC10 |
| E9 | Pending dashboard session | "Still updating" note shown | EC8 |
| E10 | Mobile width, keyboard only | No horizontal overflow; analyse action and Details reachable | AC9 |
| E11 | Seeded laps with known faults, AI not configured | Exact fault order and counts; one consistency number, one AI status | AC10, AC11 |
| E12 | Open Details, then repeat with that request failing | Gauges, caveats and run history appear; failure stays inside Details | AC8, EC12 |
| E13 | Old laps only, then laps with no faults | Correct empty states | EC13, EC14 |
| E14 | Step 2: stub provider returns valid advice, then an unknown fault, then a repeated one | Advice appears on its fault; invalid runs fail and the good one stays | AC12, EC16 |
| E15 | Step 2: seeded old-format run, and a run whose fault has left the list | Old summary shown as out of date; stale advice hidden | EC15, EC17 |
| E16 | Six, five and two measured traits; one trait without a previous score; a strength that fell | Six sides, five sides, then text list; reasons listed; outline omitted; strength copy correct | AC2, AC4, AC5, EC18-EC20 |

Step 1 requires E1-E13 and E16. Step 2 requires E14, E15 and a rerun of E11 and E12.

AC7 is proved by a backend integration test that fails if a telemetry read or
model call occurs.
