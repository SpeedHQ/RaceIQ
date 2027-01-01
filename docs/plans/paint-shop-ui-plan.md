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
