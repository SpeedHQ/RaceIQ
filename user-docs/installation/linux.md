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

3. Open <http://127.0.0.1:3117>.

## RaceIQ Desktop (optional)

RaceIQ Desktop opens RaceIQ in its own app window instead of your browser and updates itself.

1. Download **raceiq-desktop-linux-x86_64.AppImage** from the [releases page](https://github.com/SpeedHQ/RaceIQ/releases/latest).
2. Make it executable and start it:

   ```bash
   chmod +x raceiq-desktop-linux-x86_64.AppImage
   ./raceiq-desktop-linux-x86_64.AppImage
   ```

If you already used the RaceIQ AppImage, RaceIQ Desktop uses the same laps and settings in `~/RaceIQ`. Only one RaceIQ server can run at a time, so close the other one first.

## First run

The first screen asks whether to protect the dashboard with a password. Pick one. You can change it later in **Settings → Access & security**. See [Dashboard access and security](network-access.md).

## Connect your sim

In Forza Motorsport or F1 25, send UDP telemetry to this machine's IP address, port `5301`. See [Connect your sim](../getting-started.md#2-connect-your-sim) for each game's settings.

Nothing showing up? See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).

## Updates

Download the new AppImage from the [releases page](https://github.com/SpeedHQ/RaceIQ/releases/latest) and run it in place of the old one. Your data stays where it is.

## Where your data lives

Everything RaceIQ stores (database, settings and recordings) is in `~/RaceIQ`. Back up that folder to keep your history.
