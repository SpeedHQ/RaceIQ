

<p align="center">
  <img src="assets/raceiq-icon.png" alt="RaceIQ" width="200">
</p>

<h1 align="center"><a href="https://getraceiq.com">RaceIQ</a></h1>

<p align="center">
  The complete sim racing companion. Free, open-source <a href="https://getraceiq.com">sim racing telemetry</a>, lap analysis, live dashboards, overlays, a spoken race engineer, setup experiments and your full driving history in one app.
</p>

<p align="center">
  <a href="https://github.com/SpeedHQ/RaceIQ/releases/latest"><img src="https://img.shields.io/github/downloads/SpeedHQ/RaceIQ/total?style=for-the-badge&color=blue&label=downloads" alt="Downloads"></a>
  <a href="https://github.com/SpeedHQ/RaceIQ/blob/main/LICENSE"><img src="https://img.shields.io/github/license/SpeedHQ/RaceIQ?style=for-the-badge&color=blue" alt="License"></a>
  <a href="https://deepwiki.com/SpeedHQ/RaceIQ"><img src="https://deepwiki.com/badge.svg" alt="Ask DeepWiki"></a>
  <a href="https://marscontrol.dev/?ref=raceiq"><img src="https://img.shields.io/badge/CI%20sponsor-MARS-blue?style=for-the-badge" alt="CI sponsored by MARS"></a>
</p>

<p align="center">
  <a href="https://getraceiq.com">Website</a> · <a href="https://github.com/SpeedHQ/RaceIQ/releases/latest">Download for Windows, macOS and Linux</a> · <a href="assets/screenshots/">Screenshots</a> · <a href="https://discord.gg/ZNXKyYPumT">Discord</a> · <a href="docs/README.md">Documentation</a>
</p>

> **Alpha software** — expect bugs, rough edges, and AI analysis that's still being fine-tuned for accuracy. Some features aren't obvious yet, so poke around and join the [Discord](https://discord.gg/ZNXKyYPumT) if you get stuck.

<p align="center">
  <img src="assets/screenshots/home.png" width="100%" />
</p>

---

A free, open-source alternative to [Track Titan](https://tracktitan.io/), [Coach Dave Delta](https://coachdaveacademy.com/delta/), [Sim Racing Telemetry](https://www.simracingtelemetry.com/), [Racing View](https://www.racingview.app/), [SimHub](https://www.simhubdash.com/) and [Crew Chief](https://thecrewchief.org/).

RaceIQ covers the whole time you spend sim racing, not just the lap you want to analyze:

- **While you drive** — live dashboards on any screen, overlays on top of the game or in OBS, and a race engineer and spotter that talk to you.
- **After the session** — every lap recorded automatically, then replayed in 3D, compared side by side and broken down corner by corner, with optional AI coaching.
- **Between races** — setup and driving experiments, a car and setup catalogue, track guides, and a driver profile that shows how you improve over time.

Recording and analysis run on your own computer, and your data stays in a local database. No account or subscription is needed.

Check out the [screenshots](assets/screenshots/) to see it in action.

## Features

- **Live telemetry dashboards** — real-time speed, inputs, tires, suspension, G-forces, fuel, ERS/DRS, and 3D car visualization
- **Session recording and history** — automatically save laps and sessions locally, filter your laps, review recaps, sector times, and pace statistics
- **Lap analysis and replay** — spot where time is gained or lost with corner detection, track playback, telemetry traces, insights, and sector maps
- **Compare laps** — see two laps side by side with time differences, fastest sectors, aligned track positions, and optional AI analysis
- **AI coaching and chats** — get feedback on driving technique, setups, tires, and long-term improvement, with saved conversations and optional local AI
- **Driver profile and trends** — track driving style, consistency, time loss, and improvement across recent laps
- **Tuning experiments** — test setup changes, coaching drills, and driving improvements, then review the results
- **Vehicle and setup catalogue** — browse cars, tracks, performance data, tunes, setup details, and community setting ranges
- **Tune analysis** — compare fast tunes and find popular setup ranges across the community
- **Track guides** — See break down of each segment with track guides
- **Race results** — review qualifying, podiums, fastest laps, pit stops, strategies, and position timelines
- **Data portability** — import MoTeC logs and saved session captures; export individual laps or complete sessions
- **Race Engineer** — live engineer and spotter callouts for incidents, traffic, sector timing, fuel range, tire life, and pit strategy
- **Overlays** — transparent OBS and Streamlabs browser-source overlays, plus desktop overlays hosted by RaceIQ Desktop, for driving, inputs, timing, standings, nearby cars, damage, and distance driven

## Supported Games

| Game | Priority |
|------|----------|
| Assetto Corsa Evo | High |
| iRacing | High |
| Le Mans Ultimate | High |
| Automobilista 2 | High |
| F1 2025 | Medium |
| Assetto Corsa Competizione | Medium |
| Forza Motorsport 2023 | Low |

Lower priority means slower turnaround on new features for that title — it does not mean deprecated. All supported games keep working.

## Supported Languages

RaceIQ's interface is available in 16 languages.

<details>
<summary>View supported languages</summary>

English, Finnish, French, German, Hindi, Italian, Japanese, Korean, Dutch, Polish, Brazilian Portuguese, European Portuguese, Russian, Simplified Chinese, Spanish, and Ukrainian.

</details>

## Getting Started

### 1. Download and install

Grab the latest installer from the [releases page](https://github.com/SpeedHQ/RaceIQ/releases/latest) and run it. Run RaceIQ and follow the setup wizard. 
* You can reopen the dashboard at any time by double-clicking the RaceIQ icon in the system tray.

### 2. Run and Connect

For Forza and F1, configure the game's telemetry settings to send UDP data to `127.0.0.1:5301`. ACC, AC Evo, iRacing, and LMU are detected automatically from native Windows telemetry. For LMU, enable **Gameplay > Enable Plugins**. Start driving and telemetry will appear automatically. LMU `.duckdb` files from `UserData/Telemetry` can also be uploaded from Sessions.

> **Already forwarding telemetry to a wheel base or other app?** Use [UDP Forwarder](https://github.com/SpeedHQ/udp-forwarder) to send telemetry to multiple destinations at once.

### Dashboard access and security

Choose optional password protection during setup; protected dashboards use a password-only sign-in and browser sessions. New desktop installs listen only on localhost. Enable individual LAN or Tailscale interfaces in **Settings → Access & security**, save, and restart before sharing links or QR codes.

Browser-origin whitelisting is **off by default**. Turn it on explicitly in Access & security, or supply a nonempty `SERVER_ALLOWED_ORIGINS` in `.env`; the environment list applies even when the saved toggle is off. When using the whitelist, include the exact external origin for any MagicDNS, tunnel, or HUD hostname.

Recover a forgotten password with `raceiq auth reset`, or remove password protection with `raceiq auth disable --confirm-exposure`. Use the same data directory as the server. Disabling protection lets anyone who can reach the dashboard read and edit its data and settings; remove `SERVER_PASSWORD` from both server and command environments first.

See [dashboard access and security](docs/operations/dashboard-access.md) for platform-specific commands, session-authenticated API clients, external access, and environment overrides.

## Updates

RaceIQ checks for new releases automatically and notifies you when one is available. You can also force a check at any time from **Settings → About → Check for updates**.

## Platform

RaceIQ runs on Windows, macOS (Apple silicon) and Linux. Windows supports every game. See the installation guides for [Windows](user-docs/installation/windows.md), [macOS](user-docs/installation/macos.md) and [Linux](user-docs/installation/linux.md) for which games each platform can record.

> **Slow 3D wireframe playback?** Enable hardware acceleration in your browser when supported. Without GPU acceleration, Analyse playback may run far below the configured 60 or 120 FPS.

**Game on Windows is recommended.** RaceIQ runs on the same PC as the game for two reasons:

- **UDP reliability** — loopback delivery is lossless and low-latency, avoiding the packet loss and timing jitter of network routing.
- **Native telemetry** — ACC and AC Evo use Windows shared memory, iRacing uses its SDK mapping, and LMU uses the built-in `LMU_Data` shared-memory interface.

**Game on Console works.** Just make sure both your windows machine and console is wired ethernet.

## Data Storage

All data stays on your machine in `%APPDATA%/raceiq`:

- **Database** — every lap, session, analysis, tune, and profile stored in SQLite
- **Settings** — UDP port, units, active profile, and thresholds

The database is created automatically on first run. No cloud account or external service required.

### Smaller recordings

RaceIQ compresses each recording in the background 30 minutes after it finishes, without losing any telemetry:

| Game | Space saved |
| --- | ---: |
| F1 25 | 91% |
| Le Mans Ultimate | 79% |
| Assetto Corsa Competizione | 65% |
| Assetto Corsa EVO | 59% |
| Automobilista 2 | 56% |
| Forza Motorsport | 34% |

Measured on one test recording per game; your savings depend on the session. iRacing has not been measured. To compress recordings straight away, select **Compress now** in the Storage settings.

## AI Coaching Setup

AI analysis is optional. Add your API key in the RaceIQ settings panel — multiple providers are supported. Analysis is sent directly to the provider's API, no intermediary server.

Want to run AI entirely on your own PC? See the [Local AI setup guide](user-docs/guides/openai-compatible-ai.md).

## Sponsorship

<p align="center">
  <a href="https://marscontrol.dev/?ref=raceiq"><img src="https://marscontrol.dev/mars-icon.svg" alt="MARS" width="120"><br>MARS</a>
</p>

Looking to sponsor this project or interested in a commercial license? Contact **Snazzie** on [Discord](https://discord.gg/ZNXKyYPumT) or find my socials on [GitHub](https://github.com/Snazzie).

## Contributing

RaceIQ is a community project and every contribution helps — whether that's code, car/track data, tune setups, bug reports, or just telling a friend about it. See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, architecture, and how to add support for new games.
