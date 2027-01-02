# Paint Shop backend plan

Contract: [paint-shop-contract.md](paint-shop-contract.md). Counterpart: [UI plan](paint-shop-ui-plan.md).

## Scope

- `packages/paint-shop/server`: design store, change reducer, zones, routes, agent, tools.
- `packages/db`: tables `paint_designs` and `paint_assets`, one appended migration.
- `packages/lap-replay/server`: expose the installed full-detail car GLB by car id.
- `apps/backend`: mount the routes and register the agent.

## Tasks

1. Store and reducer: one transaction per change, compare `baseRevision`, keep 50 undo steps.
2. Zones from body bounds: bonnet, roof, engine cover, doors, wings, bumpers, in placement fractions.
3. Routes, then chat on the same helpers as the race strategist chat.
4. Agent with the eight tools only.

## Verification

Package tests through the real routes and a scripted model: P4, P5, E1 to E5, E7. Cross-layer: the contract's end-to-end scenario.

## Export

Read livery slots from the game package, list saved cars and write the livery folder in one step (P6, E8 to E11).

## Gallery

Table `paint_previews` in an appended migration, the gallery list without documents, and the picture routes (P10, P11, E14). Tests through the real routes.

## AI model

`paintShop` joins `AI_FEATURES` with `chat` as its fallback, and the chat route uses it (P13).
