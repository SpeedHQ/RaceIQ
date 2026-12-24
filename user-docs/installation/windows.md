# Install on Windows

Windows gets every RaceIQ feature, including live telemetry from ACC, Assetto Corsa EVO, iRacing, Le Mans Ultimate and Automobilista 2.

## Install

1. Download the latest **RaceIQ-Setup** installer from the [releases page](https://github.com/SpeedHQ/RaceIQ/releases/latest).
2. Run it and follow the wizard. Tick **Create a desktop icon** if you want a shortcut.
3. Start RaceIQ from the desktop icon or the Start menu. Your browser opens the dashboard once it is ready.

You can reopen the dashboard any time from the RaceIQ tray icon, or by going to <http://127.0.0.1:3117>.

## RaceIQ Desktop (optional)

RaceIQ Desktop is a separate Windows download that opens RaceIQ in its own app window and adds overlays you can draw over your game.

1. Download **raceiq-desktop-windows-x64-setup.exe** from the [releases page](https://github.com/SpeedHQ/RaceIQ/releases/latest).
2. Run it and follow the wizard.
3. If the installer finds the standalone RaceIQ above, it asks **Replace the standalone RaceIQ server?** The default is **Yes**.

**Replace** (Yes): the standalone server is exited and removed. Your laps and settings stay in `%APPDATA%\RaceIQ`, and RaceIQ Desktop uses them. If the standalone server started at login, RaceIQ Desktop now starts at login instead. If the standalone server is running, exit it from its tray icon first. If it cannot be removed, the installer tells you and leaves it in place.

**Keep both** (No): both stay installed and share the same data.

Only one RaceIQ server can run at a time. If the standalone server is running and you start RaceIQ Desktop, or the other way round, the second one shows "RaceIQ server is already running" and closes. Exit the first one and try again.

## First run

The first screen asks whether to protect the dashboard with a password. Pick one. You can change it later in **Settings → Access & security**. See [Dashboard access and security](network-access.md).

## Connect your sim

See [Connect your sim](../getting-started.md#2-connect-your-sim) for each game's settings.

Nothing showing up? See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).

## Open a RaceIQ Online lap

In a track's **Community Laps** tab, select **Open lap** beside a downloadable result. RaceIQ downloads and registers that exact cloud-processed lap, then opens its replay. Imported laps retain the original driver's name and are kept separate from your own laps and personal-best statistics. An unavailable capture timestamp is shown as **Recording time unavailable**, not the upload time.

The Windows installer registers the `raceiq://` protocol. Cloud consent can return through the exact `raceiq://consent` link after successful acceptance; this only foregrounds RaceIQ, which refreshes consent for its own signed-in account. If no handler is registered, return to RaceIQ manually; desktop refreshes consent when it regains focus. Other operating systems may not have a registered handler.

Downloads show **Downloading**, **Validating**, and **Registering lap**. Transient failures offer retry; an unavailable recording offers a leaderboard refresh. Reopening the same cloud lap reuses its local import. Optional setup attachments are retained as opaque files and are never applied automatically.

## Updates

RaceIQ checks for updates itself and prompts you to install them. To check now, open **Settings → About → Check for updates**.

## Where your data lives

Everything RaceIQ stores (database, settings and recordings) is in `%APPDATA%\RaceIQ`. Back up that folder to keep your history.
