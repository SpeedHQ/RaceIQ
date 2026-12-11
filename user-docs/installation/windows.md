# Install on Windows

Windows gets every RaceIQ feature, including live telemetry from ACC, Assetto Corsa EVO, iRacing, Le Mans Ultimate and Automobilista 2.

## Install

1. Download the latest **RaceIQ-Setup** installer from the [releases page](https://github.com/SpeedHQ/RaceIQ/releases/latest).
2. Run it and follow the wizard. Tick **Create a desktop icon** if you want a shortcut.
3. Start RaceIQ from the desktop icon or the Start menu. Your browser opens the dashboard once it is ready.

You can reopen the dashboard any time from the RaceIQ tray icon, or by going to <http://127.0.0.1:3117>.

## First run

The first screen asks whether to protect the dashboard with a password. Pick one. You can change it later in **Settings → Access & security**. See [Dashboard access and security](network-access.md).

## Connect your sim

See [Connect your sim](../getting-started.md#2-connect-your-sim) for each game's settings.

Nothing showing up? See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).

## Updates

RaceIQ checks for updates itself and prompts you to install them. To check now, open **Settings → About → Check for updates**.

## Optional Live Engineer voice pack

Live Engineer voice audio downloads separately and is optional. When the feature is enabled, setup offers to install it after Sound; choose **Skip for now** to finish without downloading. Install or manage it later from **Settings → Live Engineer**, which shows the installed and latest compatible versions and has a **Check for updates** button.

RaceIQ checks for voice-pack updates automatically only while at least one Radio audio switch is on. Installing never turns those switches on. A failed download leaves the existing voice pack in place so you can retry. Voice packs live in `%APPDATA%\RaceIQ\userdata\voice-packs`, outside the install folder.

## Where your data lives

Everything RaceIQ stores (database, settings and recordings) is in `%APPDATA%\RaceIQ`. Back up that folder to keep your history.
