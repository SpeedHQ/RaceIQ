# Track SVG migration — UI plan

Contract: [track-svg-migration-contract.md](track-svg-migration-contract.md). Parallel with: [backend plan](track-svg-migration-backend-plan.md). No dependency on extractions output.

## Scope

Remove client use of TUMFTM calibration; boundaries arrive already in game coordinates.

Owned paths:

- `apps/client/src/features/tracks-catalogue-host.tsx` — drop `calibrationComparison` and any calibration status/calibrate bindings.
- `packages/tracks-catalogue/client/**` — remove calibration panels/props consuming those bindings (locate with `lsp` references from the host bindings).
- `apps/client/src/components/live-track/LiveTrackMap.tsx` (~121–150) — remove per-lap boundary refetch that waited for calibration; fetch once per track identity.
- `apps/client/messages/*` — delete now-unused calibration strings in every locale.

Non-goals: `CarWireframe`/`CompareTrackMap` iRacing GPS calibration (`calibratedProjection`) — unrelated; map styling; racing-line overlay (already handled for `raceLine`).

## Acceptance

|ID|Criterion|Maps to|
|---|---|---|
|UI1|No client reference to `track-calibration` RPC routes; typecheck passes against new `AppType`.|IC5|
|UI2|FM and F1 analyse/live maps draw edges on first fetch; no refetch on lap completion.|IC4|
|UI3|FM Suzuka map renders recorded outline only, no error toast/console error.|IC2|
|UI4|No orphan Paraglide keys (lint/messages check).|repo rule|

## Edge cases

|Case|Handling|
|---|---|
|Boundary response `null`|Existing outline-only rendering path.|
|`raceLine` present for FM/F1 for first time|Existing overlay path used by ACC/AC Evo; verify visually.|
|Stale client cached `coordSystem: "tumftm"`|Value no longer produced; remove branch if any exists.|

## Verification

Main session runs shared E2E (backend plan step 3) plus a browser check of FM (Brands Hatch), F1 (Austin) and FM Suzuka analyse maps on seeded data; `bun run typecheck`, `cd apps/client && bun run lint`.
