# GT7 Daily Race track-label research

Scope: weeks overlapping 26 September–26 December 2026, inclusive. Monday
21 September is included because its events extended to 28 September.
42 race slots, 32 distinct layouts. The [GT Coach archive](https://gtcoach.app/gt7/daily-races/)
is used only to identify event/layout facts; no proprietary map, coaching
content or telemetry is bundled. Cross-check live week with
[DG EDGE](https://www.dg-edge.com/articles/news/gt7-daily-races-week-52-prius-at-sugo-gr-4-at-red-bull-ring-and-gr-3-at-autumn-ring-west/811).
Official published counts: [Gran Turismo](https://www.gran-turismo.com/us/gt7/tracklist/).
Survey counts: public CC0 [GT7 track index](https://github.com/jbhoorasingh/gt7-datalogger-track-data/blob/main/index.json), Git blob `fc0d78474a754abc943548c27d82424bf6566298` as of 26 December.
Survey count agreement does **not** imply official numbered coordinates.

| Layout | ID | Slots | GT7 turns | Survey apex labels | Status |
|---|---|---:|---:|---:|---|
| SUGO International Racing Course | `4bf61b` | 4 | 13 | 14 | Different counts; reconcile scheme |
| Red Bull Ring | `f3f7f9` | 3 | 10 | 10 | Candidate; check apex placement |
| Autumn Ring - West | `a0b68f` | 1 | 32 | No survey | Missing |
| Autumn Ring | `6f7618` | 1 | 17 | 17 | Candidate; check apex placement |
| Brands Hatch Grand Prix Circuit | `3f4c16` | 1 | 9 | 13 | Different counts; reconcile scheme |
| Circuit de Barcelona-Catalunya GP Layout No Chicane | `a5d0f0` | 1 | 14 | No survey | Missing |
| Daytona Road Course | `c58e28` | 2 | 12 | 12 | Candidate; check apex placement |
| Autodrome Lago Maggiore - Full Course (Reverse) | `71b4d8` | 2 | 17 | No survey | Missing |
| Yas Marina Circuit | `d3bd76` | 1 | 16 | 17 | Different counts; reconcile scheme |
| Sardegna - Road Track - A | `e9eec1` | 2 | 15 | 15 | Candidate; check apex placement |
| Autodrome Lago Maggiore - Full Course | `5ba087` | 1 | 17 | 17 | Candidate; check apex placement |
| Kyoto Driving Park - Miyabi | `53f1ef` | 1 | 7 | 7 | Candidate; check apex placement |
| Kyoto Driving Park - Yamagiwa | `6dfca5` | 2 | 15 | No survey | Missing |
| 24 Heures du Mans Racing Circuit | `c272b2` | 1 | 38 | 38 | Candidate; check apex placement |
| Blue Moon Bay Speedway - Infield A | `890aef` | 1 | 10 | 10 | Candidate; check apex placement |
| Deep Forest Raceway | `0457d4` | 1 | 18 | 18 | Candidate; check apex placement |
| Suzuka Circuit | `6e378b` | 2 | 20 | 19 | Different counts; reconcile scheme |
| Suzuka Circuit East Course | `4414cb` | 1 | 9 | 9 | Candidate; check apex placement |
| Trial Mountain Circuit | `802508` | 1 | 15 | 0 | Unlabelled |
| Michelin Raceway Road Atlanta | `da093f` | 1 | 12 | 13 | Different counts; reconcile scheme |
| Dragon Trail - Gardens | `1a1157` | 1 | 17 | 17 | Candidate; check apex placement |
| Grand Valley - Highway 1 | `c2fd94` | 1 | 18 | 18 | Candidate; check apex placement |
| Watkins Glen Long Course | `60d74b` | 1 | 11 | 15 | Different counts; reconcile scheme |
| Willow Springs International Raceway: Big Willow | `381321` | 1 | 10 | 10 | Candidate; check apex placement |
| Circuit Gilles-Villeneuve | `e86599` | 1 | 14 | 16 | Different counts; reconcile scheme |
| Autódromo de Interlagos | `101516` | 1 | 15 | 15 | Candidate; check apex placement |
| Circuit de Spa-Francorchamps | `3c4be1` | 1 | 21 | 19 | Different counts; reconcile scheme |
| Sardegna - Road Track - B | `394c28` | 1 | 13 | 14 | Different counts; reconcile scheme |
| Nürburgring GP | `2066d9` | 1 | 17 | No survey | Missing |
| Tokyo Expressway - East Clockwise | `779efe` | 1 | 13 | 13 | Candidate; check apex placement |
| WeatherTech Raceway Laguna Seca | `6cdd45` | 1 | 11 | 0 | Unlabelled |
| Fuji International Speedway | `d066e4` | 1 | 16 | 0 | Unlabelled |

Prioritize current/frequent races, then common layouts. SUGO's [operator map](https://www.sportsland-sugo.co.jp/assets/docs/course/c-racing/2026_racing-course_layout.pdf)
has 13 numbered turns; compare its 14 survey markers individually.
[Red Bull Ring's official map](https://www.redbullring.com/en/events-tickets/formula-1/formula-1-circuit/) and
[FIA Interlagos circuit map](https://www.fia.com/system/files/decision-document/2026_sao_paulo_grand_prix_-_competition_notes_-_circuit_map_pit_lane_drawing_emergency_exits_map_and_red_zone.pdf)
provide genuine numbered references. For Autumn Ring West, [Polyphony](https://www.gran-turismo.com/us/gt7/events/gtws2026/worldfinals/race_info/)
publishes 32 turns but the survey is missing. [GT Coach's guide](https://gtcoach.app/gt7/daily-races/2026-w52-race-c-autumn-ring-west/)
shows a numbered map as a visual reference; do not redistribute it as an asset.
Other fictional layout references: [Trial Mountain](https://gtcoach.app/gt7/tracks/trial-mountain/),
[Kyoto Yamagiwa](https://gtcoach.app/gt7/tracks/kyoto-yamagiwa/), [Lago Maggiore Full Reverse](https://gtcoach.app/gt7/tracks/autodrome-lago-maggiore-reverse/).
Use independently captured geometry and verify the lap origin and direction.

## Weekly event matrix

| Monday (2026) | Race A | Race B | Race C |
|---|---|---|---|
| 21 Sep | Laguna Seca | Fuji | Sardegna A |
| 28 Sep | Tokyo East Clockwise | Lago Maggiore Full Reverse | Red Bull Ring |
| 5 Oct | Nürburgring GP | Kyoto Yamagiwa | Daytona Road |
| 12 Oct | Red Bull Ring | Spa | Sardegna B |
| 19 Oct | Gilles-Villeneuve | Interlagos | Suzuka |
| 26 Oct | SUGO | Big Willow | SUGO |
| 2 Nov | Dragon Trail Gardens | Grand Valley Highway 1 | Watkins Glen Long |
| 9 Nov | Suzuka East | Trial Mountain | Road Atlanta |
| 16 Nov | Blue Moon Bay Infield A | Deep Forest | Suzuka |
| 23 Nov | Kyoto Miyabi | Kyoto Yamagiwa | Le Mans |
| 30 Nov | Sardegna A | SUGO | Lago Maggiore Full |
| 7 Dec | Daytona Road | Lago Maggiore Full Reverse | Yas Marina |
| 14 Dec | Autumn Ring | Brands Hatch GP | Barcelona No Chicane |
| 21 Dec | SUGO | Red Bull Ring | Autumn Ring West |

The event facts are from the [GT Coach historical archive](https://gtcoach.app/gt7/daily-races/);
layout aliases above map to the simulator-specific IDs in the coverage table.

## Tsukuba pilot (additional frequent/test circuit)

Official game count 8, survey contains 12 unnamed apex markers (no entry/exit
or direction). The operator's [Course 2000 guide](https://www.tsukuba-circuit.jp/guide/course-spec.html)
and [facility map](https://www.tsukuba-circuit.jp/guide/guidemap.html) identify
First Corner, S-Curve, First Hairpin, Dunlop, the fast left 80R/170R car
route, Second Hairpin and Final Corner. This implementation subdivides the
S-Curve into two geometry-derived bends. It does not assign any official
corner numbers, and the estimated flag remains true. CC0 surveyed apexes
are in [public bundle](https://github.com/jbhoorasingh/gt7-datalogger-track-data/blob/main/tracks/tsukuba-circuit.json),
Git blob `797f3d712990741b4ab0f0c91542f1ad2e58ec6f`; matching signature
blob `dc3000ab9c85d9828217a7fea69e091c6031acd4`. Each apex projected to
signature path length 2063.19 m with residual 1.5–7.5 m; distances indexed
from path origin: 233, 293, 449, 528, 612, 660, 823, 968, 1097, 1194, 1241,
1868. Alignment uses estimated geometry regions including the two weak
S bends, checks direction and apex placement before adopting labels, and
fails closed to existing generic estimates if geometry changes.

The [GT Coach Tsukuba example](https://gtcoach.app/gt7/time-trials/2026-w49-time-trial-tsukuba-circuit/)
uses nine turns; other games use twelve. This is why numeric agreement alone
is insufficient. Do not stamp the human-only shared verification ledger.
