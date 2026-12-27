# Le Mans Ultimate replay scene contract

Shared boundary for streaming installed Le Mans Ultimate (`lmu`) track geometry into replay spectate, with the same behavior as AC EVO, F1 25 and Forza Motorsport.

- Backend plan: [lmu-scene-backend-plan.md](lmu-scene-backend-plan.md)
- UI plan: [lmu-scene-ui-plan.md](lmu-scene-ui-plan.md)
- Wire format: [fm-scene-contract.md](fm-scene-contract.md#resource-shapes), reused unchanged

## Scope

- Every installed drivable layout (41 on the surveyed install), read from the collision mesh (`.cbash`) in `layout*.mas`.
- Road, kerbs, run-off, grass, gravel, barriers and pit buildings, coloured per surface.
- Road height on the bundled LMU track edges and centreline, so replay draws hills and banking with or without the installed scene.
- Cars keep today's bundled class models, the same fallback the other games use when no installed body is available.

Excluded: archives with the protected header (`assetsGMTs`, `assetsMAPs`, `assetsMAT`, `assetsAnims`, `car.mas`). The reader rejects them and nothing attempts to decrypt them. Detailed scenery, track-specific textures and real car bodies are therefore unavailable. ACC is not part of this work.

## Endpoints

Responses use `sceneHeaders`; errors are `{ error: string }`.

| Method | Path | Success | Errors |
|---|---|---|---|
| GET | `/api/replay/lmu-scene/venue?trackId=<id>` | `Venue` manifest plus `resourceBase` | `400` missing, repeated or malformed ID; `404` layout not installed; `503` no install or install changed; `422` decode failure |
| GET | `/api/replay/lmu-scene/resources/:token/:kind/:id` | `cell`, `mesh`, `material` packets | `400` bad token, kind or ID; `404` retired token or unknown ID; `503` install changed; `422` decode failure |
| GET | `/api/replay/lmu-scene/car.glb?carId=<id>` | `204`: use the bundled car | `400` missing or repeated `carId` |
| GET/PUT | `/api/replay/game-installs/lmu` | existing contract | existing |

`trackId` is `LapMeta.trackId` as the LMU normalizer writes it. It resolves through the LMU track catalogue to an installed location folder and layout; it is never used as a file path.

## Geometry

- Frame: parsed LMU telemetry frame, metres. The normalizer negates Z (`packages/game-lmu/src/normalizer.ts:820`), so the server negates Z. The game winds collision triangles the other way round, so that mirror already leaves them facing up. Recorded positions follow the car body, a constant 0.45 m above the road.
- Meshes carry `positions`, `indices` and `groups`; `uvs` and texture `color` are omitted. Materials carry a solid `tint` and `doubleSide: true`.
- Road and kerb triangles go in the `base` cell. Everything else goes in the detail cell containing its centroid.

## Acceptance criteria

| ID | Criterion |
|---|---|
| C1 | Every installed drivable layout returns a manifest; an uninstalled one returns `404`. |
| C2 | On recorded laps, every position is over the drawn road at a steady height (5th to 95th percentile within 0.1 m), and replay lowers the car onto the road as it does for AC EVO. |
| C3 | Spectate on an LMU lap reaches scene state `ready`, with status copy naming "Le Mans Ultimate". |
| C4 | Road, kerb, grass, gravel and barriers are visually distinct in textured style; wireframe style also works. |
| C5 | LMU cars render with their current bundled class model and no error state. |
| C6 | Without an install, venue returns `503` and spectate falls back to the existing view without errors. |
| C7 | Changing the LMU folder in settings retires open venues; the next request reads the new folder. |
| C8 | Protected archives are never decoded, and no game asset is written to disk or committed. Track edge heights are derived data, like the edges themselves. |
| C9 | Every LMU track map in the catalogue has a road height for each left, right and centreline point, and replay draws the track at that height. |

## Edge cases

| ID | Case | Handling | Criteria |
|---|---|---|---|
| E1 | Several versions of one location are installed | Newest version containing the layout, compared numerically | C1 |
| E2 | Showroom locations | Excluded by the track catalogue | C1 |
| E3 | Truncated or changed `.cbash` | Bounds-check every count, offset and index; `422`, no partial scene | C1 |
| E4 | Unknown surface name | Neutral grey, counted by the audit script | C4 |
| E5 | Collision walls taller than the visible barrier | Audit every layout; cut walls to a fixed height per surface above nearby ground, so they stay visible without blocking the camera | C4 |
| E8 | Track edge point outside the mesh, or over a lower surface | Follow one surface along the edge and interpolate short gaps; the generator fails above 5% | C9 |
| E9 | Layout missing from the catalogue (Indianapolis, Long Beach, Road Atlanta, Watkins Glen) | Match by the track name stored in the layout; no bundled map, so no edge heights | C1 |
| E6 | Archive locked or updated while open | `503`; the next request opens a fresh generation | C6, C7 |
| E7 | Largest mesh (Le Mans, 1.24 million triangles) | Decode on the shared worker pool, never on the server thread | C1 |

## End-to-end scenarios

One shared definition, owned by the integration step.

| ID | Setup and action | Expected | Covers |
|---|---|---|---|
| S1 | Real server, LMU folder set to a generated install with a small synthetic archive; open the replay of one LMU lap | Scene `ready`, label correct, canvas shows the surfaces, bundled car | C1, C3, C4, C5, E1, E4 |
| S2 | Same server, no install | Existing view, no error state | C6 |
| S3 | S1, then switch to a second generated folder | Old token rejected, new scene loads | C7, E6 |
| S4 | Generated installs with a truncated, a protected and a missing layout archive | `422`, `404` and `404`; view falls back | C1, C8, E3 |
| S5 | Local only: real install, audit all layouts and open recorded laps | Every layout decodes, C2 and C9 hold, screenshots reviewed | C1, C2, C4, C9, E2, E5, E7, E8, E9 |

S1 to S4 run in CI. S5 needs the game, so its results are recorded in the PR.
