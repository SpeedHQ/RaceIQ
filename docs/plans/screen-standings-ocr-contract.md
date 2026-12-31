# Standings from the screen: contract

Status: approved 2026-12-31. Task B0 decides whether each game goes ahead.

Plans: [backend and desktop shell](screen-standings-ocr-backend-plan.md) · [UI](screen-standings-ocr-ui-plan.md) · ADR: [0038](../adr/0038-read-standings-from-the-screen.md)

## Outcome

RaceIQ reads the in-game standings board so the Race Engineer can talk about cars that telemetry does not describe.

| Game | Telemetry already gives | The board adds |
|---|---|---|
| Forza Motorsport (`fm-2023`) | player position | gap, name and position of the car ahead and behind; penalties if readable |
| AC Evo (`ac-evo`) | player position; gap to the nearest car ahead and behind on track | race positions, names, gaps to the other cars shown, penalties |

Not included: other games, storing board data with a session, rival lap times, pit stops, the Forza leader's gap, and non-Windows capture.

## Flow

```mermaid
flowchart LR
  A[Capture game window] --> B[Crop board]
  B --> C[OCR changed rows]
  C --> D[POST rows]
  D --> E[Validate]
  E --> F[Gap trend and race field]
  F --> G[Race Engineer]
```

Capture and OCR run in the desktop shell. Validation runs in the backend. Only text leaves the shell, except for the setup snapshot, which stays in backend memory.

## Board facts

Known from screenshots and one race video of each game:

| | Forza | AC Evo, Realtime Leaderboard page |
|---|---|---|
| Rows | leader, car ahead, player, car behind; when the player leads, the player and three cars behind | three cars ahead on track, player, three behind |
| Row order | race position | order on track, so positions can read 12, 2, 3, 4, 5, 13, 6 |
| Player's gap | `--` | `+0.0`, or a lap time just after crossing the line |
| Car ahead | `+` | `-` |
| Car behind | `-` | `+` |
| Penalty | Penalties column, red seconds such as `+0.30`; one screenshot shows a distance, `0.009 MI` | red box right of the row, such as `+5.0s`, or `DT` for a drive-through |
| Also shown | crown, pit stops or a wrench icon | car number, brand logo, purple name on some cars, white `P` box that moves the penalty box right |
| Color of gaps | white | green ahead, red behind |
| Gap cell after a car crosses the line | gap | that car's lap time, such as `01:18.831`, for a few seconds |

Assumed until task B0 checks it: that these rules always hold, that the layout scales with window size, how gaps of a lap or over a minute are written, when Forza shows a penalty as a distance and what it means, that a purple AC Evo name means a car on another lap, and that an AC Evo penalty box means time still to be added.

The TypeScript definitions are in `packages/shared/telemetry/live/screen-standings.ts`. If they differ from this document, fix both.

## Settings

Added to the display settings:

```ts
type ScreenStandingsGame = "fm-2023" | "ac-evo";
type ScreenStandingsSettings = Record<ScreenStandingsGame, {
  enabled: boolean;                 // default false
  region: NormalizedRect | null;    // whole board; null until chosen
}>;
/** Fractions of the captured window, 0..1. */
interface NormalizedRect { x: number; y: number; width: number; height: number }
```

The AC Evo region includes the penalty boxes, which sit outside the main table. AC Evo lets the driver move the leaderboard, so its place is never assumed: the default region is only a starting point. Each game has one fixed region shape, because rows and columns are cut at fixed ratios.

## Endpoints

The shell and the client use the backend's existing loopback server and access checks.

| Operation | Caller | Purpose |
|---|---|---|
| `GET /api/live/screen-standings/config` | shell, every 2 s | `ScreenStandingsConfig`: the live game, `capture`, its region, and the pending snapshot and test, or null for each |
| `POST /api/live/screen-standings/reads` | shell, at most 2 per second | one `ScreenStandingsRead`; returns `{ capture }`, so the shell stops on its next read when the gate closes |
| `PUT /api/live/screen-standings/snapshot/:requestId` | shell | PNG of the window, at most 10 MB |
| `POST /api/live/screen-standings/snapshot` | client | body `{ gameId }`; returns `{ requestId }` |
| `GET /api/live/screen-standings/snapshot/:requestId` | client | PNG, or 404 until it is ready |
| `POST /api/live/screen-standings/snapshot/:requestId/test` | client | body `{ gameId, region }`; returns `{ testId }`. The config response carries the pending test to the shell |
| `PUT /api/live/screen-standings/tests/:testId` | shell | a `ScreenStandingsRead` made from that snapshot |
| `GET /api/live/screen-standings/tests/:testId` | client | the read, or 404 until it is ready |
| `PUT /api/live/screen-standings/problem` | shell | body `{ problem }`: `unsupported`, `capture-failed`, `window-not-found`, or null when it is solved |
| `GET /api/live/screen-standings/status` | client | `ScreenStandingsStatus` |

`capture` is true only while the reading gate below is open. Bad bodies return 400, an unknown snapshot id 404, and an oversized snapshot 413. The backend keeps one snapshot and one test, and drops them after 5 minutes. The shell keeps its copy of the latest snapshot in memory for the same time, so a test needs no second capture. An unknown test id returns 404.

```ts
interface ScreenStandingsRead {
  version: 1;
  gameId: ScreenStandingsGame;
  sequence: number;        // increases by one per read; restarts at 0 with the shell
  capturedAgoMs: number;   // capture age when sent, so clocks need not match
  rows: ScreenRow[];       // top to bottom
}
interface ScreenRow {
  position: OcrText | null;
  name: OcrText | null;     // null when not read this time; names are read every other time
  gap: OcrText | null;
  carNumber: OcrText | null; // AC Evo only
  gapColor: "green" | "red" | null; // AC Evo only; null when unclear
  penalty: OcrText | null;  // null when the cell is empty
  offLap: boolean | null;   // AC Evo purple name; null when unknown, always null for Forza
  isPlayer: boolean | null; // the row the game highlights as the player: red position cell in AC Evo, blue text in Forza
}
interface OcrText { text: string; confidence: number } // trimmed text; confidence 0..1

interface ScreenStandingsStatus {
  state: "off" | "needs-region" | "waiting-for-race" | "reading" | "unreadable" | "unsupported" | "capture-failed" | "window-not-found";
  gameId: ScreenStandingsGame | null;
  latest: ScreenStandings | null;
}

interface ScreenStandings {
  gameId: ScreenStandingsGame;
  playerPosition: number;
  playerPenalty: ScreenPenalty | null;
  cars: ScreenCar[]; // accepted rows other than the player and the Forza leader row
}
interface ScreenCar {
  position: number;
  name: string | null;
  side: "ahead" | "behind"; // on track for AC Evo, in the race for Forza
  gapS: number | null;      // >= 0; null when only the penalty was readable
  penalty: ScreenPenalty | null; // null when none is shown or it cannot be read
  offLap: boolean | null;
}
```

```ts
/** A distance is never converted to seconds. */
type ScreenPenalty = { kind: "time"; seconds: number } | { kind: "drive-through" } | { kind: "distance"; value: number; unit: "mi" | "km" };
```

Forza example: player position 9, `+0.1` on row 8 and `-0.2` on row 10 gives position 8, `DriverAhead12`, ahead, 0.1 and position 10, `DriverBehind34`, behind, 0.2.

AC Evo example: player position 4 gives, among others, position 3, `Alex Example`, ahead, 0.3; position 5, behind, 10.1; and position 12, `Sam Sample`, ahead on track, 16.6, with a 5.0 s penalty.

## When RaceIQ reads

Telemetry decides when to read, not the picture. The gate is open only when all of these are true:

- the setting is on and a region is set for that game;
- the latest packet has `IsRaceOn` 1. For AC Evo this means the game status is live, not paused, replay or off;
- that packet is less than 1 second old;
- `RacePosition` is above 0, and AC Evo's session type is a race.

The backend checks the gate again for every read it receives and ignores reads that arrive while it is closed. Closing the gate clears all accepted cars at once, so nothing from before a pause, menu, loading screen or replay is spoken after it. When it opens again, rule 8 needs two agreeing reads before a gap is used.

The validation rules still apply while the gate is open, because the board can be hidden or covered during live driving.

## Validation rules

1. A gap must match `^[+-]\d{1,3}\.\d$` with confidence >= 0.8. The recognizer may only output characters that the cell can contain, which removes stray symbols before the sign. Digits are never repaired or guessed.
   - Forza: the sign must be read. `+0.0` and `-0.0` are allowed on either side.
   - AC Evo: at low resolution the sign is often lost, so the side comes from the gap color and the row's place above or below the player. Both must agree, and a sign that was read must agree too.
   - AC Evo: a lap time in the gap cell means no gap for that read. It is not an error.
2. A position must match `^\d{1,2}$` with confidence >= 0.7. Two rows with the same position reject the whole read.
3. The player's row is the one whose position equals telemetry `RacePosition`. In AC Evo its position cell must be red and its gap `+0.0` or a lap time. No such row rejects the whole read.
4. Forza: positions must increase down the board. Ahead is position - 1 with `+`; behind is position + 1 with `-`.
5. AC Evo: signed gaps must increase down the board. A row that breaks this is dropped.
6. AC Evo: when telemetry has a gap for the nearest car on a side, the nearest board row must agree within 0.5 s. Otherwise that side is dropped.
7. An AC Evo penalty must match `^\+\d{1,3}\.\ds$` or `^DT$`, and is found by its red box, not a fixed place, with confidence >= 0.6 to count as a vote in rule 9. A Forza penalty must match `^\+\d{1,3}\.\d{2}$`, or `^\d{1,2}\.\d{3} ?(MI|KM)$` for a distance, with the same confidence.
8. Gap outliers: fit a line through the car's last 5 accepted gaps, at most 5 s old. A read more than 0.5 s off that line is held, and accepted only if the next read is within 0.3 s of it. With fewer than 3 accepted gaps, two reads in a row must agree within 0.3 s. A held or rejected gap is never replaced by the predicted one.
9. Names and penalties are voted on over the last 10 reads of that position in Forza, or of that car number in AC Evo. A car number needs two reads in a row, and must not be used by another row, because `1` and `11` are easily confused. Reads without a name are skipped for the name vote. Reads below confidence 0.6 do not vote; the others count by their confidence. Names are compared without spaces and punctuation, and the most confident spelling is shown. A result needs at least 2 votes, 60% of the total weight and an average confidence of 0.8. Otherwise the name is null and the engineer uses the position, or the penalty is null.
   - Two reads in a row that agree on a different name, a different penalty or an empty penalty cell restart that vote, so a real change is not outvoted by old reads.
   - Penalty distances can change between reads, so only the presence of a penalty is voted on; the latest valid distance is kept.
10. A car with no accepted read for 3 s is removed. The engineer never speaks an old gap as current.
11. A `RacePosition` change, session restart or stream change clears everything.

## What the engineer may say

- **Race gap:** only for position - 1 on the ahead side or position + 1 on the behind side, and never when `offLap` is true.
- **On-track gap:** for any other car, always described as on track. A car that is ahead on track but behind in the race is traffic, not a rival.
- **Penalty:** stated with the car. A distance is given only as "has a penalty", without an amount. A drive-through is named as such. For time penalties only: if the car ahead in the race has a penalty larger than its gap, the engineer says the player is inside it. If the player has a penalty larger than the gap behind, the engineer warns that the position is at risk.
- **Callout:** one for each new penalty on the car ahead or behind in the race, or on the player. Other penalties are given only when asked for.

The Forza leader row is ignored unless it is also the car ahead, because one screenshot cannot show which car its gap refers to.

## Trend

AC Evo keeps its telemetry gaps for the trend, which are finer than 0.1 s. Forza uses the board: screen gaps are the last source in the [gap trend](gap-trend-contract.md) precedence. The wire shape does not change, and `carId` is `screen:<position>`; a position change starts a new trend.

A 0.1 s step is too coarse for the normal limits. Screen gaps use a 60 s window, a 30 s minimum span and a stable limit of 0.004 s/s.

## Acceptance criteria

| ID | Criterion |
|---|---|
| A1 | With the Forza example board and player position 9, the engineer answers a gap question with 0.1 s ahead and 0.2 s behind, and both names |
| A2 | An accepted gap reaches the engineer within 1.5 s of appearing on screen |
| A3 | On the labelled screenshot set, no wrong numeric gap is published, and at least 95% of readable gaps are |
| A4 | A steadily closing gap is reported as closing; a constant gap is never reported as closing or opening |
| A5 | With the setting off, or outside a live race in that game, nothing is captured |
| A6 | The driver can move and resize the board box, and see what RaceIQ reads from it before saving |
| A7 | Capture and OCR use under 3% of total CPU on average, with no measurable frame rate loss in either game |
| A9 | With the AC Evo example board and player position 4, the engineer gives 0.3 s to P3 and 10.1 s to P5, and describes P12 as traffic |
| A10 | The engineer answers who has a penalty, with its time or type, and gives the penalty callout once |
| A11 | AC Evo gaps, trend and callouts from telemetry are unchanged when the setting is off or the board is unreadable |
| A12 | On the labelled race clips, voting at least halves wrong names compared with single reads, and loses at most 5% of correct ones |
| A8 | No image or rival name is written to disk or sent off the PC by this feature |

A8 does not cover the driver's own AI provider: names in an engineer answer reach it as other games' names do today.

## Edge cases

| ID | Case | Expected |
|---|---|---|
| E1 | Player leads or is last | the missing side is null and the engineer says there is no car there |
| E2 | Board hidden or covered while driving | null after 3 s; status `unreadable` |
| E27 | Pause, menu, loading screen, replay, or between sessions | the gate closes, all cars are cleared at once, capture stops; status `waiting-for-race` |
| E28 | A read taken just before a pause arrives after it | ignored |
| E29 | The game still reports live while a menu or replay covers the board | rejected by the validation rules; status `unreadable` |
| E3 | Lapped car or other text in the gap column | that side is null |
| E4 | Lost sign or decimal point, such as `0-7` or `07` | rejected |
| E5 | Overtake while telemetry and the board disagree | nothing is published until they agree |
| E6 | Crown next to the name | not part of the name |
| E7 | Window resized or resolution changed | region scales; if unreadable for 30 s, status asks for a new region |
| E8 | HDR | tone-mapped before OCR; if unreadable, status says so |
| E9 | Game window closed or minimized | capture stops and resumes when it returns |
| E10 | Shell restarts, or a read arrives late | `sequence` 0 starts a new series; older reads are ignored |
| E11 | Not Windows, or not the desktop app | status `unsupported`; the setting is disabled with a reason |
| E13 | AC Evo board on another page | no red player row, or colors do not fit: rejected, status `unreadable` |
| E14 | AC Evo car a lap down next to the player | on-track gap only |
| E15 | Penalty served or removed | cleared after two reads without it |
| E16 | Penalty box appears while the gap is unreadable | the penalty is still accepted if position and penalty are valid; it needs no gap |
| E17 | Forza player leads, with three cars behind | position 2 is the car behind; there is no car ahead |
| E18 | Forza penalty distance changes every read | one callout when it appears, not one for each change |
| E19 | One misread gap, such as `10.1` read as `16.1` | held, then dropped when the next read is back on the trend |
| E20 | Real gap jump, such as a spin or pit stop | published on the second agreeing read |
| E21 | Another car takes a position that already has a voted name | the vote restarts after two agreeing reads; the old name is not kept |
| E22 | Forza mini leaderboard interval set to distance | gaps rejected; status `unreadable`, and the settings text tells the driver to choose the time interval |
| E23 | AC Evo shows lap times in the gap cells | the rest of the board is still used; those gaps expire under rule 10 until the gap returns |
| E24 | AC Evo car in the pits with a penalty | the penalty is still found next to the `P` box |
| E25 | Driver moves the AC Evo leaderboard after setup | rejected, not misread; status `unreadable` within 30 s, and the driver is offered the board area dialog |
| E26 | Box is slightly off the board | **Test** shows missing or wrong rows before saving; during a race the validation rules still apply |
| E12 | Model missing or fails to load | status `capture-failed`; telemetry and the rest of the engineer keep working |

## End-to-end scenarios

| ID | Setup and action | Covers |
|---|---|---|
| T1 | Real backend, recorded Forza and AC Evo race replays, reads posted in step with it; ask the engineer for gaps and check callouts | A1, A4, A9, A10, A11, E1, E3, E4, E5, E10, E13, E14, E15, E16, E17, E18, E19, E20, E21, E22, E23, E24, E25, E27, E28, E29 |
| T2 | Windows: a test window shows the labelled screenshots; the real shell captures, reads and posts to a real backend, then plays the labelled race clips | A1, A2, A3, A9, A10, A12, E2, E13, E6, E7, E9, E12 |
| T3 | Browser: turn the setting on, move and resize the box on a snapshot with the mouse and the keyboard, test it, save, reload | A5, A6, E11, E26 |
| T4 | Windows with each game: one full race, SDR and HDR, with CPU and frame rate measured with the feature on and off | A2, A7, E2, E8 |
| T5 | T2 run with the data directory and outbound connections checked afterwards | A8 |

T4 needs a Windows PC with both games. Until it passes, the feature is not complete.
