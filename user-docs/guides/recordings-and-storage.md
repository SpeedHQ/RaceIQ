# Recordings and disk space

RaceIQ saves every session you drive so you can replay and compare laps later. This page explains where recordings go and how to keep their size down.

## Where recordings live

Recordings are stored in the `sessions` folder inside your RaceIQ data folder:

| System | Data folder |
| --- | --- |
| Windows | `%APPDATA%\RaceIQ` |
| macOS, Linux | `~/RaceIQ` |
| Docker | the `/data` volume |

To keep recordings somewhere else, such as a bigger drive, open **Settings → Recording** and select **Change folder**.

Back up the whole data folder, not just `sessions`. Recordings are linked to the database next to them.

## Save disk space

RaceIQ compresses recordings automatically 30 minutes after they finish. To compress everything now, open **Settings → Recording** and select **Compress now**. Compressed sessions still replay normally, but older versions of RaceIQ cannot open them.

## What RaceIQ cleans up for you

- Sessions where you never completed a lap are removed when RaceIQ starts.
- Leftover files that no session uses are deleted every few minutes.
- Nothing is compressed or deleted while you are driving.

**Don't copy recording files into the `sessions` folder by hand.** RaceIQ doesn't know about them and deletes them as leftovers. To bring in sessions, use the import option in RaceIQ instead.
