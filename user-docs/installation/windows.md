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

| Game | What to do |
| --- | --- |
| Forza Motorsport, F1 25 | In the game's telemetry settings, turn on UDP output and send it to `127.0.0.1`, port `5301`. |
| ACC, AC EVO, iRacing | Nothing to set up. Keep RaceIQ running on the same PC and start driving. |
| Le Mans Ultimate | Turn on **Gameplay → Enable Plugins** in the game. |
| Automobilista 2 | Set the game's **Shared Memory** option to **Project CARS 2**. |

Nothing showing up? See [No telemetry in RaceIQ](../troubleshooting/no-telemetry.md).

## Updates

RaceIQ checks for updates itself and prompts you to install them. To check now, open **Settings → About → Check for updates**.

## Where your data lives

Everything RaceIQ stores (database, settings and recordings) is in `%APPDATA%\RaceIQ`. Back up that folder to keep your history.
