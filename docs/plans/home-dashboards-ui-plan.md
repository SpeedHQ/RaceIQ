# Home dashboards UI plan

[Contract](home-dashboards-contract.md); sibling [backend plan](home-dashboards-backend-plan.md).

| Task | Deliverable | Owner and write scope | Needs |
|---|---|---|---|
| U0 | Types, tokens, `home-dashboard.css`, `panels.tsx`, `dashboard-format.ts`, container, messages | Coordinator | none |
| U1 | All-games home (H1) | Home agent: `components/home/HomePage.tsx`, `home-page.css` | U0 interfaces |
| U2 | Per-game home (H2, H4) | Game agent: `components/home/GameHomePage.tsx`, `game-home-page.css` | U0 interfaces |
| U3 | Remove replaced components, stories, translations, release note, E1, E2, E4 | Coordinator | U1, U2, B1 |

Edge cases:

- No outline for the latest track: both pages' latest activity card shows no track line. No known sector layout: the line stays white (H3).
- Sector gaps unavailable: the list is replaced by one short explanation; the panel is hidden for free-roam runs (H3).
- Free-roam run as latest: route name, route outline, run sectors, Replay only (H3).
- Session still processing: the processing status replaces lap facts (H3).
- No car image: per-game banner draws the track outline; car rows drop the image column (H2).
- Hidden games are left out of the games strip.
- Narrow widths use container queries on the workspace, because the nav can collapse (H1, H2).
