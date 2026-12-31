# Build Scripts

Build and package RaceIQ artifacts from repository root.

| Command | Purpose |
|---|---|
| `bun packages/tooling-build/src/build/build.ts` | Clean `dist`, build client, copy runtime data/assets, compile server binary, ad-hoc sign and verify it on macOS, copy native libsql addon. |
| `bun run packs:build --source <pack repository> --version <x.y.z> --out <dir> [--previous <dir>]` | Write one `raceiq-game-<gameId>-<version>.zip` and `.json` per game from a raceiq-game-packs checkout. `--previous` is a folder with the files of the last release; the zip of a game without changes is copied from it, so apps do not download it again. The release workflow of raceiq-game-packs runs this. |
| `bun run packs:check --source <pack repository> [--base <commit> --report <dir>]` | Check that pictures open, track maps have both edges, sizes are right, and car and track data and files refer to each other. With `--base`, open only changed files, refuse removed or reused car and track IDs, and write a summary and the pictures before and after. |
| `bun run packs:check-release` | Check that the pack release named in `packages/shared/data/game-packs.json` is complete. RaceIQ's release workflow runs this first. |
| `bun run packs:trim [distDir]` | Delete all track maps and game images from a finished `dist`, keep the car and track data and add `asset-packs.json`, which makes it a build that downloads its packs. Desktop builds do this when `RACEIQ_PACKED_BUILD=1`. |
| `bun packages/tooling-build/src/build/build-icon.ts` | Render Windows ICO frames (16–256px) from the official 1024px `assets/raceiq-icon.png` logo using Sharp. |
| `bun packages/tooling-build/src/build/build-macos-icon.ts` | On macOS, render `assets/raceiq.icns` from the same logo on a full-bleed black rounded square (Apple's 824px icon grid), so macOS 26 does not place it in a grey tile. |
| `bun packages/tooling-build/src/build/bundle-client.ts` | Embed `apps/client/dist` assets in `packages/backend-core/client-assets.generated.ts`. |
| `bun packages/tooling-build/src/build/copy-client-dist.ts` | Copy `apps/client/dist` to `dist/public`. |
| `bun packages/tooling-build/src/build/copy-shared-data.ts` | Copy shared CSV/JSON data, game-owned runtime assets, and `credstore.ps1` into `dist`. |


## Live-engineer voice pack

Voice packs are per callout language (en, de, fr, it, es, pt, nl) and live in the separate `SpeedHQ/raceiq-voices` repository, which builds and publishes `live-engineer-voices-<lang>-<version>.zip` plus a `.json` sidecar (`{ engineVersion, packageVersion, language, sha256 }`) as assets of one release tagged `voice-packs-v<version>` (all languages share the version). The app downloads the pack for the current callout language into `<USER_VOICE_PACKS_DIR>/live-engineer/voices/<lang>/` (`USER_VOICE_PACKS_DIR` is `voice-packs` under `LIVE_ENGINEER_SHARED_DIR`: `%LOCALAPPDATA%\RaceIQ\live-engineer` for the installed app, `<os tmpdir>/raceiq-dev-cache/live-engineer` in development, shared by every worktree and `DATA_DIR`; the Pocket TTS engine installs beside it under `pocket-tts/<version>`); nothing voice-related ships in the base app. `packages/live-engineer-core/audio-package.json` pins the engine version and the minimum pack revision shared by all languages; the release location is `LIVE_ENGINEER_VOICE_PACK_RELEASE_BASE` in `packages/live-engineer-core/src/audio-package.ts`.

| Command | Purpose |
|---|---|
| `bun run voice:pack:install <lang>` | Developer flow: download that language's required pack from the `raceiq-voices` release, verify it and install it into `<USER_VOICE_PACKS_DIR>/live-engineer/voices/<lang>/`. Also accepts a local `live-engineer-voices-<lang>-<version>.zip` path or URL. |

The Node-only `@raceiq/live-engineer-core/audio-installation` installer accepts compatible package revisions at or above the pinned minimum, while callers can require an exact selected revision and optional ZIP SHA-256. It validates engine/package compatibility, that the manifest language matches the requested pack, the default voice and each sample's size and SHA-256 before the staged directory replaces that language's previous install. Other languages are untouched.

Inputs: repository `client`, `shared`, `server`, `packages/game-*/assets`, root `assets`, and installed dependencies. Outputs: `dist`, root `assets/raceiq.ico` and `assets/raceiq.icns`, generated client asset module, or patched executable as applicable.

`build.ts` writes `dist/.build-stamp`, a content key of the compiled sources, shipped data, `apps/client/dist`, `bun.lock`, build scripts, `RACEIQ_DOCKER_BUILD`, `RACEIQ_RELEASE_BUILD`, platform, architecture and Bun version (uncommitted edits included). A run whose key equals the stamp and whose outputs are all present skips the clean and compile; any difference rebuilds. Set `RACEIQ_FORCE_BUILD=1` to rebuild regardless. `bun run test:e2e*` and `bun run screenshots` build once through `bun run build:browser` and run the test step with `turbo --only`.

`bun run desktop:build` reads `RACEIQ_RELEASE_BUILD=1` from the repository's `.env.production` and compiles it into the server, which turns in-progress features off. To release a feature, change its default in `packages/shared/platform/runtime/release-feature-flags.ts`. The release startup smoke compares the packaged server's flags with those defaults.

Car images and track SVG sources are downloaded from raceiq-game-packs into `packages/game-<id>/assets`, and car and track data into `packages/game-<id>-metadata/assets`, before the client build ([details](../../../../docs/contributing/development.md#track-maps-images-and-data)). Pictures in `assets/images/` ship through the client build to `dist/public/game-images/<game>/`. Car and track lists ship to `dist/data/games/<game>/`, and maps and corner data to `dist/data/games/<game>/tracks/`. Catalogs and curated/generated track data retain their existing shared and writable roots.

macOS builds require `codesign`: Bun's compiled binary may have an invalid signature that causes immediate termination before server startup. Build script re-signs final executable locally; release distribution still needs its own signing and notarization.

Boundary: build scripts own packaging and artifact preparation only. They do not own application runtime logic, installer definitions, or release metadata.

Focused verification: run each command with its documented input from repository root; inspect expected output paths and exit status.
