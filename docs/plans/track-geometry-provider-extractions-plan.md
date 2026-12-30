# Track geometry provider — extractions repo plan

Contract: [track-geometry-provider-contract.md](track-geometry-provider-contract.md) (D2, D3, C2, C4, E2, E3). Repo: `SpeedHQ/extractions` (local checkout `/Users/acoop/Documents/GitHub/extractions`, currently behind `origin/main` 8624924).

Handedness is fixed where geometry is written. RaceIQ code never flips geometry.

## Scope

In: every exporter that writes RaceIQ track geometry writes the canonical frame (D3); re-export and copy the output into RaceIQ assets.
Out: RaceIQ loaders/providers ([backend plan](track-geometry-provider-backend-plan.md)), client ([UI plan](track-geometry-provider-ui-plan.md)), car/scene assets (stay native; scenery mirrored only via `sceneFlipX`, contract D5).

## Owned files

|Game|Exporter|Frame helpers|RaceIQ asset target|
|---|---|---|---|
|FM 2023|`src/games/fm-2023/export-raceiq.ts`|—|`packages/game-fm-2023/assets/tracks/`|
|F1 25|`src/games/f1-2025/export-raceiq.ts`|—|`packages/game-f1-2025/assets/tracks/`|
|ACC|`src/games/acc/export-raceiq.ts`, `extract-tracks.ts`, `lib/svg.ts`|—|`packages/game-acc/assets/tracks/`|
|AC EVO|`src/games/ac-evo/export-raceiq.ts`, `extract-assets.ts`|`lib/scene-transform.ts`|`packages/game-ac-evo/assets/tracks/`|
|LMU|`src/games/lmu/export-raceiq.ts`, `extract-assets.ts`|`source-frame.ts`, `verify-world-geometry.ts`|`packages/game-lmu/assets/tracks/`|
|AMS2|`src/games/ams2/export-raceiq.ts`, `extract-track.ts`|—|`packages/game-ams2/assets/tracks/`|

iRacing has no exporter here; its official outline is handled in RaceIQ (backend plan B2).

## Tasks

- **X0.** Fast-forward local checkout to `origin/main`.
- **X1. Shared canonical writer.** One helper (e.g. `src/games/canonical-frame.ts`) taking a per-game `nativeMirrorX` constant set from RaceIQ backend B1's audit; every exporter routes points through it before serializing SVG paths, `data-heights` order untouched.
- **X2. Per-game exporters** (parallel, one owner per game dir): apply X1 for games B1 marks mirrored; leave canonical ones unchanged but still declare `nativeMirrorX: false` so the rule is explicit.
- **X3. Verify in repo:** extend `verify-world-geometry.ts` (LMU) and add equivalent per-game checks: shoelace sign vs published direction for the circuit list in the backend plan B1.
- **X4. Re-export** each mirrored game. Extraction needs the installed games, so it runs on the `beast` machine through the Orca CLI: run `bun run export:<game>` there, commit and push to `SpeedHQ/extractions`, then copy output into the RaceIQ asset dirs; RaceIQ E2 + E3 confirm. Runs only after this plan is approved.
- **X5. README** in extractions documents the canonical frame and `nativeMirrorX`.

## Edge cases

|Case|Handling|AC|
|---|---|---|
|Mirror vs reversed point order|Fix only the mirror; point order follows lap direction already verified by RaceIQ B1 turn-sign test|C2|
|LMU right edge stored reversed|Order handled by RaceIQ parser; X1 changes X only|C2|
|AC EVO free-roam routes + road edge strips|Same writer for every route path, so routes and map stay consistent|E4|
|AC EVO Tourist sharing Nordschleife coords|Both exported through same `nativeMirrorX`|E4|
|`data-heights`|Y unaffected by X mirror|C2|
|FM Suzuka stub member|Unchanged; still reported as stub|C4|
|F1 25 source JSON inherited RaceIQ's old `-posX`|`export:f1-2025` negates X back to raw F1 world (canonical); F1 `nativeMirrorX` describes the source JSON, not the game|C2, C8|
|FM 2023 raw world mirrored, axis varies per track (game quirk)|`export:fm-2023` mirrors via `toCanonicalFm(points, ordinal)` (`FM_X_MIRROR_ORDINALS`); matches FM parser `fmMirrorsX` (backend B10)|C2, C8|
|Scene transforms (`scene-transform.ts`)|Scenery stays native; do not apply X1|C6|

## Verification

Per exporter: `bun run export:<game>` exits 0; X3 checks pass. In RaceIQ: E2, E3, E5, E7 after asset copy.

## Acceptance

C2 and C4 for FM 2023, F1 25, ACC, AC EVO, LMU, AMS2.
