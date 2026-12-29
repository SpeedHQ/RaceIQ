# Race engineer look: UI plan

Status: awaiting approval. UI only: no route, API, schema or telemetry change, so there is no backend plan or contract.

Reference: "Your pick" in `docs/mockups/matrix-accent/` (`home.html`, `session.html`, `track.html`); local mockups, not committed.

## Scope

In: Home, Session analyse > Debrief, Track detail > Info, the collapsed sidebar style, and the shared card and dot-number styles they need.

Out: chart drawing (bars, lines, colours, hatching), other session and track tabs beyond the shared page header, light theme, every other page. The mockups are not shipped.

## Acceptance criteria

| Id | Behavior |
|---|---|
| L1 | Cards on the three screens share one background, `#131415`, 22px corners and 14px gaps, on black. Other pages keep their current surfaces. |
| L2 | Headline figures and lap times on the three screens use dot numbers. Screen readers and copied text still get the plain value. |
| L3 | Home on desktop: totals in a left column, game strip and panels on the right, in the mockup order. |
| L4 | Debrief on desktop: the track card stays fully visible on the left while the rest scrolls on the right, to the end of the page. |
| L5 | Track detail Info on desktop: map on the left; figures, sectors, guide and segments as cards on the right. |
| L6 | Below the desktop breakpoint each screen is one column with no sideways scroll. |
| L7 | The sidebar is always a 52px icon rail. Hover or keyboard focus uncovers the names over the page without moving anything. |
| L8 | Charts look the same as before, apart from size and position. Podium blocks stay visible on the new card colour. |

## Tasks

| Task | Deliverable | Files | Needs |
|---|---|---|---|
| T0 | Card tokens, `DotNumber` component with story and unit tests | `theme.css`, `packages/client-ui/src/` and its `exports` | none |
| T1 | Home layout and cards | `components/home/{HomePage,panels}.tsx`, `home-dashboard.css`, `home-page.css` | T0 |
| T2 | Debrief split layout | `packages/session-analyse/ui/SessionDebrief.tsx`, `ui/debrief/*` | T0 |
| T3 | Track detail Info | `packages/tracks-catalogue/ui/track/{TrackDetail,TrackInfoPanel}.tsx` | T0 |
| T4 | Sidebar style and default | `components/AppSidebar.tsx` and the owner of its collapsed state | T0 |
| T5 | Stories, `UNRELEASED.md`, checks, pull request | as needed | T1 to T4 |

## Decisions

- Add a new card token. Changing `--app-surface` would recolour 233 files.
- The per-game home page shares `home-dashboard.css` and `panels.tsx`, so it gets the new cards and numbers. Its layout does not change.
- `DotNumber` draws the digits as SVG and keeps the real text in the DOM, so existing text queries still work.
- Layout uses workspace container widths, as Home does today, because the sidebar can collapse.
- Laps this session, and every other chart, keeps its existing component, markup and styles (`.dash-laps` in `home-page.css` is not edited). Striped bars stay as they are today: they mark invalid laps.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Value missing (`—`), or a character with no dot shape | Show plain text at the same size | L2 |
| Long values such as `1:02:19.328` or five-digit distances | Number shrinks to fit its card | L2, L6 |
| No car image or no track outline | Existing fallback, inside the new card | L3, L4, L5 |
| No sector times | Existing explanation text | L3, L4 |
| Short window, under about 700px high | Track card shrinks with the window; the map scales and sector times stay visible | L4 |
| Text zoom or a narrow workspace on a wide screen | Falls back to one column | L6 |
| Map zoom and drag on Track detail | Behavior unchanged; checked by hand | L5 |

## Validation

| Check | Covers |
|---|---|
| Unit tests: `DotNumber` text, missing and unsupported characters; existing Debrief and Track detail tests | L2, L4, L5 |
| `bun run test:e2e --affected`, including the responsive page cases | L3, L5, L6 |
| Real app on demo data at 1440, 1024 and 390: compare with the mockup, scroll Debrief to the end, switch the sidebar, reload | L1, L3 to L8 |
| Before and after chart crops from the same data | L8 |
| `bun run typecheck`, `bun run lint`, `fallow audit` | all |

No new browser journey: repository rules limit those to one happy path per main journey.

## Risks

- L7 changes the sidebar on every page for new users.
- Track detail has nested scroll areas; the new layout must not trap the page scroll or the map's wheel zoom.

## Compare: Summary and Time loss

UI only. The aligned lap telemetry the page already loads carries every channel below; no route, schema or API change.

### Shared interface

- `COMPARE_BODY_VIEWS` becomes `summary`, `spectate`, `compare`, `time-loss`. A Compare link without a view opens Summary, unless its caller relied on Spectate; those callers pass `view: "spectate"`.
- `LossMap` in `packages/session-analyse/ui/time-loss` takes an optional `overlay`: `{ colors: readonly string[]; labels: ReadonlyMap<number, { text: string; color: string }> }`. `colors` has one CSS colour per aligned point. `labels` is keyed by corner index. Without `overlay` the map is drawn exactly as before.

### Acceptance criteria

- **S1** Summary is the first tab and replaces the Overview popup. Everything the popup showed is on the page.
- **S2** The first screen shows the gap in dot numbers, the corners gained and lost most, both laps with their selectors, the three sector gaps, and the track map. The next cards peek in below.
- **S3** Below it, two uneven columns: gap chart, speed trace, corners by time and biggest loss on the wide side; lap totals and every segment on the narrow side.
- **S4** A grouped toggle beside the map colours it by Time, Speed, Line, Brake, Throttle, Grip, Balance, Fuel or Tire wear. Each mode has a legend and labels its three largest corners.
- **S5** A mode whose channel is missing in either lap is disabled and says the game does not send it.
- **S6** Spectate keeps its layout. Only the tab list changes, and the Overview button goes.
- **T1** Time loss shows a strip of corners on top, the selected corner's card beside the map, and the traces at full width below. It fills the window on wide workspaces.
- **T2** Session analysis, Experiments and Replay keep their current Time loss layout.
- **C1** Below the desktop workspace width both views are one column with no sideways scroll.

### Map modes

| Mode | Difference (A minus B) | Level band | Corner label |
|---|---|---|---|
| Time | existing loss levels | existing | existing |
| Speed | speed | 2 km/h | slowest speed in the corner |
| Line | distance between the lines | under 0.5 m, 0.5 to 1.5 m, over 1.5 m | widest distance |
| Brake | pedal, averaged over about 10 m | 10% | metres later that A starts braking |
| Throttle | pedal, averaged over about 10 m | 10% | average throttle |
| Grip | combined g as a share of each lap's own peak | 8 points | average |
| Balance | slip balance, positive is understeer | 1 degree | average |
| Fuel | fuel used over about 150 m | 2 ml, or the equivalent share for tank-fraction games | fuel used |
| Tire wear | mean wear added since the start of the lap | 0.1 points | wear added |

### Edge cases

| Case | Behaviour | Criteria |
|---|---|---|
| Same lap twice, or no laps picked | existing empty state | S1 |
| Laps equal to the millisecond | neutral wording, no winner colour | S2 |
| Track without corners or sectors | omit those parts, no empty cards | S2, S3 |
| Channel missing or constant zero in one lap | mode disabled | S5 |
| No matching braking point within 80 m | no brake label for that corner | S4 |
| Selected mode disabled after changing laps | fall back to Time | S4, S5 |
| Opponent lap in Le Mans Ultimate | current opponent view stays | S6 |

### Verification

Unit tests in `apps/client/test/unit/compare-page.test.tsx` cover S1, S4, S5 and the fallbacks; the difference maths has its own test. Existing Compare journeys and the responsive cases cover S6, T1 and C1 through the running app; existing session review journeys cover T2.
