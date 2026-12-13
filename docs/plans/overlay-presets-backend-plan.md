# Overlay layout presets: backend plan

Contract: [overlay presets contract](overlay-presets-contract.md).

## Scope

- `packages/runtime-config/settings.ts`: add `overlayPresets: z.unknown().default(null)`; omit it from `PartialSettingsSchema`.
- `apps/backend/src/overlays/preset-store.ts`: list per game, upsert, delete; persist through `saveSettings`; broadcast `overlay-presets-updated`.
- `apps/backend/src/routes/overlays-presets-routes.ts`: the three operations; mounted in `apps/backend/src/routes/index.ts`.
- `apps/client/src/lib/websocket-messages.ts`: recognise `overlay-presets-updated` (shared with UI plan; backend worker owns it).
- Tests: `apps/backend/test/overlays/preset-routes.test.ts`.

Non-goals: no change to `PUT /api/overlays/layout`; no server-side apply; no starter presets on the server.

## Acceptance criteria

- B1: operations, status codes and error codes match the contract table.
- B2: storage untouched on any error (PC4).
- B3: list filtered by `X-Game-Id`, sorted by `compareOverlayPresets` (PC2).
- B4: stored presets survive reload of `settings.json` (PC3).
- B5: generic settings PATCH cannot write `overlayPresets`.
- B6: each successful write broadcasts exactly one `overlay-presets-updated`.

## Edge cases

| Case | Handling |
| --- | --- |
| Corrupt stored entries | `parseOverlayPresetsLenient` drops them; file not rewritten on read |
| Rename onto existing name | `409 duplicate-name`, unless the matching preset is the same id |
| Overwrite existing at limit | allowed; limit applies only to creates |
| `:id` owned by another game | `404 not-found` |

## Verification

`bun test apps/backend/test/overlays` and the shared E2E scenario in the [UI plan](overlay-presets-ui-plan.md#end-to-end).
