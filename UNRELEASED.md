### Features
- Experiments are now available for F1 25.

### Fixes
- Recordings save, close and replay correctly on Windows.
- Recording storage upgrades on Windows no longer fail while showing progress.
- Keep ACC laps readable and exportable when recordings include opponent data.

### Internal

- Translation builds load their plugins from installed packages instead of a CDN and fail when any message is missing, so a network blip can no longer ship a client with blank text.
- Live Spotter and Race Engineer radio (voice packs, damage, pace and opponent callouts, Engineer Replay) is development-only behind `RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER`; production builds keep it off and hide its UI, routes and voice-pack checks. Its server routes and UI live in the `@raceiq/live-engineer` feature package and the callout engine and wire contracts in `@raceiq/live-engineer-core`.
