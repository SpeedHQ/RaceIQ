# Paint Shop UI plan

Contract: [paint-shop-contract.md](paint-shop-contract.md). Counterpart: [backend plan](paint-shop-backend-plan.md).

## Scope

- `packages/paint-shop/ui`: page, car and design pickers, layer list and editor, chat panel, queries, stories. The painter in `ui/painter` is done.
- `apps/client`: route, navigation entry for AC Evo, style import.
- Paraglide messages in every locale.

## Tasks

1. Page: car in the middle, layers on one side, chat on the other. Stacks on a phone.
2. Edits preview at once from local state and save when the control settles. On 409, adopt the returned design and say so.
3. Clicking the car places the selected layer there.
4. Chat follows the race strategist chat. Each finished paint tool refreshes the design.
5. States: no game, unsupported car, no designs, no AI provider, lost graphics context.

## Verification

Component tests for P2, E1, E2, E4, E5; stories for each state. Cross-layer: the contract's end-to-end scenario.

## Export

Read the sheets from the painter, list saved cars, export, and tell the driver to restart the game (P6, E8 to E10).

## Gallery and editor pages

1. Gallery at `/ac-evo/paint-shop`, editor at `/ac-evo/paint-shop/$designId` (P10, E13, E16). The car and design pickers go away.
2. The editor takes the gallery picture once the car is ready and again after each saved revision, without moving the driver's view (P11, E12, E15).
3. Remove the view buttons; take a new layer's side from the camera (P12).

Component tests for P10 to P12, E12, E13, E15 and E16. The journey covers P10 and P11.

## AI model

A model picker of its own in the Paint Shop chat and in Settings (P13).
