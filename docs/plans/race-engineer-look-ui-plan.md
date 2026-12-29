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
| L7 | The collapsed sidebar uses the mockup's icon style. New users start collapsed; a saved choice is kept. |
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
