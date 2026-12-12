# AC EVO free-roam Time Attack contract

Status: agreed; implementation in progress.

Plans: [Backend](ac-evo-time-attack-backend-plan.md), [UI](ac-evo-time-attack-ui-plan.md).

## Outcome

Drivers see **Time Attack** and **Sprints** tabs on the AC EVO Tracks page. Time Attack lists every Time Attack route the game ships as a card with the driver's best time and run count; each route opens a page with its facts and a **Runs** page listing every recorded run, fastest first. Sprints lists the game's sprint race routes (races against AI) separately; they show route facts only. Finished sprint races are recorded as runs too (matched by spawn, or by the first start gate crossed within 30 s for a grid start) and listed on the Sessions page, where every free-roam run is its own row and an activity filter (All, Circuits, Time Attack, Sprints) sits at the top.

The game writes no Time Attack records to disk. RaceIQ records each run from shared memory and saves it as a normal AC EVO lap, so replay, analysis and deletion work unchanged. Driving outside a run stays live-only, as before.

Evidence: a real Eifel capture (AC EVO 0.10, static `session` = 3 `AC_CRUISE`, `session_name` "Free Roam", track "Eifel", configuration "Freeroam") with two restarted attempts and one finished run of Meuspath–Nürburg Bergauf (123.545 s).

Existing boundaries:
- Free-roam detection: `isAcEvoFreeRoam(staticData)` in `packages/game-ac-evo/src/layout-policy.ts`.
- Track identity: the Eifel free-roam track id is `["Eifel","Freeroam"]`, from `AC_EVO_FREE_ROAM_MAPS` in `packages/game-ac-evo-metadata/src/racing/tracks/catalogs/ac-evo.ts`.
- Track routes: `/<game>/tracks/<trackId>/<tab>` renders `TrackDetailRoute`; the URL owns the open tab.
- Open-route laps: Touristenfahrten laps already run through the Kunos open-route path in `packages/telemetry-core/src/processor/kunos-engine.ts`.
- Telemetry semantics: [semantics](../reference/semantics.md). The phase string and timer are native channels, kept as-is.

## Route data (shared prerequisite; owner: backend)

The extractions repo ships `free-roam/<map>.time-attacks.json` (`ta_*` routes) and `free-roam/<map>.sprint-races.json` (`sr_*` routes, dev-only scenes skipped) at `packages/game-ac-evo/assets/free-roam/`, both in this shape:

```json
{
  "map": "eifel",
  "routes": [
    {
      "id": "ta_meuspath_nurburg_uphill",
      "name": "Meuspath–Nürburg Bergauf",
      "spawn": { "x": 4508.5, "z": 5558.8 },
      "gates": [
        { "kind": "start", "x": 4496.3, "z": 5574.6, "radius": 5.1 },
        { "kind": "checkpoint", "x": 4355.8, "z": 5738.7, "radius": 3.4 },
        { "kind": "finish", "x": 2714.3, "z": 6758, "radius": 6.6 }
      ],
      "path": [{ "x": 4496.3, "z": 5574.6 }, { "x": 4493.1, "z": 5578.5 }],
      "leftEdge": [{ "x": 4494.1, "y": 612.4, "z": 5573.2 }, { "x": 4490.9, "y": 612.5, "z": 5577.1 }],
      "rightEdge": [{ "x": 4498.5, "y": 612.4, "z": 5576 }, { "x": 4495.3, "y": 612.5, "z": 5579.9 }]
    }
  ]
}
```

- `id`: the route zone's scene object name. Matches `[a-z0-9_]+`.
- `name`: the game's display name.
- `spawn`: where the game places the car for the countdown. Each route has a distinct spawn.
- `gates`: one `start`, then `checkpoint`s in driving order, then one `finish`. World `x`/`z`, the same frame as the road map SVG and the shared-memory car coordinates.
- `radius`: metres from the gate centre to its farthest corner (the gate spans the road).
- `path`: the driving line from the start gate to the finish along the roads, points about 5 m apart. The game ships gates only, so the extraction infers it: the shortest path through the gates in order on a graph of the venue's road splines, with spline ends joined to nearby roads. Checked against a real run on Meuspath–Nürburg Bergauf: the median distance from the car to the path is 1.8 m.
- `leftEdge`/`rightEdge`: the drivable road edges left and right of the driving direction, one pair every metre along `path` (so both have the same length, at least `path`'s), world `x`/`y`/`z` (`y` is the road height). The extraction probes the game's generated road surface meshes (tarmac, shoulder, side road and dirt road materials, so the edges sit on the asphalt edge; not the grass verge `road_edge_connection` strips, sidewalks or gutters) square to the path, on the road layer under the path so bridges and underpasses do not count, and bisects each edge onto the mesh boundary. Widths more than 1 m from their 45 m running median (junction mouths) take the median; stations over a gap in the road network take interpolated widths. They let RaceIQ draw the route without the installed game's scenery.
- 11 routes ship today; dev and retired routes are not exported.

Route facts are generated in RaceIQ from `path` (`timeAttackRouteFacts` in `@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks`), by a road-tuned curvature pass (`roadCorners`): a corner starts tighter than a 200 m radius, lasts until wider than 350 m or the road turns the other way, merges with a same-direction bend within 50 m, and turns at least 15° in total. A straight shorter than 50 m is not kept: the corners either side share it, meeting halfway, and at a route end the corner takes it. The circuit detector (`detectCornerRegions`) is not used: it trims corners to their core, which splits one road bend into corner, straight and corner.

## Run detection

Graphics phase string at offset 2476 (`SESSION_STATE.phase_name`) and `current_lap_time_ms` at offset 188 drive the run. Observed phase order: `Idle` → `Waiting_Car_Stopped` → `Start_Countdown_*` → `Session` → `Waiting_For_PitBox` → `Ended` → `Idle`.

|Event|Rule|
|---|---|
|Start|Phase becomes `Session`; the timer counts from 0.|
|Finish|Phase leaves `Session` for `Waiting_For_PitBox`. Run time = the frozen timer (the lap's peak `CurrentLap`).|
|Restart|Phase goes `Session` → `Waiting_Car_Stopped`, the timer resets and the car teleports. The attempt is saved as an invalid lap, reason `car reset`, like an aborted Touristenfahrten lap.|
|Car reset|A pause plus a jump of more than 30 m (or further than the car could drive at its speed, plus 25 m) between consecutive frames while the timer keeps running at most 1 s. The run's lap is saved invalid, reason `car reset`; the run keeps its row.|
|Route|The route whose `spawn` is within 30 m of the run's first frame. No match: the lap is saved, no Time Attack run is recorded.|
|Splits|For each checkpoint in order, the run timer at the car's closest approach after the previous checkpoint. `null` when the car never came within `radius + 15` m.|
|Outside a run|Frames in any other phase stay live-only: no session, no lap, no capture.|

## Storage

The first run of a free-roam visit opens an AC EVO session on track `["Eifel","Freeroam"]`; each run is one lap in it. Migration v87 adds:

```sql
CREATE TABLE time_attack_runs (
  lap_id INTEGER PRIMARY KEY REFERENCES laps(id) ON DELETE CASCADE,
  map TEXT NOT NULL,
  route_id TEXT NOT NULL,
  splits_ms TEXT NOT NULL -- JSON (number | null)[]
);
CREATE INDEX time_attack_runs_route ON time_attack_runs(map, route_id);
```

Every finished run with a matched route gets a row, valid or not; aborted attempts and incomplete laps get none. A route's `best` is its fastest valid run; `runCount` counts every run. Deleting the lap or its session deletes the run.

## API

Types: `packages/tracks-catalogue/contracts/time-attack.ts`. The path scopes both endpoints to AC EVO; they take no game id. `kind` is `time-attack` or `sprint-race` (`FreeRoamRouteKind`). Unknown `map`, `kind` or `routeId` (including a route of the other kind) returns 404 `{ "error": "Unknown free-roam route" }`. `map` is the free-roam map key (`eifel`, `AcEvoFreeRoamMap.key`).

### `GET /api/ac-evo/free-roam/:map/routes/:kind`

Every shipped route of the kind in asset order, including routes without runs. Sprint races always have `runCount: 0` and `best: null`. `outline` is the route `path` thinned to every fourth point plus the last, for the card.

```json
{
  "routes": [
    {
      "id": "ta_meuspath_nurburg_uphill",
      "name": "Meuspath–Nürburg Bergauf",
      "checkpointCount": 11,
      "lengthM": 4024,
      "cornerCount": 13,
      "runCount": 1,
      "best": { "lapId": 812, "totalMs": 123545, "carId": "ks_porsche_911_gt3_rs", "carName": "Porsche 911 GT3 RS", "recordedAt": "2026-12-10T13:06:11.000Z" }
    },
    { "id": "ta_verborgene_strecke", "name": "Verborgene Strecke", "checkpointCount": 10, "lengthM": 2628, "cornerCount": 12, "runCount": 0, "best": null }
  ]
}
```

### `GET /api/ac-evo/free-roam/:map/routes/:kind/:routeId`

```json
{
  "route": {
    "id": "ta_meuspath_nurburg_uphill",
    "name": "Meuspath–Nürburg Bergauf",
    "gates": [{ "kind": "start", "x": 4496.3, "z": 5574.6, "radius": 5.1 }],
    "path": [{ "x": 4496.3, "z": 5574.6 }],
    "leftEdge": [{ "x": 4494.1, "y": 612.4, "z": 5573.2 }],
    "rightEdge": [{ "x": 4498.5, "y": 612.4, "z": 5576 }],
    "lengthM": 4024,
    "segments": [
      { "kind": "straight", "startM": 0, "endM": 61.2, "startIndex": 0, "endIndex": 13 },
      { "kind": "corner", "number": 1, "direction": "left", "startM": 61.2, "endM": 98.7, "startIndex": 13, "endIndex": 20 }
    ],
    "legs": [{ "startM": 0, "endM": 228.4, "distanceM": 228.4, "corners": 2, "longestStraightM": 131.1 }]
  },
  "laps": [
    {
      "processing": { "state": "ready", "stage": null, "error": null },
      "lapId": 812, "lapNumber": 2, "lapTime": 123.545, "carId": "ks_porsche_911_gt3_rs", "carName": "Porsche 911 GT3 RS",
      "carClass": "E", "pi": 0, "createdAt": "2026-12-10 13:06:11", "sessionId": 97, "sectorTimes": [41.2, 40.9, 41.445],
      "isValid": true, "classification": null, "invalidReason": null, "division": null, "notes": null
    }
  ]
}
```

- `laps`: every recorded Time Attack run (always empty for a sprint race) on the route as a `TrackLap` (`packages/tracks-catalogue/contracts/laps.ts`), the same shape `GET /api/tracks/:trackId/all-laps` serves, in run order (`lapTime` ascending, then creation time). No pagination. `sectorTimes` holds the route's three `sectors` timed from the run's checkpoint splits, in seconds; a sector bounded by a missed checkpoint is `0`. Checkpoint splits and the reset flag stay in `time_attack_runs`; the API does not expose them.
- `segments`: corners and straights in driving order, covering `0`–`lengthM`. Corners are numbered from 1 along the route; straights have no number or direction. `startIndex`/`endIndex` index `path` (inclusive).
- `sectors`: three sectors running checkpoint to checkpoint (`fromGate`, `toGate` index `gates`; 0 is the start, the last the finish), cut at the checkpoint nearest each third of the start-to-finish distance, each keeping at least one leg. A run's sector time is its timer at `toGate` less its timer at `fromGate` (0 at the start, `totalMs` at the finish, `splitsMs` between); a missed checkpoint leaves that sector untimed. Each lists the numbers of the corners starting in it. Empty when the route has fewer than three legs.
- `legs`: one per gate after the start (start → checkpoint 1, …, last checkpoint → finish). `corners` counts corners whose apex lies on the leg; `longestStraightM` is the longest straight clipped to the leg.

### `GET /api/track-boundaries/:trackId?gameId=ac-evo&routeId=<routeId>`

On a free-roam map's track id the existing boundary endpoint serves one route's edges, so replays of a run draw its road without the game's scenery: `{ "leftEdge", "rightEdge", "centerLine": <path>, "raceLine": null, "pitLane": null, "coordSystem": "acc" }`. Without `routeId`, or with a route the map does not ship, it returns `null`: the map itself has no boundary. Replays pass the run's `freeRoamRun.routeId`.

## Integration acceptance criteria

- **TA-1** The Eifel free-roam page is a map only; Time Attack routes are listed on the Tracks page at `/ac-evo/tracks/time-attack`.
- **TA-2** The Time Attack tab lists all 11 routes as cards like a circuit's (route outline, length, recording count, and best time and car once a run exists).
- **TA-3** Selecting a route opens `/ac-evo/tracks/<eifel id>/time-attack/<routeId>`, laid out like a circuit's track detail page: the map on the left, route facts on the right. Runs live on their own **Runs** page, `/ac-evo/tracks/<eifel id>/time-attack/<routeId>/runs`, which reuses the circuit Laps view (`TrackLaps`): pace statistics, sector columns, car filter, compare and delete, fastest first. It has no community leaderboard.
- **TA-4** A run opens the saved lap's replay, like the Laps table.
- **TA-5** Replaying a free-roam capture with a finished run records one valid lap with the frozen timer as lap time and one `time_attack_runs` row on the matching route with splits.
- **TA-6** Restarted attempts record invalid `car reset` laps and no run; driving outside runs creates no session.
- **TA-7** Deleting the run's lap removes it from both pages.
- **TA-8** The route page map opens zoomed to the route and draws its `path` as a white line along the roads, with muted gate badges (start, numbered checkpoints, finish).
- **TA-9** The route page shows the route's length and corner count, each leg's distance, corners and longest straight, the generated corner/straight `segments`, and three `sectors` of roughly equal distance.
- **TA-10** The AC EVO Tracks page shows each free-roam map as a card on top (not full width) marked **Interactive map**, counting its recordings, that opens its interactive map; then **Circuits** (`/ac-evo/tracks`), **Time Attack** (`/ac-evo/tracks/time-attack`) and **Sprints** (`/ac-evo/tracks/sprint-race`) tabs. Circuits lists every non-free-roam track; Time Attack and Sprints list the routes of their kind on every free-roam map, never mixed. Games without free roam show circuits only.
- **TA-11** A sprint race route opens `/ac-evo/tracks/<eifel id>/sprint-race/<routeId>` with the same Info view as a Time Attack route and no Runs tab; Back returns to the Sprints tab.
- **TA-12** Without the installed game's scenery (scene reader 404/503/error), a route's **3D** view draws the road between the route's `leftEdge` and `rightEdge`, and its status says the road edges are shown.
- **TA-13** A free-roam run's replay without the game's scenery draws its route's road edges from `/api/track-boundaries` with the run's `routeId`.
