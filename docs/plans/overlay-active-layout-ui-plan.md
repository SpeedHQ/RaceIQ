# Active overlay layout per game: UI plan

Contract: [overlay-active-layout-contract.md](overlay-active-layout-contract.md). Counterpart: [backend plan](overlay-active-layout-backend-plan.md).

## Scope

- `packages/overlays/ui/`: hooks, `OverlayPresetControls`, `OverlayLayoutEditor`, `OverlayEditToolbar`, `OverlayCanvas`.
- RPC and message contracts in `packages/overlays/contracts/host.ts` and `messages.ts`.
- `apps/client/messages/*.json`, overlay stories, `user-docs/guides/streaming-overlays.md`, `UNRELEASED.md`.

## Behaviour

- Game picker, then that game's layouts. The active one is marked **Active**. Selecting another shows it in the editor; **Use for {game}** makes it active. **Load** and **Overwrite** are removed.
- **Save layout** saves the layout shown. For a starter it saves and activates a copy, and the page says so before saving.
- The page starts on the running or last game, and stops following it once the driver picks a game or edits.
- **Edit on screen** sends the picked game. The on-screen panel names the game and layout being edited.
- A carried-over layout is labelled with the translated **My layout**.

## Edge cases

| Case | Handling | Criteria |
| --- | --- | --- |
| Changing game or layout with unsaved edits | Ask to save, discard or stay | AL7, AL8 |
| Save of a starter copy fails or hits the limit | Show the reason; keep edits and selection | AL8 |
| Copy saved but activation fails | Select the copy, show the error, offer **Use for {game}** | AL8 |
| Layout deleted in another tab | Fall back to the active layout | AL5 |
| No game ever seen | Page uses the selected game, else the first in the list; overlay draws nothing | AL6 |

## End-to-end scenarios

In `packages/overlays/test/e2e/`, real backend and client; only the desktop host status is mocked.

- E1 (AL1): empty settings; open the page; Race starter is marked active for two games.
- E2 (AL2): activate Practice for game A; reload; A keeps it, B still has the Race starter.
- E3 (AL3): with different active layouts, change the running game; the overlay canvas swaps without a reload.
- E4 (AL4): start with only `overlayLayout`; every game shows **My layout** as active; the old key is unchanged.
- E5 (AL5): delete the active layout; Race starter becomes active.
- E6 (AL7): start editing on screen for A, change the running game to B, save; only A changes.
- E7 (AL8): edit the Race starter and save; a copy is active and the starter is unchanged.
- E8 (AL6): no running game with a last game draws its layout; no game ever seen draws nothing.
- E9 (AL9): covered by backend integration tests through the real routes.
- E10 (AL10): the existing streaming widget suite passes.

A check on Windows with two real games stays manual and is reported separately.
