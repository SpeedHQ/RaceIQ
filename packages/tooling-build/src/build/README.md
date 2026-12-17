# Build Scripts

Build and package RaceIQ artifacts from repository root.

| Command | Purpose |
|---|---|
| `bun packages/tooling-build/src/build/build.ts` | Clean `dist`, build client, copy runtime data/assets, compile server binary, ad-hoc sign and verify it on macOS, copy native libsql addon. |
| `bun packages/tooling-build/src/build/build-installer.ts [version]` | Build client, copy data, compile Windows binary, and run Inno Setup. Defaults version to `package.json`. |
| `bun packages/tooling-build/src/build/build-icon.ts` | Render Windows ICO frames (16–256px) from the official 1024px `assets/raceiq-icon.png` logo using Sharp. |
| `bun packages/tooling-build/src/build/build-macos-icon.ts` | On macOS, render `assets/raceiq.icns` from the same logo on a full-bleed black rounded square (Apple's 824px icon grid), so macOS 26 does not place it in a grey tile. |
| `bun packages/tooling-build/src/build/bundle-client.ts` | Embed `apps/client/dist` assets in `packages/backend-core/client-assets.generated.ts`. |
| `bun packages/tooling-build/src/build/copy-client-dist.ts` | Copy `apps/client/dist` to `dist/public`. |
| `bun packages/tooling-build/src/build/copy-shared-data.ts` | Copy shared CSV/JSON data, game-owned runtime assets, and `credstore.ps1` into `dist`. |
| `bun packages/tooling-build/src/build/patch-pe-gui.ts <exe>` | Change Windows PE subsystem from console to GUI. |


## Live-engineer voice pack

The voice pack ships Pocket TTS voice-clone samples (`.safetensors`), not audio clips. Source lives in `packages/live-engineer/assets/voices/` (`manifest.json` plus one `<voiceId>.safetensors` per voice) and is not copied into the application build. `packages/live-engineer-core/audio-package.json` pins engine compatibility, locale and minimum pack revision.

| Command | Purpose |
|---|---|
| `bun run voice:export <audio.flac> <voiceId> [displayName]` | Run `pocket-tts export-voice` (set `POCKET_TTS_PATH` to override the executable), write `<voiceId>.safetensors` and refresh its `sha256`/`bytes` in the manifest. Reference recordings live in `scripts/live-engineer/voices/`. |
| `bun run voice:pack:build [zip-path]` | Validate every sample against the manifest, then write `live-engineer-voices-<language>-<packageVersion>.zip` (layout `live-engineer/voices/manifest.json` + samples) and a `.json` sidecar with the archive SHA-256. |
| `bun run voice:pack:install <zip-path\|URL>` | Validate and install into `<USER_VOICE_PACKS_DIR>/live-engineer/voices`, replacing the previous install and removing any legacy `qwen-v3` clip pack. |

The Node-only `@raceiq/live-engineer-core/audio-installation` installer accepts compatible package revisions at or above the pinned minimum, while callers can require an exact selected revision and optional ZIP SHA-256. It validates engine/package compatibility, language, default voice and each sample's size and SHA-256 before the staged directory replaces the previous install.

Change a voice sample: re-run `voice:export`, bump `packageVersion` in the manifest and in `audio-package.json`, then publish with the `Release voice pack` workflow. Change the engine's pack-format/runtime contract: bump `engineVersion` in both places.

Inputs: repository `client`, `shared`, `server`, `packages/game-*/assets`, root `assets`, and installed dependencies. Outputs: `dist`, root `assets/raceiq.ico` and `assets/raceiq.icns`, generated client asset module, or patched executable as applicable.

`build.ts` writes `dist/.build-stamp`, a content key of the compiled sources, shipped data, `apps/client/dist`, `bun.lock`, build scripts, `RACEIQ_DOCKER_BUILD`, platform, architecture and Bun version (uncommitted edits included). A run whose key equals the stamp and whose outputs are all present skips the clean and compile; any difference rebuilds. Set `RACEIQ_FORCE_BUILD=1` to rebuild regardless. `bun run test:e2e*` and `bun run screenshots` build once through `bun run build:browser` and run the test step with `turbo --only`.

Windows release and local installer builds compile feature flags from the repository's `.env.production`. Change that file to enable or disable a production feature; the release startup smoke compares the packaged server's flags with the same file.

Game packages own car images and track SVG sources under `assets/`. Public car images retain their URL paths under `assets/public/` and ship through the client build to `dist/public`. Backend/geometry assets ship to `dist/data/games/<game>/`, preserving catalog-relative paths. Catalogs and curated/generated track data retain their existing shared and writable roots.

macOS builds require `codesign`: Bun's compiled binary may have an invalid signature that causes immediate termination before server startup. Build script re-signs final executable locally; release distribution still needs its own signing and notarization.

Boundary: build scripts own packaging and artifact preparation only. They do not own application runtime logic, installer definitions, or release metadata.

Focused verification: run each command with its documented input from repository root; inspect expected output paths and exit status.
