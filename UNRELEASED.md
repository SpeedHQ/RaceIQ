### Features

- In Settings, automatic iRacing capture now lives on the iRacing entry under Games.
- Replay spectate shows the installed Forza Motorsport track scenery, with textured road, kerbs, grass and billboards, and the lap's own car model, like AC EVO and F1 25.

### Fixes

- Recordings save, close and replay correctly on Windows.
- Recording storage upgrades on Windows no longer fail while showing progress.
- Keep ACC laps readable and exportable when recordings include opponent data.
- In Settings, the Connection page now explains that Forza Motorsport and F1 25 share the same UDP port.

### Internal

- Live Spotter and Race Engineer radio (voice packs, damage, pace and opponent callouts, Engineer Replay) and F1 25 experiments are on in development and CI builds and off in release binaries, which hide their UI, routes and voice-pack checks. The radio's server routes, UI and generated voice-pack source audio live in the `@raceiq/live-engineer` feature package (unused `qwen-v1` clips removed), and the callout engine and wire contracts in `@raceiq/live-engineer-core`.
- Local dev worktrees share one Turbo cache in the OS temp directory (CI unchanged); `bun run turbo:clean` deletes it.
