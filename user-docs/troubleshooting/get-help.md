# Get help

Ask in the [RaceIQ Discord](https://discord.gg/ZNXKyYPumT) or [open an issue on GitHub](https://github.com/SpeedHQ/RaceIQ/issues). Include:

- your game, and whether RaceIQ runs on Windows, macOS, Linux or Docker
- what you expected and what happened instead
- a diagnostic export (see below)

## Send a diagnostic export

1. Open **Settings → Diagnostics**.
2. Select **Download Diagnostics**. It saves `raceiq-diagnostics.zip`.
3. Attach it to your message.

The export includes recent logs, system details and your AI chat history. **Look through it before sharing.** It can contain AI prompts and replies, file paths and error details. Share it only in a support channel you trust.

## If RaceIQ won't start

You can't open Settings, so send the log files instead. Open the RaceIQ data folder:

| System | How to open it |
| --- | --- |
| Windows | Paste `%APPDATA%\RaceIQ` into the File Explorer address bar. |
| macOS | In Finder, press **Shift-Command-G** and enter `~/Library/Application Support/com.speedhq.raceiq/RaceIQ`. If it does not exist, enter `~/RaceIQ`. |
| Linux | In your file manager, press **Ctrl-L** and enter `~/.local/share/com.speedhq.raceiq/RaceIQ`. If it does not exist, enter `~/RaceIQ`. |

Send these files:

- `raceiq.log`
- On Windows, also `launcher.log` and `crash.log`. If `crash.log` isn't there, look in the folder that contains `raceiq.exe`.

RaceIQ keeps about a day of older logs, named like `raceiq-<date>-….log`. Include them if the problem started earlier.

If you set a custom `DATA_DIR`, look in that folder instead.
