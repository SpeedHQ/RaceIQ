# Spectate dock edit mode: backend plan

Implements the server side of the [shared contract](spectate-dock-edit-contract.md). UI work is in the [UI plan](spectate-dock-edit-ui-plan.md).

## Scope

- Owned file: `packages/runtime-config/settings.ts`.
- Out of scope: new endpoints, database migrations, and any change to how the client is told about settings.

## Tasks

- **B-T1:** Add `docked: z.array(z.string()).optional()` to `PanelLayoutSchema`. Without it, zod strips the field on save, which breaks contract D2 and C1.

## Edge cases

|Case|Handling|Criterion|
|---|---|---|
|Layout without `docked`|`.optional()` leaves it absent|C2|
|`docked: []`|Valid; the empty array is kept|D3|
|Non-string entries|Schema rejects the layout; the existing `.catch({})` on `panelLayouts` applies|Contract errors|

## Acceptance criteria

- **B-AC1:** Settings PUT then GET returns `docked` unchanged (C1).
- **B-AC2:** A layout without `docked` comes back without it (C2).

## Verification

- B-AC1 and B-AC2 are covered by E2E scenario E1 in the [UI plan](spectate-dock-edit-ui-plan.md#e2e), which reads the saved layout from the server through `savedPanelLayout`.
- `bun run typecheck`.

## Revision 2: dock pages

- **B-T2:** Add `preset: z.string().optional()`, `activePage: z.number().int().min(0).optional()`, and `pages` (an array of the page schema, which is `PanelLayoutSchema` without `pages` and `activePage`) to `PanelLayoutSchema`. Truncate `pages` to 7 entries with a transform instead of `.max()`, because a failed parse would reset every panel layout through `.catch({})` (contract D8).
- **B-AC3:** `pages`, `preset` and `activePage` round-trip (C5).
- **B-AC4:** 9 pages are stored as 7 and the other layouts are kept (C6).
- **B-AC5:** A layout without the new fields comes back without them (C8).
- **Verification:** a focused case in `apps/backend/test/runtime/settings.test.ts` for B-AC3 to B-AC5, plus E3 and E4 in the UI plan.

## Revision 8: page limit

- **B-T3:** Raise `MAX_EXTRA_PANEL_PAGES` in `packages/runtime-config/settings.ts` from 9 to 19 (contract D8 revised). Truncation stays a transform.
- **B-AC6:** 19 `pages` entries round-trip; 25 are stored as 19 and the other layouts are kept (C9).
- **Edge case:** a layout saved under the old limit has at most 9 entries and parses unchanged.
- **Verification:** the page-limit case in the settings test for B-AC6, plus E8-3 in the [UI plan](spectate-dock-edit-ui-plan.md#revision-8-page-management-and-edit-drawer) through the running app.

## Status

B-T1 and B-T2 are done. B-AC3 to B-AC5 pass in `settings.test.ts`. B-AC6 passes in `settings-routes.test.ts` (19 extra pages round-trip; 25 are cut to the first 19).
