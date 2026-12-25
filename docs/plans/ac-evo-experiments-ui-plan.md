# AC Evo experiments UI plan

Status: implemented. See [Completion](ac-evo-experiments-contract.md#completion) for results; M1 is still open.

Contract: [shared behavior and API](ac-evo-experiments-contract.md)

Backend plan: [server work](ac-evo-experiments-backend-plan.md)

ADR: [Decision record](../adr/0025-server-owned-experiment-runs.md)

Outcome: a driver can start with any car, always knows the next step, and can follow a test from the page or the game overlay.

## Wireframes

The [wireframes](ac-evo-experiments.html) use RaceIQ's theme and controls. They set layout, order and wording.

| Screen | Purpose |
| --- | --- |
| [W1](ac-evo-experiments.html#w1) | Experiment list with an open run, and the empty state |
| [W2](ac-evo-experiments.html#w2) | New experiment, with every car selectable and **Add later** |
| [W3](ac-evo-experiments.html#w3) | Checklist for a workspace without a base |
| [W4](ac-evo-experiments.html#w4) | Run panel: waiting, recording, paused and complete |
| [W5](ac-evo-experiments.html#w5) | Setups with game folder status and start actions |
| [W6](ac-evo-experiments.html#w6) | Clickable overlay widget, its states and the menu tab |
| [W7](ac-evo-experiments.html#w7) | New experiment at 360 px |

## Behavior

### Start flow (W2, W7)

- List recently driven car and track pairs first. Show setup counts beside names, without disabling anything.
- Track options are exact layouts.
- Preselect the most recently saved exact match. A setup from a shared layout folder is labeled with its folder, not presented as an exact match.
- **Add later** is preselected when there is no match.
- Dropping a file fills in the car when known and keeps the chosen track.
- Text beside the create button names what is missing. Do not rely on a tooltip.
- ACC uses the same form. F1 keeps `NewF1ExperimentModal`.

### Workspace (W3, W4)

- Show the checklist only when a Setup-focus experiment has no base. Driver focus goes straight to the run panel, with **Add setup** as a secondary action.
- Poll setup candidates only while the checklist or run panel is visible.
- After a base is chosen, move focus to **Start run**.
- Announce state changes through a polite live region. Do not announce every telemetry update.
- Navigating away never ends a run. Remove the activation query and unmount cleanup.
- Show a changed setup file with **Save as new version** and **Restore original**.
- When unassigned laps exist after confirmation, offer **Add 2 laps to v3**.
- Verdict text comes from the contract. Below 3 clean laps, show "Not enough laps to compare".

### Overlay (W6)

- Add `experiment` to `OVERLAY_WIDGETS`, with a default size of 420 × 210. It is available only for AC Evo.
- Add `experiment` to `INTERACTIVE_OVERLAY_WIDGETS` and to its copy, `INTERACTIVE_WIDGETS`, in the desktop host. The host already makes only those areas clickable and keeps the game in the foreground.
- Show **I've loaded it** while waiting, **Resume** while paused, and **End run** while a run is open. **End run** asks for confirmation in the widget (X17). Disable buttons while a request is pending, and show failures in place (X18).
- Use the same actions and labels in the widget and the menu tab.
- Outside edit mode, hide the widget when there is no open run. Show an ended run for 30 seconds.
- Add an **Experiment** tab to `OverlayMenu`. Select it by default when a run needs an action.
- Offer the widget once after the first AC Evo run starts. Keep the dismissal in existing UI settings.
- Keep the widget buttons and the menu tab out of a release until M1 passes.

## Tasks

| ID | Deliverable | Write scope | Needs | Criteria |
| --- | --- | --- | --- | --- |
| U1 | Run panel, open-run banner and live state | `packages/setups/ui/tunes/ExperimentWorkspace.tsx`, new `packages/setups/ui/tunes/run/`, `ExperimentList.tsx`, `ExperimentTable.tsx`, `apps/client/src/hooks/experiments.ts`, `useWebSocket.ts` | B1: shared types | A8, A10, A12, A15, A17–A19 |
| U2 | Start flow, setup source step, checklist and Add base | `NewExperimentModal.tsx`, `SetupFilePicker.tsx`, `AddBaseModal.tsx`, new `packages/setups/ui/tunes/start/`, `apps/client/src/hooks/setup-queries.ts` | U1: checklist slot in workspace | A1, A2, A4–A6, A13, A16 |
| U3 | Setups page status and start action | `packages/setups/ui/setup-tune/`, `packages/setups/ui/tune/browser/` | U2: start flow accepts an initial setup | A3, A6, A13 |
| U4 | Interactive overlay widget and menu tab | `packages/overlays/`, `apps/desktop/src-tauri/src/overlay.rs` | B1: shared types | A10, A15, A20 |
| U5 | Messages, stories, user guide and release notes | `apps/client/messages/`, setup and overlay message contracts, `ExperimentFlow.stories.tsx`, `user-docs/guides/experiments.md`, `UNRELEASED.md` | U1–U4: final English copy | A6 |

- U1 owns `packages/setups/contracts/` and `apps/client/src/features/setups-host.tsx`. U2 and U3 pass their needs to U1.
- U1 and U4 can start together with fixtures that match the contract. Fixtures never become production fallbacks.
- File reading, base64 conversion and validation now live in both `NewExperimentModal` and `ImportSetupFile`. U2 moves them into one helper, which U3 uses.
- Add every message to all 16 locale files through the `locale-translator` flow.
- Use existing `Dialog`, `SearchSelect`, `Button`, `Badge` and table components. Navigation uses TanStack Router.

## Edge cases

| Cases | Owner and display |
| --- | --- |
| X1–X4, X14 | U2: inline reason in the setup step or checklist |
| X5–X7 | U2 and U3: actual filename, or why copying is unavailable |
| X8, X9, X11, X12, X15 | U1 and U4: current state, never an old count |
| X10 | U1: name the open experiment and link to it |
| X13 | U1 and U4: refetch and compare revisions |
| X16 | U1: "The original file was not saved" with no restore button |

## Verification

Use shared scenarios E1–E14 in the real app. Extend the existing experiment E2E files, `packages/setups/test/e2e/catalogue.spec.ts` for W5, and `packages/overlays/test/e2e/` for W6.

Compare the running screens with W1–W7 at desktop width and 360 px. Check keyboard order, visible focus, dialog focus return and screen-reader names.

M1 is a user check on Windows with AC Evo running. An automated overlay-page test does not replace it.
