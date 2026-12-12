# Track SVG migration — extractions repo plan

Contract: [track-svg-migration-contract.md](track-svg-migration-contract.md). Repo: `SpeedHQ/extractions` (local checkout `../extractions`).

## Spike findings (2026-12-12, Steam install `E:/SteamLibrary/steamapps/common/Forza Motorsport`)

|Fact|Evidence|
|---|---|
|Layout data lives in `media/pcfamily/tracks/<venue>/ribbon_NN.zip`; `AI/` members hold driving geometry.|`brandshatch/ribbon_00.zip` lists `AI/Track.geo`, `AI/Track.pit`, `AI/Lines*.rl`, `AI/LapSim.xml`.|
|Members use ZIP method 21 = XMemCompress LZX (window 2^17, 24-bit block sizes, `0xFF usize16 csize16` short-frame header, 32 KiB frames realigned to 16 bits).|Python prototype decodes every AI member to exact `file_size`; `LapSim.xml` decodes to valid XML.|
|Payloads are `MLPDataStart:` self-describing tables: `name:type:count:dim:offset`.|`Track.geo` fields: `fWaypointX/Y/Z`, `fNormalX/Y/Z`, `fLeftWallChi`, `fRightWallChi`, `fChiOptimal`, `TrackLimitsCenterX/Y/Z`, `TrackLimitsNormalX/Y/Z`.|
|Horizontal plane is geo `X`,`Y` (`Z` = height). RaceIQ FM `x` = geo X, `z` = geo Y.|—|
|Left = `TrackLimitsCenter + TrackLimitsNormal`, right = `TrackLimitsCenter − TrackLimitsNormal`.|All 71 shipped FM `*-boundaries.json` match within 0.000 m.|
|Ribbon → FM track ordinal from `media/base/ai/tracks.zip` names `<venue>/ribbon_NN/difficulty/track_<ordinal>_…`.|102 ribbons decoded; 71 map to shipped ordinals, 31 to layouts not in `tracks.csv`.|
|Pit lane = `pitin` + `pitabort` + `pitout` from `Track.pit` (float3, horizontal = x,z). Joins ≤ 0.12 m; ends sit on track.|Brands Hatch GP. 30 ribbons lack usable pit data (stub, 2-point, or missing member).|
|Suzuka (`ribbon_00..04`), Fujimi Kaido 01–13, homespace, prototypetrack10, Silverstone 04–05: AI members are stub local headers with no data in this install.|Suzuka `ribbon_00.zip` AI headers sit back-to-back with zero payload.|
|`fChiOptimal` racing line (`fWaypoint + fNormal × chi`) leaves track limits on up to 59 % of stations on some layouts.|Semantics unverified → not exported (D5).|

## Scope

Owned files:

- `src/games/fm-2023/lib/lzx.ts` — XMem LZX decoder (port of the validated prototype).
- `src/games/fm-2023/lib/zip.ts` — central-directory reader returning raw member bytes; method 21 → LZX, 8 → inflate, 0 → stored; detects stub members (payload overruns file) and reports them.
- `src/games/fm-2023/lib/mlp.ts` — `MLPDataStart` table parser.
- `src/games/fm-2023/export-raceiq.ts` — enumerate ribbons, map to ordinals, build edges/center/pit/start-finish, write `output/fm-2023/tracks/<slug>.track.svg` and copy into RaceIQ `packages/game-fm-2023/assets/tracks/`; summary `written / unmapped / stub / failed`.
- `src/games/shared/native-svg.ts` — contract serializer (shared with F1).
- `src/games/f1-2025/export-raceiq.ts` — converts RaceIQ F1 native JSON (no F1 asset extractor in scope).
- `package.json` scripts `export:fm-2023`, `export:f1-2025`; `README.md` usage; `test/fm-2023-extract.test.ts`.

Non-goals: racing line (until D5 validated); FM layouts absent from `tracks.csv`; Suzuka (D3); other games' exporters; the pre-existing uncommitted ac-evo edits in the checkout (commit only owned paths).

## Tasks

1. Port LZX + zip + MLP readers; unit test against a committed small fixture (a decoded `LapSim.xml`/`Lines1.rl` pair is under 1 KiB compressed; copyright-safe test uses synthetic LZX streams if game bytes may not be committed).
2. Exporter: `--game <install dir>` (default Steam discovery), `--raceiq <path>`. Slug = existing RaceIQ FM file stem (`brands-hatch-860`); ordinal from `tracks.zip`.
3. Parity gate: before writing, compare extracted edges with RaceIQ JSON when present; any deviation > 0.01 m fails the run.
4. F1 converter via shared serializer.

## Acceptance

|ID|Criterion|Maps to|
|---|---|---|
|X1|`bun run export:fm-2023` writes 71 SVGs (every shipped ordinal except 37/38) and reports Suzuka as `stub`; exit 0. `export:f1-2025` writes 24.|IC1, D3|
|X2|Parity gate passes for all 71 FM layouts (0.01 m).|IC1|
|X3|Pit lane emitted only where `pitin+pitabort+pitout` joins ≤ 1 m and ends ≤ 25 m from the centerline.|D2|
|X4|Corrupt/stub member → layout reported, run continues; unknown compression method → hard failure naming member.|edge case|

## Verification (extractions owner)

`bun test test/fm-2023-extract.test.ts`; both export commands against the RaceIQ checkout; `git -C <raceiq> status packages/game-*/assets/tracks` shows only new SVGs.
