# Install on Windows

Windows gets every RaceIQ feature, including live telemetry from ACC, Assetto Corsa EVO, iRacing, Le Mans Ultimate and Automobilista 2.

## Install

1. Download the latest **RaceIQ-Setup** installer from the [releases page](https://github.com/SpeedHQ/RaceIQ/releases/latest).
2. Run it and follow the wizard.
3. Start RaceIQ from the desktop icon or the Start menu. It opens in its own window, and you can draw [overlays](../guides/streaming-overlays.md) over your game.

## Coming from the browser version

Earlier versions of RaceIQ for Windows ran as a server and opened in your browser. RaceIQ now comes as a desktop app only.

Install the update when RaceIQ offers it. The update removes the old version, installs the desktop app and starts it. Your laps and settings stay in `%APPDATA%\RaceIQ`. If the old version started at login, the desktop app does too.

You can also run the **RaceIQ-Setup** installer yourself. When it asks to replace the standalone RaceIQ server, select **Yes**.

If the old version cannot be removed, the installer tells you and leaves it in place. Exit it from its tray icon, run **RaceIQ-Setup** again and select **Yes**. Only one of the two can run at a time.

## First run

The first screen asks whether to protect the dashboard with a password. Pick one. You can change it later in **Settings → Access & security**. See [Dashboard access and security](network-access.md).

## Connect your sim

See [Connect your sim](../getting-started.md#2-connect-your-sim) for each game's settings.

Nothing showing up? See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).

## Updates

RaceIQ checks for updates itself and prompts you to install them. To check now, open **Settings → Updates → Check for Updates**.

## Where your data lives

Everything RaceIQ stores (database, settings and recordings) is in `%APPDATA%\RaceIQ`. Back up that folder to keep your history.
