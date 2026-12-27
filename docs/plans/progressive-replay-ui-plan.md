# Progressive replay loading: UI plan

Status: approved. Contract: [progressive replay loading](progressive-replay-contract.md). Server: [server plan](progressive-replay-backend-plan.md).

## Scope

The single-lap Replay page first: the loading hook in `packages/client-platform/src/hooks/`, and the replay model and panels in `packages/lap-replay/ui/`. Compare keeps its motion-first loading and can move to parts later.

## Tasks

1. **U1 Show the timeline before the 3D scene.** Creating the scene blocks the page for about 0.28 s in the baseline. Draw the timeline and panels first.
2. **U2 Part loader.** Loads the part under the cursor, then the parts ahead, then the rest. It cancels on leaving and restarts on `409`. Tests use contract-shaped fixtures until the server is ready.
3. **U3 Replay model that grows.** Read the columns in place and append each part. The page does not build an object per frame. The playback clock uses the full lap time from the start, so the timeline does not change length.
4. **U4 Panels.** Map, charts, inputs and 3D scene draw loaded parts and leave gaps elsewhere. The map outline comes from the track, not from the lap.
5. **U5 Loading state.** The timeline shows which stretches are loaded. Findings, sector results and exports show as loading until the summary arrives.
6. **U6 Text.** English first, then all locales.

## Edge cases

Playback at the edge, fast jumps, a failed part, a changed recording and a deleted lap follow the contract table (P4, P5).

## Verification

- Scenarios S1 to S7 in the browser.
- No frame longer than 50 ms caused by appending a part to an F1 lap.
- Accessibility: loading progress is announced once, not per part.
- Screenshot case for a half-loaded replay in `RESPONSIVE_PAGES`.
- Page timing before and after with the baseline method (P2, P3).
