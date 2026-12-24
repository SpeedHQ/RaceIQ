# Forza Motorsport replay scene — backend plan

Implements the server side of [fm-scene-contract.md](fm-scene-contract.md). UI counterpart: [fm-scene-ui-plan.md](fm-scene-ui-plan.md).

## Evidence (spike, Maple Valley / Laguna Seca / Brands Hatch)

- Containers: track and car archives are zips; members mostly LZX (method 21). Port from SpeedHQ/extractions `src/games/fm-2023/lib/{zip,lzx}.ts`. Stub members (central-directory extra `0xc0e3`) resolve in `media/pcfamily/dedupe.zip` by `(crc32, compressedSize, uncompressedSize)`; ZIP64 extra `0x0001` for offsets.
- `.modelbin` = `burG` bundle, 24-byte chunk table at 20 (`rev4CC, flags, metaPtr, offset, size`). Positions: `VerB` with stride 8 / fmt 13, 4×i16, dequantised in `Modl` BBox: `min + (v + 32767) / 65534 * (max - min)`. `IndB` u32 indices into the shared buffer. `Mesh`: `u16@0 materialIndex` (`0xffff` shadow), `u8@6 lod`, `u32@25 indexStart`, `u32@33 indexCount`. `MatI` Name record = material name. 14,099/14,099 Maple Valley modelbins decode.
- Placement: `ribbon_NN.zip` → `<Venue>_NN_HighPC.pvs` (`SVPF`, v0x84 164-byte / v0x83 160-byte records): `+8` record index, `+22` f32×3 position, `+34` f16×9 row-major 3×3, `+72/+76` GUID chain prev/next, `+123` GUID. Model name via `bin.zip` `AssetManifest.xml` `<Ribbon Id=NN Index=k>`. 99.7 % of instances resolve.
- Layout ordinal → `<venue>/ribbon_NN` from `media/base/ai/tracks.zip` member names `<venue>/ribbon_NN/difficulty/track_<ordinal>_*`.
- Cars: `media/pcfamily/cars/<media>.zip`; ordinal = `floor(SizeReport.xml <Part Name="CarBody" ID>/1000)` (682/682 unique). Stock exterior = `scene/exterior/**/*_a.modelbin`, excluding `__SLOD` and basenames containing `custom`. Parts are already car-local (+Y up, +Z forward, +X right). `.carbin` records (`u32 len, path, f32[16] row-major, u16 flags, u32 len, bone`) give wheel transforms (`spindleLF/RF/LR/RR`); radius/width from arch scan + rotor records (spike `car-obj.ts`).
- Known spike defects to close: LZX port fails 4 modelbins (Laguna `4290a`, `a5e07`, `3bf49`; Brands `d53ae`); Maple Valley top-down shows large terrain gaps (terrain `TERR_*_SPLIT*` tiles, `lod 14`, `lodMask 0xffff` likely dropped by "minimum LOD only"); full-venue decode is 7–25 s and up to 2.7 GB RSS when done eagerly.

Spike scripts (reference only, not to be copied verbatim): `%TEMP%/fm-spike/{modelbin,stx,venue,car}/`.

## Owned files

- New: `packages/lap-replay/server/fm-scene/` (`zip.ts`, `lzx.ts`, `dedupe.ts`, `burg.ts`, `modelbin.ts`, `pvs.ts`, `asset-manifest.ts`, `layouts.ts`, `venue.ts`, `materials.ts`, `car-glb.ts`, `install.ts`), `packages/lap-replay/server/fm-scene-routes.ts`, `packages/lap-replay/server/fm-scene-resources.ts`.
- Edit: `scene-engine/decoders.ts` (register FM decoders), `scene-worker.ts` (mount routes), `scene-host.ts` (prefix list if hard-coded), `evo-scene/car-glb.ts` (`evoChassis` → `installedChassis`), `apps/client/vite.config.ts` proxy regex (`fm-scene`).
- Tests: `packages/lap-replay/test/unit/fm-scene-*.test.ts`.
- Script: `packages/lap-replay/dev/fm-scene-audit.ts` + `package.json` script `scene:fm-audit` (local install sweep, not in CI).

## Tasks

1. **B1 Archive layer.** Port zip + LZX; read the central directory with positioned reads (no whole-zip loads); decode members on demand; dedupe resolution. Fix the LZX defects (likely frame/chunk-reset or aligned-offset handling) so all four failing members decode.
2. **B2 Formats.** `burG` reader, modelbin geometry (positions, indices, mesh groups, material names, LOD), PVS v0x83/v0x84 reader (detect version from header, not track), streaming `AssetManifest.xml` scan that extracts only the requested `<Ribbon Id>` index→model map (never builds a DOM of the 103 MB file).
3. **B3 Install and layouts.** `fmDirectoryOverride()` via `manualGameDirectory("fm-2023")` + `FM_2023_DIR`; Steam library discovery via `steamGameDirectories` (`Forza Motorsport`). Layout index from `media/base/ai/tracks.zip`. `current()` tracks `gameInstallRevision("fm-2023")` and archive identity.
4. **B4 Venue index.** For a layout: PVS instances → one instance per GUID chain head, highest-detail LOD per instance; terrain split tiles kept (fix the LOD rule so no terrain gaps); helpers dropped (contract). Apply the contract frame (`fmMirrorsX`) to matrices and reverse winding. Assign base/detail cells (`cellSize` 64 m like F1). Index work only: no modelbin geometry decoded to build the manifest except road meshes for `roadBounds`.
5. **B5 Resources.** `cell`, `mesh`, `material` per contract; mesh decode on the scene decode pool (`decodeSceneOnPool`), 2-byte indices when ≤ 65 535 vertices. Material tints from material-name classes (road/asphalt, kerb, grass/terrain, tree/foliage, concrete/building, barrier/tyre wall, water, glass) with a neutral default; `tree`/`kerb` group flags set from the same classes.
6. **B6 Car GLB.** Stock-part assembly, frame conversion to canonical car-local (swap Z→X forward, X→Z right; reverse winding), origin at axle midpoint, ground at lowest tyre contact, normals computed, `extras.installedChassis` from `.carbin` wheel transforms + arch/rotor measurement. Cache by archive identity + carId.
7. **B7 Routes.** `fm-scene-routes.ts` with `createSceneVenues({ name: "Forza Motorsport", prefix: "/api/replay/fm-scene", maxScenes: 2, open })`, validation and status codes per contract; mount in `scene-worker.ts`.
8. **B8 EVO key rename.** `evoChassis` → `installedChassis` in `evo-scene/car-glb.ts` (client reader changes in UI plan U3; land together).
9. **B9 Audit script.** `scene:fm-audit` walks every installed layout ordinal and car ordinal through the real routes/decoders; reports per item: status, decode failures, instances, tris, unresolved refs, cold venue time, peak RSS, and for tracks the C2 road-gap metrics against `AI/Track.geo`.

## Acceptance criteria

| ID | Criterion | Contract |
|---|---|---|
| BA1 | Every layout ordinal in `tracks.zip` with an installed ribbon returns a venue; 0 modelbin decode failures across all installed venues. | C1 |
| BA2 | Per layout: median |road − Track.geo altitude| ≤ 0.3 m; median horizontal Track.geo→road ≤ 2 m (in contract frame, after mirroring). | C2 |
| BA3 | Terrain coverage: ≥ 95 % of top-down pixels within 150 m of the Track.geo line have geometry, for every layout. | C2 |
| BA4 | Cold venue manifest ≤ 5 s and server peak RSS growth ≤ 1 GB per open venue on this machine; mesh resources ≤ 500 ms p95. | C1 |
| BA5 | Every installed car ordinal returns a GLB; `installedChassis` required fields valid; body bbox length within ±5 % of `car-dimensions.csv` where present. | C4 |
| BA6 | Status codes per contract table, including `503` on install change and retired tokens `404`. | C5, C6 |
| BA7 | `bun run typecheck` and lint pass. | — |

## Edge cases

| Case | Handling | AC |
|---|---|---|
| Stub member whose dedupe entry is missing | Skip that model, count it in audit; venue still serves | BA1 |
| PVS GUID absent from manifest (≈0.3 %) | Drop instance; audit counts | BA1 |
| Non-uniform / negative-determinant instance matrix | Keep scale; reverse winding when det < 0 after mirroring | BA2 |
| X-mirror ordinals (530, 840, 841, 860, 861) | `fmMirrorsX` decides axis; covered by audit on Brands Hatch | BA2 |
| Shared venue across layouts (same `ribbon_NN`) | Cache venue index per `venue/ribbon`, not per ordinal | BA4 |
| `trackId` empty or unknown | `400` / `404`; no fallback game or track | C1 |
| Car zip with no `_a` exterior parts | `404` car not installed → client fallback | BA5 |
| Install moved while decoding | Existing generation checks in `venues.ts` | BA6 |
| Uninstalled DLC tracks/cars | Not listed; `404` | BA1, BA5 |

## Verification

- Unit: synthetic `burG`/PVS/zip+LZX fixtures built in-test (deterministic, small) for format readers and route status codes, modelled on `f1-scene-routes.test.ts` temp-install pattern.
- Real install: `bun run scene:fm-audit` on this machine, all layouts + all cars; results recorded in the PR description.
- E2E: shared scenarios in the UI plan (spectate on a seeded fm-2023 lap against the real server with `FM_2023_DIR`).
