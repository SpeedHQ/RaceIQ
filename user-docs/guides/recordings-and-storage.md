# Recordings and disk space

RaceIQ saves every session you drive so you can replay and compare laps later. This page explains where recordings go and how to keep their size down.

## Where recordings live

Recordings are stored in the `sessions` folder inside your RaceIQ data folder:

| System | Data folder |
| --- | --- |
| Windows | `%APPDATA%\RaceIQ` |
| macOS | `~/Library/Application Support/com.speedhq.raceiq/RaceIQ`, or `~/RaceIQ` if an earlier version created it |
| Linux | `~/.local/share/com.speedhq.raceiq/RaceIQ`, or `~/RaceIQ` if an earlier version created it |
| Docker | the `/data` volume |

To keep recordings somewhere else, such as a bigger drive, open **Settings → Recording** and select **Change folder**.

Back up the whole data folder, not just `sessions`. Recordings are linked to the database next to them.

## Save disk space

RaceIQ compresses recordings automatically 30 minutes after they finish. To compress everything now, open **Settings → Recording** and select **Compress now**. Compressed sessions still replay normally, but older versions of RaceIQ cannot open them.

In Le Mans Ultimate, the other cars take up most of a recording. To remove them from older recordings:

1. Open **Settings → Storage**.
2. Turn on **Automatically remove opponent data**.
3. Choose the age under **Remove opponent data after**, then select **Save**.

Your own laps stay. Sessions with a favorite, or with a favorite lap, are not changed. Removed opponent data cannot be restored.

## What RaceIQ cleans up for you

- Sessions where you never completed a lap are removed when RaceIQ starts.
- Leftover files that no session uses are deleted every few minutes.
- Nothing is compressed or deleted while you are driving.

**Don't copy recording files into the `sessions` folder by hand.** RaceIQ doesn't know about them and deletes them as leftovers. To bring in sessions, use the import option in RaceIQ instead.
