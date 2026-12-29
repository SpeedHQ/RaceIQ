---
status: accepted
---
# Keep game asset packs in the data directory and treat the folder as the state

## Context

Every installer carried the track maps and car images of all games, although most drivers use one or two ([issue 113](https://github.com/SpeedHQ/RaceIQ/issues/113)). Each app update downloaded all of them again.

## Decision

1. A release has one zip per game with heavy files, and `asset-packs.json` with the size, file count and SHA-256 of each zip. The installer contains the manifest instead of the files. A build without a manifest, such as Docker or a local build, keeps all files and never downloads.
2. The server installs packs in `<data directory>/asset-packs/<game>/<version>`, for the games that the driver shows in RaceIQ. Hiding a game keeps its pack.
3. The folder's presence is the installed state. A pack is checked and extracted in a `.stage-*` folder on the same volume, then renamed into place. No database row or marker file can disagree with the disk.
4. After an app update, the newest older version serves files until the current one is installed. Only then is the older version removed.
5. Files that a game borrows from another game's tracks are copied into its own pack, so no pack depends on another.
6. Server code gets these files only through `gamePackFile` and `gameTrackSvgFile`. They return `null` for a missing file, and results that depend on a missing pack are not stored.

## Alternatives

- **Packs beside the app:** the installer replaces that folder on every update, and it is not writable on every system.
- **State in SQLite:** a second copy of what the disk already shows, which goes wrong when a driver deletes or restores the folder.
- **One shared pack for borrowed tracks:** saves some space, but a game would need two downloads before it works.

## Consequences

- The first start after an update downloads the packs of the shown games once more.
- A file deleted from inside an installed pack is not noticed. Deleting the game's folder downloads the pack again.
- Lap start and corner positions can be missing while a pack downloads. Laps are saved, and their analysis is stored after the pack arrives.
- A release without one of its zips leaves new installs without that game's maps, so the draft release step fails when a zip is missing.
