# Install on macOS

Run RaceIQ as a signed and notarized app on a Mac with Apple silicon, macOS 12 or newer. You get the full dashboard, UDP telemetry, imports and analysis.

> **macOS only records UDP telemetry.** It can record games that send UDP packets over the network, such as Forza Motorsport and F1 25 on a console or another PC. Live capture from ACC, AC EVO, iRacing, Le Mans Ultimate and Automobilista 2 reads Windows shared memory and needs the [Windows app](windows.md).

## Install

1. Download the latest `RaceIQ-v<version>-macos-arm64.zip` from the [releases page](https://github.com/SpeedHQ/RaceIQ/releases/latest).
2. Open the zip and move **RaceIQ** to your **Applications** folder.
3. Open RaceIQ.

## First run

The first screen asks whether to protect the dashboard with a password. Pick one. You can change it later in **Settings → Access & security**. See [Dashboard access and security](network-access.md).

## Connect your sim

In Forza Motorsport or F1 25, send UDP telemetry to your Mac's local IP address, port `5301`. See [Connect your sim](../getting-started.md#2-connect-your-sim) for each game's settings.

Nothing showing up? See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).

## Updates

RaceIQ checks for updates itself and prompts you to install them. To check now, open **Settings → Updates → Check for Updates**.

## Where your data lives

Everything RaceIQ stores (database, settings and recordings) is in `~/Library/Application Support/com.speedhq.raceiq/RaceIQ`, or in `~/RaceIQ` if an earlier version already kept your data there. Back up that folder to keep your history.
