### Features
- macOS users can download a signed and notarized RaceIQ desktop app from each release, and install new versions from the app bar's update dialog or the tray's "Check for updates…" item.
- Diagnostics exports now show whether RaceIQ runs in Docker, the desktop app or as a server.
- The macOS desktop app's title bar has Back, Forward, Home and Reload buttons and shows the current page title, also available from the Navigate menu (⌘[, ⌘], ⇧⌘H, ⌘R), so a page without its own navigation no longer strands you.

- Sessions recorded before a lap detection or race result update are now updated automatically when RaceIQ starts, with progress shown in the corner instead of a prompt to confirm. AI reports for updated laps are kept and marked as out of date instead of being deleted.

### Fixes

- Suspension springs in the lap replay now stay attached to the car when it pitches, rolls or flips.
- RaceIQ no longer shuts down mid-session when saving a lap or starting a session on slower disks, which previously required restarting RaceIQ.
- Forza Motorsport and F1 25 track maps now use track limits taken directly from the games.
- Assetto Corsa Evo laps now start and end where the car crosses the start/finish line, instead of a few metres past it, in Replay and lap analysis.
- Assetto Corsa Competizione lap times now match the time the game reports, instead of up to a few hundredths of a second short.
- Laps imported from a RaceIQ export keep the sector times they were saved with.
- Notes, favourites and tune links on a lap are kept when RaceIQ re-detects the laps of a session.
- Fuel use and tyre wear are no longer lost after RaceIQ re-detects the laps of a session.
- Assetto Corsa EVO time attack replays no longer show the car floating above the track edges when the track scene is off.

### Internal

- Startup data repair runs as one pass per session, so RaceIQ no longer reads the same recording several times after an update.
- Translation builds load their plugins from installed packages instead of a CDN and fail when any message is missing, so a network blip can no longer ship a client with blank text.
- Pull requests whose lockfile changes only follow their own package manifest edits no longer run every CI browser and render check.
- Diagnostics downloads now include `crash.log` and `launcher.log`, and the server log records every process exit code, main-thread stalls, and slow capture flushes and database writes, so unexpected shutdowns and freezes can be traced.
- Session capture files are now written and flushed on a worker thread so disk flushes can't stall live telemetry.
- Removed the bundled TUMFTM track data and the Forza track calibration, which are no longer needed now that track maps use game-native track limits.
- Windows updates now replace the bundled app data and native modules instead of leaving files from older versions behind; user data in `%APPDATA%\RaceIQ` is untouched.
- ACC and Assetto Corsa Evo capture now reads the game's timing and position page on every sample, so captured frames no longer lag the game by up to two updates or skip updates.
