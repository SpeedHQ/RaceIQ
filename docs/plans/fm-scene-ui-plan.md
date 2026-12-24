# Forza Motorsport replay scene — UI plan

Implements the client side of [fm-scene-contract.md](fm-scene-contract.md). Backend counterpart: [fm-scene-backend-plan.md](fm-scene-backend-plan.md).

## Owned files

- `packages/lap-replay/ui/replay-scenery-source.ts` — add `"fm-2023": "/api/replay/fm-scene"` to `sceneApis`.
- `packages/lap-replay/ui/SpectateScene.tsx` — `sceneGame` label for `fm-2023` ("Forza Motorsport"), via a lookup instead of the nested ternary.
- `packages/lap-replay/ui/SpectateSceneRuntime.ts` — installed-car branch for `fm-2023` (`car.glb?carId=`), shared `installedChassis` reader used by AC EVO and FM.
- `apps/client/messages/*.json` — only if a new key is needed; the existing `spectate_track_scene*` keys take `{game}`.
- E2E: `packages/lap-replay/test/e2e/compare/fm-scene.spec.ts`.

## Tasks

1. **U1 Scene source.** Register the FM API in `sceneApis`; preload (`useReplaySceneryPreload`) and venue loading follow automatically.
2. **U2 Game label.** Map gameId → display name for scene status copy (`AC EVO`, `F1 25`, `Forza Motorsport`).
3. **U3 Installed car.** Extract the AC EVO installed-car branch into one helper taking `modelPath`, reading `userData.installedChassis`; call it for `ac-evo` (`?carId=`) and `fm-2023` (`?carId=`). On failure fall back to the catalog model exactly as today.
4. **U4 Frame.** FM venue geometry arrives in the telemetry frame; confirm no extra mirroring in the runtime (`SCENE_ATTITUDE_SIGNS["fm-2023"]` stays).

## Acceptance criteria

| ID | Criterion | Contract |
|---|---|---|
| UA1 | Spectate on an fm-2023 lap requests `/api/replay/fm-scene/venue?trackId=<lap trackId>` and reaches scene state `ready` (`data-evo-scene-state="ready"`). | C1, C3 |
| UA2 | Status copy names "Forza Motorsport" while loading / on error. | C3 |
| UA3 | Car loads from `/api/replay/fm-scene/car.glb?carId=<lap carId>`; on `404` the catalog model shows and the scene still reaches `ready`. | C4 |
| UA4 | Venue `503` → existing non-scene view, no error toast; unchanged F1/EVO behaviour. | C5 |
| UA5 | AC EVO installed car still loads with `installedChassis`. | C4 |
| UA6 | `bun run typecheck` and client lint pass. | — |

## Edge cases

| Case | Handling | AC |
|---|---|---|
| Lap without `trackId` | `replayScenerySource` returns undefined; no request | UA4 |
| `carId` missing | Skip installed car; catalog model | UA3 |
| Comparison of two FM laps with different cars | Each slot requests its own `carId` | UA3 |

## E2E scenarios (shared with backend)

| Scenario | Setup | Action | Expected |
|---|---|---|---|
| E1 real scene | Seeded fm-2023 Maple Valley lap; real server with `FM_2023_DIR` pointing at the local install (skip when absent) | Open lap → Spectate | Venue + resources 200, state `ready`, car.glb 200 (UA1, UA3, C2 spot-check via screenshot) |
| E2 missing car | Same, route `car.glb` → 404 | Spectate | Catalog car, state `ready` (UA3) |
| E3 no install | Venue → 503 | Spectate | Non-scene view, no error (UA4) |
| E4 EVO regression | Existing `evo-car.spec.ts` | Run | Passes (UA5) |

E1 uses the real backend; E2/E3 follow the route-fulfil pattern in `spectate-preferences.spec.ts`.
