# Paint Shop contract

Used by the [UI plan](paint-shop-ui-plan.md) and the [backend plan](paint-shop-backend-plan.md). Types live in `packages/paint-shop/contracts` and are the source of truth for shapes.

## Goal

A driver paints an installed AC Evo car by hand or by asking the AI, and sees the car change live. The feature is one package, `@raceiq/paint-shop`. It is for `ac-evo` only.

## Model

- Car space is in metres: +X forward, +Y up, +Z the car's right.
- A design is a base paint plus ordered layers, bottom first.
- A layer is projected from one side of the car onto every surface that faces it, so artwork crosses texture seams. `contracts/placement.ts` owns that maths for both sides of the boundary.
- `mirror: "exact"` reflects artwork. `mirror: "readable"` keeps text the right way round.

## HTTP

All routes are under `/api/paint-shop` and use Hono RPC. Errors are `PaintError` JSON.

|Route|Body|Success|Errors|
|---|---|---|---|
|`GET /designs?carId=`||`{ designs: PaintDesign[] }`, newest first||
|`POST /designs`|`CreateDesignSchema`|201 `PaintDesign`, revision 0, white gloss base|422 `car_not_paintable`, 503 `car_unavailable`|
|`GET /designs/:id`||`PaintDesign`|404|
|`DELETE /designs/:id`||204, also deletes its chat|404|
|`POST /designs/:id/changes`|`ChangeRequestSchema`|`ChangeResult`|404, 409 `stale_revision` with the current `design`, 422|
|`POST /assets`|multipart `file`, PNG, JPEG or WebP, 8 MB and 8192 pixels a side at most|201 `{ assetId, width, height }`|422 `unsupported_image`|
|`GET /assets/:id`||image bytes, immutable|404|
|`GET /designs/:id/saved-cars`||`SavedCarList`, newest first|404, 503 `car_unavailable`|
|`POST /designs/:id/export`|multipart `savedCarId`, `revision` and one PNG per `EXPORT_SHEETS` key|201 `{ folder }`|404 `saved_car_not_found`, 409 `stale_revision`, 422 `car_takes_no_livery`, 422 `unsupported_image`, 503 `export_failed`|
|`GET, POST, DELETE /designs/:id/chat`|same message shapes as the race strategist chat|same as the race strategist chat|404|

The 3D model is the existing `GET /api/replay/evo-scene/car.glb?detail=full&carId=`. Paint primitives carry `extras.paintSlot` and `extras.paintTexCoord`.

## Changes

- Each accepted change raises `revision` by one, `undo` included. Undo restores the document before the newest change that is not itself undone; 50 steps are kept.
- A layer that touches no paintable surface is refused with `misses_car` and the design stays as it was.
- `add_layer` and `update_layer` return feedback. Warn when under 60% is painted, and when the car's livery sheet repeats areas.
- When the game is not installed, saved designs can still be read. Changes that place a layer return `car_unavailable`.

## Export

- The game binds a livery to one saved car: `car_guid` is the id at the end of `Saved Games/ACE/ProfileData/<profile>/OpenData/SavedCars/<model>_<id>.carfinalstatewithconsumable`.
- Only a visual preset with `is_externally_customizable` (field 19) shows external liveries. The saved car's preset path is in its file; the flag is in the game package.
- The livery folder is `Saved Games/ACE/ExternalLiveries/raceiq-<savedCarId>`: `external_livery.json` as UTF-8 without BOM, and the four files of `EXPORT_SHEETS`, square PNGs with a power-of-two side of 4096 at most.
- `external_livery.json` is the game's own `ExternalLiveryData` in snake case: `{ car_guid, materials: [{ batch_name, base: { base_color_replacement_texture_path, roughness_replacement_texture_path, metalness_replacement_texture_path, clearcoat_replacement_texture_path }, splat_map_replacement_texture_path }] }`, with one entry per `EXT_SKIN*` name in the car's `.actor` and file names as paths.
- `EXT_Skin_D.png` is the mask that says where the car's own paint layers cover the livery. RaceIQ writes a black one; without it the game keeps showing the factory colour.
- The game reads the folder at start, so a driver must restart it.
- `GET /api/replay/evo-scene/livery.json?carId=` returns `{ model, slots, presets }`: the car's folder name, its `EXT_SKIN*` batch names and the paths of its customizable visual presets.
- Export is a driver's action. The AI has no tool for it.

## Agent tools

Exactly eight: `get_design`, `list_zones`, `set_base_paint`, `add_layer`, `update_layer`, `remove_layer`, `reorder_layers`, `undo`. No lap, setup, telemetry, track or export tool. The design id comes from the request context, never from the model. Each tool returns `{ ok: true, ... }` or `{ ok: false, code, error }`. Mutating tools read the latest revision, so a driver's edit is never overwritten.

## Acceptance

|ID|Pass when|
|---|---|
|P1|The chosen car loads in 3D|
|P2|A manual edit shows on the car without a reload|
|P3|An AI edit shows on the car while the chat is open|
|P4|The model receives exactly the eight tools|
|P5|A design survives a restart|
|P6|Export writes a livery the game shows on the chosen saved car|
|P7|Artwork crosses a texture seam unbroken|
|P8|Artwork on one side leaves the other side clean|
|P9|Readable mirrored text reads correctly on both sides|

## Edge cases

|ID|Case|Expected|Covers|
|---|---|---|---|
|E1|Game missing or car unreadable|Clear message, saved designs listed|P1|
|E2|Car has no paint slot (`ks_volkswagen_golf_gti_mk8`)|Marked unsupported|P1|
|E3|Unknown layer, bad colour or missed car|Refused, design unchanged|P3|
|E4|Manual and AI edits collide|409 with the current design; the page adopts it|P2, P3|
|E5|No AI provider|Manual editing works|P2|
|E6|Graphics context lost|Sheet repainted from saved layers|P2, P5|
|E7|Overlapping livery sheet|Warning, paint still applied|P8|
|E8|No saved car, or none in a version that takes liveries|The dialog says to add the car without a racing design (usually called Single Colour) to the garage; export stays off|P6|
|E9|Exported again for the same saved car|RaceIQ replaces its own folder only|P6|
|E10|Another livery already names that car|Shown before export; the other folder is never touched|P6|
|E11|Writing fails part way|The previous export stays complete; no half-written folder is left|P6|

## End-to-end scenario

Owner: integration. One browser journey, `paint-shop`, with a small synthetic car GLB and a scripted model: open the page (P1), change the base colour and read the sheet (P2), ask for a stripe and see it (P3, P4), restart and find it again (P5). The stripe crosses a texture seam mid-car, and the check reads the pixels on it (P7). P8, P9, E1 to E5 and E7 to E11 are package tests through the real routes or the placement maths. E6 needs a real graphics context, so it is checked by hand with `WEBGL_lose_context` on an installed car. P6 is proven in the game itself; package tests check the files.
