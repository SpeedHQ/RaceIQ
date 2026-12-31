# Game packs and v1 setup: server and packaging plan

Contract: [game pack repository and v1 setup](game-pack-repository-contract.md). UI work: [UI plan](game-pack-repository-ui-plan.md). Decision: [ADR 0037](../adr/0037-game-packs-in-their-own-repository.md).

## Scope

The pack repository, pack building and publishing, the pack service, setup state, development downloads and the release workflow. No wizard UI. Rewriting RaceIQ's git history is out of scope: files committed before this change stay in that history.

## Phase 1: repository and releases

1. Create `SpeedHQ/raceiq-game-packs` with one folder per game, a contributor guide, a source notice, and an address for removal requests. Keep existing licence notices beside their files.
2. Follow `raceiq-voices`: a `tools/build.ts` and a manually started release workflow that skips an existing tag. Reuse the pack building rules in `packages/tooling-build/src/build/asset-packs.ts`, including tracks borrowed from another game. (P9, E13)
3. Add the pull request checks and pictures from the contract. (E11, E12)
4. Set `contentVersion` by comparing content with the previous release, and attach the previous zip again when nothing changed. (P2)

## Phase 2: development files

1. Extend the pinned download used for fixtures (`packages/test-support/src/data/remote-fixtures.ts`) to a pinned commit of the pack repository, instead of adding a second mechanism. Files go to their current paths, now ignored by git.
2. Development, tests, Docker and other source builds pull what they need first.
3. Remove `packages/game-*/assets` from RaceIQ only after CI passes with pulled files. The capture command writes pictures and their `index.json` to the same ignored paths.

## Phase 3: service and setup state

1. Find the newest compatible release the way `packages/live-engineer/server/voice-pack-service.ts` does, sharing its version and redirect code instead of copying it. Install by `contentVersion`, and keep the older version serving until the new one is installed. (P2, P5, P9, E1, E8, E10, E14)
2. Start downloads on `gamesChosen` instead of `onboardingComplete`. (P1, P6, E3, E4)
3. Add `setupVersion`, `gamesChosen` and `setupDue` as defined in the contract. Recording never waits for setup. (P3, E5, E6, E7)

## Phase 4: track and car data

1. Move the car and track lists, segments, corner names and guides to the pack repository and check every link between data and files there. (P9, P10, E12)
2. Read this data from the installed pack chosen at start, or from the built-in copy, through one function on the server. (P10, E15, E16)
3. Serve it at `GET /api/game-data/<gameId>` and load it in the web app before a game's pages show. (P10, E17)
4. Test S12.

## Phase 5: release

1. Remove `build-packs`, the zip files and `asset-packs.json` from `.github/workflows/release.yml`. Fail the release when the descriptor's pack release is missing a game.
2. Assert that release folders contain no game assets. (P7)

## Owned files

`packages/shared/platform/runtime/asset-packs.ts`, `packages/backend-core/runtime/asset-packs/`, `packages/runtime-config/settings.ts`, `apps/backend/src/routes/auth-routes.ts`, `apps/backend/src/runtime/`, `packages/tooling-build/src/build/`, `.github/workflows/`, the pack descriptor, and the pack repository.

## Risks

- **Removal requests:** they would reach the pack repository. The app must keep working without it (E9). Images already in RaceIQ's public history are not covered by the move.
- **A bad pack reaches drivers without an app update:** the pull request checks and the manual release step come first, and a fix is a new release. The major version keeps packs away from apps that cannot read them.

## Verification

- Extend `apps/backend/test/integration/runtime/asset-packs-server.test.ts` for S2, S5, S7 and E10.
- Extend `apps/e2e/tests/upgrade/source-release.spec.ts` for S3, and add S8.
- Run S10 on a real release build.
- Complete when every criterion and edge case in the contract has a passing scenario.
