# Forza Motorsport replay scene contract

Shared boundary for streaming installed Forza Motorsport (`fm-2023`) track scenery and car bodies into replay spectate, alongside AC EVO (`/api/replay/evo-scene`) and F1 25 (`/api/replay/f1-scene`).

- Backend plan: [fm-scene-backend-plan.md](fm-scene-backend-plan.md)
- UI plan: [fm-scene-ui-plan.md](fm-scene-ui-plan.md)

## Scope

- Every installed Forza Motorsport track layout and every installed car.
- Textured albedo: each mesh's `MatI` names its `.material`; the asset manifest maps it to `Materials/_0xHASH.materialbin`, whose layer-A albedo (slot `0x810e7224`, else another diffuse-named texture) resolves to `_0x<CRC32(lowercase path)>[_N].swatchbin` in `bin_pri_80.zip`, `bin_high.zip` or the shared `_library/textures.zip`. Single-layer only: vertex-weighted layer blending and road-edge masks are not applied. Meshes without a resolvable albedo keep the flat name-based tint.
- Track scenery and car body only. Wheels, tyres, brakes stay client-rendered (`createAnalysisWheels`).

## Endpoints

All responses use `sceneHeaders` (`packages/lap-replay/server/scene-engine/packet.ts`). Errors are `sceneError(status, message)` JSON `{ error: string }`.

| Method | Path | Success | Errors |
|---|---|---|---|
| GET | `/api/replay/fm-scene/venue?trackId=<ordinal>` | `Venue` manifest JSON + `resourceBase` (same shape as F1, served by `createSceneVenues().serve`) | `400` trackId missing, repeated, or not `^(0\|[1-9]\d{0,4})$`; `404` ordinal has no installed layout; `503` no install / install changed; `422` venue index cannot be decoded |
| GET | `/api/replay/fm-scene/resources/:token/:kind/:id` | `cell`, `mesh`, `material` resources (shapes below) | `400` bad token/kind/id; `404` unknown or retired token, unknown id; `503` install changed; `422` asset decode failure |
| GET | `/api/replay/fm-scene/car.glb?carId=<ordinal>` | `model/gltf-binary` car body | `400` carId missing, repeated, or not `^[1-9]\d{0,5}$`; `404` car not installed; `204` no game installation (use bundled car); `503` installation cannot be opened or changed; `422` decode failure |
| GET/PUT | `/api/replay/game-installs/fm-2023` | existing generic install-location contract | existing |

`trackId` and `carId` are the values on `LapMeta` (`packages/shared/racing/sessions/types.ts`) written by the FM parser: track ordinal (`readInt32LE(327)`) and car ordinal (`readInt32LE(212)`), as decimal strings.

## Coordinate frame

- Venue geometry is in the **parsed FM telemetry position frame**: the same transform `packages/game-fm-2023/src/parser.ts` applies to `PositionX/Y/Z`, chosen per track by `fmMirrorsX(trackOrdinal)` (`packages/game-fm-2023-metadata/src/racing/tracks/frame.ts`). Default: negate Z. X-mirror ordinals: negate X. Y unchanged. Metres.
- A mirror flips handedness, so the server reverses triangle winding for every mirrored mesh.
- Car GLB is in replay car-local canonical `+X forward, +Y up, +Z right`, metres, glTF right-handed, origin at the midpoint between front and rear axle centres on the ground plane (lowest tyre contact `y = 0`), matching `prealignedBody: true`.

## Resource shapes

Reuse the F1/EVO wire unchanged (`packages/scene-3d/src/rendering/venue-stream.ts` types).

- Manifest: `cellSize` (m), `cells` (`"base"` plus `"x,z"` detail cells), `cellBounds`, `meshCount`, `roadBounds`, `placements`. `lines`, `ground`, `routes`, `start` omitted.
- `cell/<base|x,z>`: 72-byte records `{ u32 meshIndex, u32 placements, f32[16] matrix }`. Matrices are the per-instance world transforms (column-major), already in the venue frame. One mesh index per unique `(modelbin, mesh)`; instanced placements share it.
- `mesh/<n>`: packet meta `{ positions, indices, indexBytes: 2|4, groups: { material, start, count, kerb?, tree? }[] }` in model-local space; `uvs` (TEXCOORD0, `float32` pairs per vertex, mesh UV transform applied) only on groups whose material is textured.
- `material/<n>`: packet meta `{ doubleSide: true, transparent?: boolean, tint: [r, g, b, a] }`; textured materials add `color: { width, height, repeat: [u, v], bytes }` (opaque RGBA8, tint `[1, 1, 1, a]`, largest tier within 1024 px for road, kerb and racing surfaces, else 512 px) and, for cut-out textures (`diffusealpha`), `alphaTest: 0.5` plus `opacity` (one byte per texel). `repeat` is the material's first `Vector2` of at least 1 on both axes, else `[1, 1]`; venue UVs run one unit per about 10 m. A texture that cannot be decoded is served as the flat tint packet.
- Cell assignment: road, kerb, and racing-surface meshes in `base`; everything else in the detail cell containing its instance origin. Highest-detail LOD per instance only. Helper geometry (no material, `Default`, `Light_Proxy`, fog volumes, shadow meshes `0xffff`) is never emitted.

## Car GLB

- One mesh per material group; attributes `POSITION`, `NORMAL`; `uint32` indices; accessor `min`/`max` set.
- Stock exterior parts only (see backend plan for the selection rule). No wheels, tyres, rotors, calipers, interior.
- The scene's root node carries `extras.installedChassis`:

```json
{
  "halfWheelbase": 1.315,
  "halfFrontTrack": 0.951,
  "halfRearTrack": 0.951,
  "bodyLength": 4.481,
  "wheelCenters": [[1.315, 0.319, -0.951], [1.315, 0.319, 0.951], [-1.315, 0.341, -0.951], [-1.315, 0.341, 0.951]],
  "frontTireRadius": 0.319,
  "rearTireRadius": 0.341,
  "frontTireWidth": 0.234,
  "rearTireWidth": 0.235
}
```

  Order `FL, FR, RL, RR`, canonical car-local metres. Required: `halfWheelbase`, `halfFrontTrack`, `halfRearTrack`, `bodyLength` (finite, > 0). Others optional.
- AC EVO's GLB moves from `extras.evoChassis` to the same `extras.installedChassis` key (clean cutover, one client reader).

## Integration acceptance criteria

| ID | Criterion |
|---|---|
| C1 | `GET /api/replay/fm-scene/venue?trackId=<ordinal>` returns a manifest for every layout ordinal installed, and `404` for an ordinal without one. |
| C2 | Streamed road meshes sit on the lap's telemetry path: median vertical gap between telemetry position and road surface ≤ 0.3 m, median horizontal distance from lap path to nearest road triangle ≤ 2 m. |
| C3 | Spectate on an fm-2023 lap shows the track scene state `ready`, with the scene status copy naming the game "Forza Motorsport". |
| C4 | Spectate on an fm-2023 lap loads `car.glb?carId=<lap carId>`; car dimensions come from `installedChassis`; missing car → catalog fallback model with no error state. |
| C5 | No install → venue `503`; spectate falls back to the existing non-scene view without errors (same as F1/EVO). |
| C6 | Install directory change via `/api/replay/game-installs/fm-2023` retires open venues (`503` then fresh token). |
