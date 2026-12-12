### Features

### Fixes
- Recordings save, close and replay correctly on Windows.
- Recording storage upgrades on Windows no longer fail while showing progress.
- Keep ACC laps readable and exportable when recordings include opponent data.

### Internal

- Translation builds load their plugins from installed packages instead of a CDN and fail when any message is missing, so a network blip can no longer ship a client with blank text.
- Live Spotter and Race Engineer radio (voice packs, damage, pace and opponent callouts, Engineer Replay) and F1 25 experiments are on in development and CI builds and off in release binaries, which hide their UI, routes and voice-pack checks. The radio's server routes, UI and generated voice-pack source audio live in the `@raceiq/live-engineer` feature package (unused `qwen-v1` clips removed), and the callout engine and wire contracts in `@raceiq/live-engineer-core`.
