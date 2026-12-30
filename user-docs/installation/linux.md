# Install on Linux

Run RaceIQ as an AppImage on an x86_64 Linux desktop, Ubuntu 22.04 or newer. You get the full dashboard, UDP telemetry, imports and analysis.

> **Linux only records UDP telemetry.** It can record games that send UDP packets over the network, such as Forza Motorsport and F1 25. Live capture from ACC, AC EVO, iRacing, Le Mans Ultimate and Automobilista 2 reads Windows shared memory and needs the [Windows app](windows.md).

## Install

1. Download the latest `RaceIQ-v<version>-linux-x86_64.AppImage` from the [releases page](https://github.com/SpeedHQ/RaceIQ/releases/latest).
2. Make it executable and start it:

   ```bash
   chmod +x RaceIQ-v*-linux-x86_64.AppImage
   ./RaceIQ-v*-linux-x86_64.AppImage
   ```

RaceIQ opens in its own window. To run it on a home server and open it in a browser, use [Docker](docker.md).

Earlier versions opened in your browser. If you have one, close it and replace its AppImage with the new one; AppImage update tools do this for you. Your laps and settings in `~/RaceIQ` stay.

## First run

The first screen asks whether to protect the dashboard with a password. Pick one. You can change it later in **Settings → Access & security**. See [Dashboard access and security](network-access.md).

## Connect your sim

In Forza Motorsport or F1 25, send UDP telemetry to this machine's IP address, port `5301`. See [Connect your sim](../getting-started.md#2-connect-your-sim) for each game's settings.

Nothing showing up? See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).

## Updates

RaceIQ checks for updates itself and prompts you to install them. To check now, open **Settings → About → Check for updates**.

## Where your data lives

Everything RaceIQ stores (database, settings and recordings) is in `~/.local/share/com.speedhq.raceiq/RaceIQ`, or in `~/RaceIQ` if an earlier version already kept your data there. Back up that folder to keep your history.
