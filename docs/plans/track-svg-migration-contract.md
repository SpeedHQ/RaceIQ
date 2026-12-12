# Track SVG migration — shared contract

Issues: #610 (F1 25 boundaries → SVG), #611 (FM 2023 boundaries → SVG), #612 (replace TUMFTM with SVG), #613 (remove TUMFTM).

Plans bound by this contract:

- [Extractions plan](track-svg-migration-extractions-plan.md) — `SpeedHQ/extractions` exporters (producer).
- [Backend plan](track-svg-migration-backend-plan.md) — RaceIQ loaders, routes, TUMFTM/calibration removal (consumer).
- [UI plan](track-svg-migration-ui-plan.md) — RaceIQ client calibration surfaces.

## Decisions (agreed 2026-12-12)

|ID|Decision|
|---|---|
|D1|FM 2023 SVGs come from a new game-asset exporter in the extractions repo reading `media/pcfamily/tracks/<venue>/ribbon_NN.zip` → `AI/Track.geo` (track limits, waypoints, optimal-line offset) and `AI/Track.pit` (pit lane). Spike 2026-12-12 proved the existing 71 FM `*-boundaries.json` are byte-identical (0.000 m) to `Track.geo` `TrackLimitsCenter ± TrackLimitsNormal`. F1 25 SVGs convert RaceIQ's existing native JSON until an F1 asset extractor exists.|
|D2|Each SVG combines every available line: left/right track limits, center line, racing line, pit lane, start/finish.|
|D3|FM Suzuka (ordinals 37, 38) `ribbon_00..04.zip` in the local Steam install contain AI entries with no data (stub local headers). Ships without boundaries until a complete install is extracted; the map shows only the recorded outline.|
|D4|One coordinated change set covers #610–#613. TUMFTM data, readers, importers and calibration are deleted; no fallback remains.|
|D5|Racing line comes only from a real, validated source. FM candidate: `Track.geo` `fWaypoint + fNormal × fChiOptimal`; unvalidated (leaves track limits on 25 % of Sebring stations), so omitted until checked against recorded laps. Never synthesised from the centerline.|

## Artifact: `<slug>.track.svg`

Location: `packages/game-fm-2023/assets/tracks/` and `packages/game-f1-2025/assets/tracks/`, alongside existing ACC/AC Evo/AMS2/LMU assets.

Slug: FM uses the existing per-layout file stem (`brands-hatch-860`, `brands-hatch-indy-861`); F1 uses its existing slug (`austin`). Slug set equals today's `*-boundaries.json` set exactly (71 FM, 24 F1).

Coordinates: SVG `x` = game world X, SVG `y` = game world Z, one unit per metre, no reflection or offset. `viewBox` = bounding box of all paths. Round-trip error ≤ 0.01 m versus source JSON. (Same convention the ACC loader in `packages/shared/racing/tracks/geometry/acc-svg.ts` already parses: `{ x, z: y }`.)

Elements (one `<path>` each, absolute `M`/`L` commands only):

|class|Required|Source|Semantics|
|---|---|---|---|
|`track-limit left`|yes|`leftEdge`|Left road edge in driving direction, starting at start/finish station.|
|`track-limit right`|yes|`rightEdge`|Right road edge, same station count and order as left.|
|`center-line`|yes|`*-centerline.csv`|Native centerline as shipped today.|
|`racing-line`|optional (D5)|fastest valid recorded lap|Driving line, not geometry.|
|`pit-lane`|optional|`pitLane`|Omitted when source has none.|
|`start-finish`|yes|station 0 of left/right|Two-point segment `M left0 L right0`.|

Elevation attributes (optional, emitted whenever the source carries them):

|Attribute|On|Source|Semantics|
|---|---|---|---|
|`data-elevation`|`track-limit left` / `track-limit right`|edge point `y`|Space-separated game world Y (metres), one value per path vertex. All FM 2023 layouts; F1 25 edges carry no Y. Spectate and 3D replay lift track edges with it.|
|`data-altitude`|root `<svg>`|`altitude`|Space-separated station elevation (metres), indexed like the track-limit vertices. All FM 2023 and F1 25 sources. Served as `altitude` by `/api/track-outline` for FM 2023.|

`data-elevation` writes `NaN` for a vertex whose source Y is missing; that vertex loads without `y`. Loaders ignore an elevation list whose length differs from its vertex count.

Not carried: `waypoints` (no production reader; verified in backend plan B1).

Example (truncated):

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-812.4 -301.2 1630.0 905.7">
  <path class="track-limit left" d="M 12.10 40.22 L 13.05 44.91 …"/>
  <path class="track-limit right" d="M 2.80 41.70 L 3.71 46.40 …"/>
  <path class="center-line" d="M 7.45 40.96 L …"/>
  <path class="pit-lane" d="M …"/>
  <path class="start-finish" d="M 12.10 40.22 L 2.80 41.70"/>
</svg>
```

## API boundary: `GET /api/track-boundaries` (unchanged shape)

Response for FM 2023 / F1 25 after migration:

|Field|Type|Rule|
|---|---|---|
|`leftEdge`, `rightEdge`|`{x,z}[]`|From SVG; native coords; never transformed.|
|`centerLine`|`{x,z}[]`|From SVG `center-line`.|
|`raceLine`|`{x,z}[] \| null`|SVG `racing-line` or `null`.|
|`pitLane`|`{x,z}[] \| null`|SVG `pit-lane` or `null`.|
|`coordSystem`|`"forza" \| "f1-2025"`|Unchanged values.|

Track with no SVG (FM 37/38, any unknown ordinal): `null` body, HTTP 200 (current "no boundaries" behaviour).

Removed values/endpoints: `coordSystem: "tumftm"`; `/api/track-calibration/:trackId`, `/api/track-calibration/:trackId/comparison`, stored-lap calibrate endpoint. Clients must not call them after the UI plan lands.

## Integration acceptance criteria

|ID|Criterion|
|---|---|
|IC1|For every FM/F1 slug, `/api/track-boundaries` edges equal the pre-migration JSON edges within 0.01 m (point-for-point after resampling-free load).|
|IC2|FM ordinals 37 and 38 return `null`; live/analyse map renders recorded outline without error.|
|IC3|`rg -i tumftm` over the RaceIQ repo returns only `CHANGELOG.md`/`UNRELEASED.md` history.|
|IC4|Seeded Playwright analyse map for FM and F1 draws track limits (`apps/e2e/tests/seeded/analyse/cross-game.spec.ts`).|
|IC5|No request to removed calibration endpoints during seeded E2E runs.|
