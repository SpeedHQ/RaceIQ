# Standings from the screen: UI plan

Status: approved 2026-12-31. Task B0 decides whether each game goes ahead.

Contract: [shared contract](screen-standings-ocr-contract.md) · [Backend and desktop shell plan](screen-standings-ocr-backend-plan.md) · ADR: [0038](../adr/0038-read-standings-from-the-screen.md)

Types, criteria (A), edge cases (E) and scenarios (T) are defined in the contract.

## Scope

The same setting for Forza and AC Evo in the Games settings, saved separately for each game. No new page, and no new live widget: the existing gap trend display picks up the data.

## Behavior

- **Read standings from the screen:** a switch, off by default, with one line saying that RaceIQ reads the standings board and keeps no images.
- **Choose board area:** opens a dialog with a snapshot of the game window. The driver drags a box around the whole board, header included, and saves. For AC Evo the dialog asks for the Realtime Leaderboard page and for space on the right for penalty boxes. Number fields give the same control from the keyboard.
- **Preview:** shows the accepted cars with position, name, gap and penalty, or the reason nothing is read.
- Each status in the contract has its own short message. `unsupported` disables the switch and says why.
- If no snapshot arrives within 10 s, the dialog says that the game was not found and offers to try again.

## Tasks

| ID | Deliverable | Write scope | Needs | Verification |
|---|---|---|---|---|
| U1 | Switch, status and preview | new component in `packages/settings/ui/settings/`, `GamesSection.tsx`, `setting-index.ts` | B1 | T3 |
| U2 | Board area dialog | new component in `packages/settings/ui/settings/` | B1 | T3 |
| U3 | Text in every supported language | `packages/client-platform/messages/` | U1, U2 text final | i18n check |
| U4 | Browser journey T3 | the settings journey tests | U1, U2, B3 | T3 |

U1 and U2 have one owner. They can be built against contract fixtures while B3 is in progress. T3 must run against the real backend; only the shell is replaced, by a test client that uploads a snapshot and posts reads.

- Use the Hono RPC client and existing controls from `packages/client-ui/`.
- U3: the main session writes English; one translation worker returns the other languages.

## Completion checklist

- [ ] T3 passes for both games: switch on, choose area, preview, reload
- [ ] Every status message has been seen in the browser
- [ ] The area can be set with the keyboard only
- [ ] Desktop and narrow layouts checked
