# Game pack repository and v1 setup contract

Implementation plans: [UI](game-pack-repository-ui-plan.md), [server and packaging](game-pack-repository-backend-plan.md).
Decision: [ADR 0037](../adr/0037-game-packs-in-their-own-repository.md).

## Goal

Game images and track files live in, and are downloaded from, `SpeedHQ/raceiq-game-packs`. The installer has none of them. The setup wizard asks which games the driver plays and downloads those packs in the background. Everyone who updates to v1 completes the wizard once.

## Contents

|In the pack repository|In the app|
|---|---|
|One folder per game: track maps, car images, birds-eye pictures, `images/tracks/index.json` (the ground each picture covers), car and track lists, corner data, corner names and track guides|Setups, parsers and game rules|

The 3D car models in `apps/client/public/models` and voice packs are out of scope.

## Track and car data

- The pack repository is the only place this data is edited: `<gameId>/` has the car and track lists, `<gameId>/tracks/` has the track maps and `<slug>-segments.json` files, and `<gameId>/images/` has the pictures; `shared/tracks/` has the corner names and guides that several games use. The top of a zip has the same layout as its game folder. The zip adds `shared/tracks/` with the shared files its tracks use and `borrowed/<gameId>/` with the maps and corner data taken from another game's folder, in the same layout. The browser gets pictures from `/game-images/<gameId>/`, which is that game's `images/`.
- RaceIQ keeps no tracked copy. `assets:pull` places the files of the pinned `sourceCommit` at `packages/game-<gameId>-metadata/assets/` (lists and corner data), `packages/game-<gameId>/assets/` (maps and pictures) and `packages/shared/data/tracks/` (shared files), and every build includes them. This built-in copy is used until a pack is installed, and for games without a pack.
- On start, the server uses an installed pack's track and car data when it passes the same schema checks as the built-in copy, otherwise the built-in copy for that whole game. Data from two versions is never mixed within a game.
- A pack installed while RaceIQ runs changes images at once, but track and car data only on the next start, so corners never change during a session.
- `GET /api/game-data/<gameId>` returns the data the server uses: `{ "gameId", "contentVersion": string | null, "cars", "tracks" }`; `null` means built-in. The web app starts with its built-in copy and replaces it with this answer before it shows pages for that game. A failed request keeps the built-in copy.
- Every link between data and files is checked in the pack repository: a car, track or corner entry that points to a missing file fails the pull request, and so does a file no entry uses. A known gap, such as a track without a birds-eye picture, is a warning. One pull request can therefore fix a broken link completely.
- Car and track IDs are permanent. The pull request check refuses a removed or reused ID. A change that older apps cannot read needs a new major pack version.

## Releases

Packs work like the Live Engineer voice packs in `SpeedHQ/raceiq-voices`.

- One release has every game: tag `game-packs-v<version>`, with `raceiq-game-<gameId>-<version>.zip` and a `.json` beside it. All games share the release version. Published tags are never replaced.
- The `.json` file:

```json
{ "gameId": "ac-evo", "packageVersion": "1.2.0", "contentVersion": "1.1.0", "bytes": 1, "unpackedBytes": 1, "entries": 1, "sha256": "<64 hex>" }
```

- Every field is required. `contentVersion` is the last release that changed this game's content. A zip whose `contentVersion` is older than the release is the same file as before, byte for byte.
- RaceIQ commits one descriptor, `{ "packageVersion": "1.0.0" }`: the oldest release this app accepts. A release is compatible when it has the same major version and is not older. A change that older apps cannot read raises the major version.
- The app reads the newest tag from the `releases/latest` redirect, on start and every four hours. If that tag is not compatible or cannot be read, it uses the version in the descriptor.
- Installed folder: `<data directory>/asset-packs/<gameId>/<contentVersion>`. The folder's presence stays the only installed state ([ADR 0034](../adr/0034-game-asset-packs-in-the-data-directory.md)). The app downloads only when the wanted `contentVersion` is not installed. A replaced version stays until the next start, for pages that are still open (E14).
- Release builds always use packs. Development, Docker and other source builds use the files from the pinned commit and never download packs while running.

## Contributions

1. A developer opens a pull request in `raceiq-game-packs` that adds or changes track files or images.
2. Checks build the zips of the changed games and refuse unreadable images or track files, unknown games, names no car or track uses, and zips over the size limits. The pull request gets a before and after picture of each changed track or image.
3. After merging, a maintainer runs the release workflow with the new version. It publishes one release with a zip and `.json` per game.
4. RaceIQ installs that are compatible download the changed packs in the background, without an app update.

A new car or track, a corrected name or a moved corner needs only a pull request in the pack repository.

## Settings

|Field|Type|Default|Meaning|
|---|---|---|---|
|`onboardingComplete`|boolean|`false`|Unchanged. Setup was completed at least once.|
|`setupVersion`|string|`""`|App version in which setup was last completed. Written by the server, never by the client.|
|`gamesChosen`|boolean|`false`|The driver saved the games step. Downloads start only when this is true.|

- The server sets `setupVersion` to the running app version when a request sets `onboardingComplete: true`.
- **Setup is due** when `onboardingComplete` is false, or when the running version is 1.0.0 or later and `setupVersion` is empty or below 1.0.0.
- Saving the games step sends `hiddenGames` and `gamesChosen: true` in one request.
- The server also keeps `setupVersion` and `gamesChosen` in `<data directory>/setup-state.json`, because v0.29 drops settings it does not know (E7).
- An app below 1.0.0 treats `onboardingComplete: true` as `gamesChosen: true`, so testers of earlier builds keep their downloads.

## API

`GET /api/auth/status` keeps its shape and gains one required field:

|Field|Type|Meaning|
|---|---|---|
|`setupDue`|boolean|The client must show the wizard. Replaces `onboardingComplete` for that decision.|

`onboardingComplete: true` with `setupDue: true` means a returning driver. Authentication rules do not change: a driver who must sign in signs in first.

The `asset-packs` WebSocket message keeps its shape. It lists the packs of shown games, and is empty until games are chosen.

## Acceptance criteria

|ID|Observable result|
|---|---|
|P1|Saving the games step starts downloads of the chosen games only, and every later wizard step works during them.|
|P2|An app update or pack release that does not change a game's content downloads nothing for that game.|
|P3|A v0.29 user sees the wizard once on v1, with games and settings filled in. Laps, sessions and settings are unchanged after it.|
|P4|Offline or after a failed download, the wizard can be finished, pages open with plain maps, and the download is retried.|
|P5|A zip with a wrong size or hash is never installed, and the older installed version keeps serving files.|
|P6|Showing a game later downloads its pack; hiding a game keeps its pack.|
|P7|A release build contains no track map, car image or birds-eye picture.|
|P8|Compare and 2D Coaching show the birds-eye picture from an installed pack without opening a 3D track.|
|P9|A merged change is published as one release with a zip per game, and a running compatible app installs the changed packs without an app update.|
|P10|A car name, track name or corner changed only in the pack repository appears in RaceIQ after the pack is installed and RaceIQ is restarted, without an app release|

## Edge cases

|ID|Case|Expected result|Affects|
|---|---|---|---|
|E1|The app closes in the middle of a download|No partial pack is visible; the download restarts on the next start|P1, P5|
|E2|The wizard is closed or reloaded before its end on v1|It opens again; saved steps stay saved, and downloads continue|P1, P3|
|E3|A game is unticked while its pack downloads|That download stops and nothing is installed|P1, P6|
|E4|No game is chosen|The wizard can be finished and nothing downloads|P1|
|E5|Recording starts while setup is due|Telemetry is recorded and saved as usual|P3|
|E6|A second browser or phone opens during due setup|It gets the same wizard; finishing in one clears it in the other on its next load|P3|
|E7|The driver returns to v0.29 and updates again|Setup is not shown a second time, because `setupVersion` is kept|P3|
|E8|A newer pack release has another major version|This app ignores it and keeps a compatible one|P5, P9|
|E9|The pack repository is taken down|The app opens; installed packs keep working; missing ones show plain maps|P4|
|E10|Disk full|The pack shows its error, nothing partial stays, and other games still install|P4, P5|
|E11|A pull request comes from a fork|Checks run without secrets; nothing is published before merge|P9|
|E12|A pull request has a broken image or track file, or a wrong name|The check fails and names the file|P9|
|E13|The release workflow runs again for an existing version, or two runs overlap|Runs go one at a time; an existing tag is skipped and never replaced|P9|
|E14|A page is open when a new pack is installed|Pictures and maps keep loading; the new ones show on the next load|P9|
|E15|An installed pack has unreadable or incomplete track or car data|That game uses the built-in copy; images still come from the pack, and the log names the file|P10|
|E16|A pack is installed during a session|The session keeps its corners and names; the new data applies on the next start|P10|
|E17|A lap is from a car or track that only a newer pack knows|It is saved with its ID as today, and shows its name once that pack is installed and RaceIQ is restarted|P10|

## End-to-end scenarios

S1 to S10 run against the compiled server with a local pack server set through `RACEIQ_ASSET_PACK_BASE_URL`. S11 runs in the pack repository.

|ID|Setup and action|Expected|Covers|
|---|---|---|---|
|S1|Clean data; choose two games; finish while the pack server is slow|Only two zips requested, the first before the wizard ends; pages work|P1, E4|
|S2|Finished install; restart with a higher app version; then publish a release that changes one of two games|No zip requested at first, then only the changed game's|P2, P9, E14|
|S3|Data written by the v0.29.0 release; start as 1.0.0; finish; restart|Wizard once, choices filled in, same laps and settings; none on restart|P3, E2, E7|
|S4|Pack server refuses connections, then recovers|Wizard finishes, maps are plain, pack arrives after retry|P4, E9|
|S5|Older pack installed; server offers a zip with a wrong hash, then a release with another major version|Old files still served; error shown for the first, no request for the second|P5, E8, E10|
|S6|Untick a game during its download; show it again later|Download stops, then completes after showing|P6, E3|
|S7|Kill the server during a download; start again|No partial folder; pack installs|E1|
|S8|Send telemetry while setup is due|Session and laps are saved|E5|
|S9|Two browser contexts during due setup|Both get the wizard; neither after finishing and reloading|E6|
|S10|Inspect the release folder; install the F1 25 pack; open Compare and Coaching|No game assets in the build; pictures load from the pack; no scene request|P7, P8|
|S11|In the pack repository: open a pull request from a fork with a valid change and one with a broken file; merge the valid one; run the release workflow twice|Broken file refused by name; one release with a zip and `.json` per game; the second run changes nothing; the app installs the changed game's zip|P9, E11, E12, E13|
|S12|Publish a fixture pack with a renamed car, a renamed track and a moved corner; install it while the app runs, check the pages, restart, check again; repeat with a broken catalogue|Old data before the restart, new data on the car, track and lap pages after it; the broken catalogue falls back to the built-in copy|P10, E15, E16, E17|
