---
status: accepted
---
# Keep game packs in their own repository, with their own versions

## Context

[ADR 0034](0034-game-asset-packs-in-the-data-directory.md) moved track maps and car images out of the installer, but every RaceIQ release would still carry all packs, and every app update would download them again. Birds-eye track pictures make the files much larger. These files are derived from the games, so a removal request should not affect the application's repository.

## Decision

1. `SpeedHQ/raceiq-game-packs` holds the source files. Developers change them there through pull requests.
2. It publishes packs the way `raceiq-voices` does: one versioned release with a zip and a `.json` for each game. The app installs the newest release it is compatible with, without an app update.
3. A pack is downloaded again only when that game's content changed.
4. Car and track lists, corner data and guides live in the pack repository too, so a wrong name or broken link is fixed in one place. Each app build includes a copy for games without an installed pack.
5. This replaces point 1 of ADR 0034, and "version" in its folder path now means the version of the pack's content. Its other points stay.

## Alternatives

- **Publish only the zips there:** the pictures would still be committed to RaceIQ.
- **One repository per game:** seven sets of workflows and pins for the same process.

- **Pin pack versions in each app release:** contributed tracks and images would wait for the next RaceIQ release.

## Consequences

- A faulty pack can reach drivers without an app release, so pull requests are checked and releases are started by hand.
- Developers and CI download the files before they build or test.
- Files committed to RaceIQ before this decision stay in its git history.

Plans: [contract](../plans/game-pack-repository-contract.md), [UI](../plans/game-pack-repository-ui-plan.md), [server and packaging](../plans/game-pack-repository-backend-plan.md).
