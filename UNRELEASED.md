### Features

- On Session Analyse and the Pit Crew dashboard, see per-stint fuel use and average tire wear, kept across sessions and restarts and used to estimate pit stops.
- On the new Race strategy page, generate, duplicate and save fuel and tire plans with a stint timeline and summary for timed or lap-count races from your recorded stints, with a safety margin and stops that keep the same tires, in games that report the fitted tire compound.
- On the Race strategy page, Generate race plan now compares strategy options by projected race time from your lap pace and measured pit stops, with minimum and maximum pit stops, expected wet or dry conditions, and pit-time fallbacks in Settings.
- During a race, the live race plan card follows your pit stops, flags stops taken off plan, offers a faster recalculated plan, and creates a replacement plan when the original no longer fits; Session Analyse reviews each plan against what happened.
- The live race plan card shows what car damage costs per lap and to the flag, advises when a repair at the next stop pays off, and lists strategy events such as pit stops and new plans; the Race Engineer announces new plans.
- On the Race strategy page, a Race Strategist chat adjusts your unsaved plan from your measured stints; you review the changes, undo them, and save.
- In Settings, automatic iRacing capture now lives on the iRacing entry under Games.

### Fixes

- Recordings save, close and replay correctly on Windows.
- Recording storage upgrades on Windows no longer fail while showing progress.
- Keep ACC laps readable and exportable when recordings include opponent data.
- In Settings, the Connection page now explains that Forza Motorsport and F1 25 share the same UDP port.

### Internal

- Split race-strategy server, planner, and dashboard code into smaller units so the Fallow complexity and dead-code audit passes.
- Race strategy and Race Engineer events flow through a shared `@raceiq/event-pipeline` package, and race-strategy end-to-end tests run in parallel.
- Live Spotter and Race Engineer radio (voice packs, per-component damage including AC Evo suspension and AMS2, flag colour, pace and opponent callouts, Engineer Replay) and F1 25 experiments are on in development and CI builds and off in release binaries, which hide their UI, routes and voice-pack checks. The radio's server routes, UI and generated voice-pack source audio live in the `@raceiq/live-engineer` feature package (unused `qwen-v1` clips removed), and the callout engine and wire contracts in `@raceiq/live-engineer-core`.
- Live Spotter and Race Engineer radio (voice packs, optional radio static around engineer calls, per-component damage including AC Evo suspension and AMS2, flag colour, pace and opponent callouts, Engineer Replay, playback on every page and from a hidden desktop window that keeps talking when RaceIQ is minimised to the tray, and a "Radio check" when the volume changes) and F1 25 experiments are on in development and CI builds and off in release binaries, which hide their UI, routes and voice-pack checks. Every radio line is now synthesized live by Pocket TTS from its phrase text (premade Qwen clips and clip playback removed), and the voice pack ships voice-clone samples that Pocket TTS speaks with; drivers can also add their own voice from a short audio sample in Live Engineer settings. The radio's server routes, UI, phrase catalog and voice samples live in the `@raceiq/live-engineer` feature package, and the callout engine and wire contracts in `@raceiq/live-engineer-core`.
- Local dev worktrees share one Turbo cache in the OS temp directory (CI unchanged); `bun run turbo:clean` deletes it.
