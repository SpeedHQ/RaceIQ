# Active overlay layout per game: backend plan

Contract: [overlay-active-layout-contract.md](overlay-active-layout-contract.md). Counterpart: [UI plan](overlay-active-layout-ui-plan.md).

## Scope

- `packages/runtime-config/settings.ts`: `overlayActiveLayouts`, `overlayLastGameId`, both stripped from the generic PATCH.
- `packages/overlays/server/`: selection store with carry-over, displayed-game resolution, routes, host channel.
- `packages/backend-core/games/running-game.ts`: notify when the running game changes.
- Backend and overlay integration tests.

The shared contract types and starter layouts are a prerequisite, owned by the integration owner.

## Edge cases

| Case | Handling | Criteria |
| --- | --- | --- |
| Carry-over at the 16-layout limit | Store directly, past the limit | AL4 |
| `My layout` already taken | Numbered name | AL4 |
| Malformed stored map | Unusable entries dropped; game uses Race starter | AL1 |
| Selection names a deleted layout | Race starter | AL5 |
| Game changes while editing | Displayed game stays fixed until editing ends or overlays stop | AL7 |
| Two games running | Existing registry order | AL3 |
| Game exits | Last game stays displayed; no flicker | AL6 |
| Monitors reported after start | Re-notify so starters rescale | AL1 |

## Verification

Integration tests call the real routes and settings file (AL1, AL2, AL4, AL5, AL6, AL9). Host channel tests cover AL3, AL6 and AL7. End-to-end scenarios are defined in the UI plan and are a completion dependency.
