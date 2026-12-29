# Overlay layout presets contract

Status: agreed. Extends the [game overlays contract](game-overlays-contract.md).

The [active layout per game contract](overlay-active-layout-contract.md) replaces **Load** and the single active layout described here.

Plans: [Backend](overlay-presets-backend-plan.md), [UI](overlay-presets-ui-plan.md).

## Outcome

Drivers save the current overlay layout as a named preset per game (for example "Race" and "Practice") and load one later. Presets are separate per game because the useful widgets differ per game. RaceIQ also offers built-in **Race** and **Practice** starter layouts for each game. The Race starter is a fixed layout per game, meant for use with the game's own HUD off: widgets fill the bottom of the screen, and only the proximity track map (just above, left of centre), the radar (screen centre), the AC Evo delta bar and the menu button (top right) sit above it. Both starters include the menu button, whose centred window opens on the fuel calculator.

## Types

Source of truth: `packages/shared/overlays/presets.ts`.

```ts
interface OverlayPresetV1 {
  id: string;          // client-generated UUID, unique across all games
  gameId: string;      // registered GameId
  name: string;        // trimmed, 1..40 chars, unique per game (case-insensitive, accent-sensitive)
  layout: OverlayLayoutV1;
  updatedAt: string;   // ISO 8601, set by the server on every save
}
interface OverlayPresetInput { name: string; layout: OverlayLayoutV1 }
interface OverlayPresetList { presets: OverlayPresetV1[] }
```

Limits: `MAX_OVERLAY_PRESETS_PER_GAME = 16`, `OVERLAY_PRESET_NAME_MAX_LENGTH = 40`.

## Storage

`settings.json` key `overlayPresets`: a raw array of `OverlayPresetV1`, read with `parseOverlayPresetsLenient` (bad entries dropped, file not rewritten on read). The generic settings PATCH strips it, like `overlayLayout`.

## Operations

All require header `X-Game-Id` with a valid `GameId`; otherwise `400 { error: "invalid-game" }`.

| Operation | Request | Success | Errors |
| --- | --- | --- | --- |
| `GET /api/overlays/presets` | none | `200 OverlayPresetList`: only that game's presets, sorted by `compareOverlayPresets` | `400 invalid-game` |
| `PUT /api/overlays/presets/:id` | `OverlayPresetInput` (validated by `parseOverlayPresetInputStrict`) | `200 OverlayPresetV1`: created or replaced; `updatedAt` set by server | `400 invalid-preset`; `404 not-found` when `:id` exists for another game; `409 duplicate-name` when another preset of this game has the same name; `409 preset-limit` when creating a 17th preset for the game |
| `DELETE /api/overlays/presets/:id` | none | `204` | `404 not-found` when no preset with `:id` for this game |

Error body: `{ error: "<code>" }`. A failed request leaves storage unchanged.

Every successful `PUT` and `DELETE` broadcasts the WebSocket notification `{ type: "overlay-presets-updated" }`. Presets never change the active layout on the server; loading is a client operation (below).

### Example

```http
PUT /api/overlays/presets/6b0f6a0e-6b1a-4a5e-9d57-5b0d9d3f0a11
X-Game-Id: f1-2025

{ "name": "Race", "layout": { "version": 1, "unit": "metric", "placements": [] } }
```

```json
{ "id": "6b0f6a0e-6b1a-4a5e-9d57-5b0d9d3f0a11", "gameId": "f1-2025", "name": "Race", "layout": { "version": 1, "unit": "metric", "placements": [] }, "updatedAt": "2026-12-13T10:00:00.000Z" }
```

## Client behaviour

- **Load** replaces the layout draft with the preset's layout (or a starter layout). The existing **Save** / **Done** stores it as the active layout via `PUT /api/overlays/layout`; **Discard** reverts. Loading over unsaved edits asks for confirmation first.
- **Save as** stores the current draft layout (including unsaved edits) under a new name for the selected game.
- **Overwrite** stores the current draft layout into the selected user preset, keeping its name.
- **Delete** removes the selected user preset after confirmation.
- Starter presets (**Race**, **Practice**) are built on the client for the selected game, use only widgets available for that game, are never stored, and cannot be overwritten or deleted.
- The **Race** starter is a fixed layout per game, authored for 3840x2160, then scaled and centred on the primary monitor. It is meant for use with the game's own HUD off. A game without a Race layout gets no placements, never another game's layout.
- The preset game defaults to the active game; with none active, to the first registered game. Never an implicit `fm-2023` fallback.

## Integration acceptance criteria

- PC1: saving "Race" for game A, changing the layout, saving "Practice", then loading "Race" and saving makes `GET /api/overlays/layout` equal the "Race" layout.
- PC2: game A's presets never appear in game B's list.
- PC3: a preset survives a backend restart unchanged.
- PC4: duplicate name, 17th preset, invalid body and missing `X-Game-Id` return the codes above and leave storage unchanged.
- PC5: deleting a preset removes it from a second open tab without reload.
- PC6: loading the **Race** or **Practice** starter for a game fills the draft with widgets available for that game only. The Race starter is that game's fixed layout, authored for 3840x2160 and scaled and centred on the primary monitor, with every widget on screen; it is meant for use with the game's own HUD off.
