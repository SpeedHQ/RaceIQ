# Le Mans Ultimate scene: backend plan

Contract: [lmu-scene-contract.md](lmu-scene-contract.md). UI plan: [lmu-scene-ui-plan.md](lmu-scene-ui-plan.md).

## Findings

Checked against the installed game:

- `layout*.mas` opens with the public MAS format: fixed tables plus a salt stored in the file, and zlib members.
- `.cbash` holds a version, a 2-bit occupancy grid, two checksum words (one before version 1238), a table of `mesh`, `mesh.GMT`, `material` names, then the counts, triangles and vertices below.
- All 41 drivable layouts decode with no invalid index, and every sampled centreline point lies on the mesh.

| Record | Size | Fields |
|---|---|---|
| Triangle | 24 bytes | three `u32` vertex indices, `u32` packed value, `u32` whose low 16 bits index the name table, `u32` link |
| Vertex | 54 bytes | `f64[3]` position, `f64[3]` second position, 6 further bytes |

## Tasks

All paths are under `packages/lap-replay/server/`.

1. `lmu-scene/mas.ts`: bounded MAS index and member reader; rejects protected headers. RaceIQ is AGPL-3.0, so code derived from the GPL-3.0 MAS2Extract may be included with its notice retained.
2. `lmu-scene/cbash.ts`: parse names, triangles and vertices into typed arrays, with every bound checked.
3. `lmu-scene/surfaces.ts`: map material names to surface class, tint and kerb flag.
4. `lmu-scene/install.ts` and `layouts.ts`: find the install from the manual folder or Steam, then resolve catalogue track ID to newest archive.
5. `lmu-scene/venue.ts`: convert frame, split into cells, emit packets through `scene-engine/packet.ts`.
6. `lmu-scene-routes.ts`: `createSceneVenues` with `maxScenes: 2`, and `decodeSceneOnPool`. There is no car route: the game's car bodies are protected. Mount it in `scene-worker.ts`.
7. `../dev/lmu-scene-audit.ts`: decode all installed layouts, report unknown surfaces, load time and the share of road facing up.
8. `../dev/lmu-track-heights.ts`: write road heights from the collision mesh into the bundled LMU track maps (C9, E8); `packages/game-lmu-metadata/src/track-boundaries.ts` reads them.

## Verification

- Integration test on synthetic archives: MAS and `.cbash` parsing, protected and truncated input, version choice, frame and winding (C1, C8, E1, E3, E6).
- Audit script on the real install, with load time compared to the other games' scenes (C1, C2, E2, E4, E5, E7).
- Scenarios S1 to S5, then `bun run typecheck` and `bun run lint`.

Done when C1, C2, C6, C7, C8 and C9 pass.
