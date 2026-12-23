### Features

- Session analysis now opens on a Debrief showing your result, what to work on next, where you lost time, and your pace, with detected issues, tires and stint trends on the same page.
- Opening Analyse from a session now lets you choose up to 10 laps first, in a clearer lap picker with one-click fastest-lap options.
- Live radar: adjust proximity-radar sensitivity and maximum beep frequency from the radar widget, and beep volume from Settings → Audio; default radar sensitivity and beep rate are slightly lower.
- Race Engineer: Infers cars who skip track or have had few incidents with graded medium or high risk are called out briefly by colour ("orange risk" or "red risk") when within five seconds.
- Race Engineer: set the spotter, race engineer and flag callouts separately for each game; in Le Mans Ultimate, also choose yellow flags for all sectors, your sector and the next, or your sector only.
- Race Engineer: Le Mans Ultimate: cars from another class closing in from ahead or behind are now called out, and a faster class coming up behind is called from about three seconds away.
- Race Engineer: Le Mans Ultimate: slow and stopped cars ahead are now called with their side of the track, and every game gives a distance down to 50 metres.
- Race Engineer: Cutting the track or breaking track limits is now called out once per lap, with a reminder to keep it clean.
- Race Engineer: AC Evo: places gained and time left in online timed races are now called out, and the final lap is called as you start it, including when the race runs a lap longer than the clock.
- Track details: the map now shows the track edges when the racing line is on.

### Fixes
- Pages and session tabs now open immediately while telemetry is still loading.
- Session recaps now show lap times, consistency, lap counts, and weather without waiting for telemetry to load.
- Race Engineer: a flag call no longer cancels the lap time waiting to be spoken.
- Reprocessing a session that is still recording is now refused, instead of failing or dropping its newest laps.
- Fixed front-wheel steering direction in live analysis and lap replay across simulators.

- F1 recordings now display the 2025 Formula 2 team names for car IDs 465 through 475.
- Le Mans Ultimate: Track Map, Segments, and Car Damage overlays now load on tracks that share a display name across layouts, and Car Damage marks flat and detached wheels.
- Le Mans Ultimate: the Relative and Flags overlays now work; Relative names the cars next to you and Flags shows the colour for the sector you are in.
- Le Mans Ultimate: the ERS overlay now shows battery charge, virtual energy and regenerative power.
- Track Map overlay: the **Proximity** view is now zoomed in twice as far by default, and a slider sets how close it is.
- Le Mans Ultimate: recordings now reach the selected recording frequency, up to 100 Hz.
- Le Mans Ultimate: other cars now move smoothly on the live track map and radar.
- Le Mans Ultimate: the proximity radar, its beeps, and spotter callouts are now off during qualifying.
- Fuel and tyre laps-left estimates no longer jump to huge numbers after a lap that was only partly recorded.
- Race Engineer: Le Mans Ultimate: your track cuts are now called out, opponents who cut the track are graded for risk, and gap callouts for the car ahead now work.
- Race Engineer: Le Mans Ultimate hazard callouts now work in practice, qualifying, and race sessions, and spotter callouts in practice and race sessions.
- Race Engineer: Le Mans Ultimate yellow flag callouts now name active sectors and call out a cleared sector.
- The home dashboard no longer flickers after each lap, and the session list loads faster when you have many saved sessions.
- AC Evo: sector times and the Segments overlay now work when a session starts while the track is still loading.
- AC Evo: the Relative overlay now shows the gaps to the cars ahead and behind.
- AC Evo: Brake points and Throttle pickup now follow the RaceIQ racing line on free-roam routes.
- Race Engineer: bodywork damage is now announced even when the crash also causes suspension damage, and further heavy damage to a bodywork zone already reported is called out again.
- Race Engineer: slow-car, stopped-car and incident warnings are now a few words long, such as "Caution left side, four hundred metres", start without delay, cut off other callouts and no longer wait out about a second of silence after the previous one, so you hear them before you reach the car. Incidents are called within 500 m, however long ago they started, and name the clear gap instead of the incident side.
- Race Engineer: gap callouts for the car ahead now stay quiet when you are within a second of it.
- Race Engineer: AC Evo: practice and qualifying now call your new position when your own lap moves you up.
- Race Engineer: AC Evo: gap callouts no longer go quiet when the car ahead or behind changes its line between laps.
- Race Engineer: AC Evo: mid-lap pace is now called from lap two even if you waited in the pits first, and also on laps invalidated for track limits.
- Race Engineer: AC Evo: gap, risk and incident callouts no longer name the wrong car after someone leaves the session.
- Race Engineer: AC Evo: cars at normal racing speed, including cars rejoining the track, are no longer called slow, stopped or crashed.
- Race Engineer: AC Evo: places gained on the first lap of an online race are now called.
- Race Engineer: stopped cars sitting on track are now called out even when they never moved, and stopped-car warnings have the highest priority.
- Race Engineer: stopped or slow cars ahead are now called out up to eight seconds ahead, including cars moving back onto the track from the run-off.
- Race Engineer: gap callouts ignore off-track and pit cars, repeat only when the gap keeps changing in the announced direction, give the change and the total gap to the car ahead in one short sentence, read repeated gaps briefly as "Now ... gap" with minutes and seconds, and omit gap-change rates that exceed the current gap.
- Race Engineer: F1 25: the proximity radar and spotter now work.
- Race Engineer: iRacing: the spotter, flag, and gap callouts now work during races, and full-course cautions quiet the spotter instead of blue flags.
- Race Engineer: iRacing: yellow, blue, and black flags are now called out.
- Race Engineer: Assetto Corsa Competizione: penalty and rain callouts now work.
- Race Engineer: Automobilista 2: the finish callout now works.
- Race Engineer: Forza Motorsport, Automobilista 2, and Le Mans Ultimate: lap times are now called once per lap, pit laps without a time stay silent, and in Automobilista 2 and Le Mans Ultimate invalid laps get their time too.
- Race Engineer: Assetto Corsa Competizione and F1 25: tyres that are already hot on the first lap are now called out.
- Race Engineer: F1 25 and iRacing: final-lap and green-flag callouts no longer play outside races.
- Race Engineer: Le Mans Ultimate: formation and green-flag callouts now work at race starts.
- Race Engineer: AC Evo: cold and overheated tyres are now called out, with cold tyres called from the first lap.
- Race Engineer: AC Evo, Le Mans Ultimate, F1 25, and iRacing: pace callouts now compare your current lap with your previous one, skipping invalid and pit laps; AC Evo races still count laps with a track cut.
- Race Engineer: AC Evo: gap callouts now use the time between cars at the same point on track, so slow corners no longer trigger false gap changes.
- Race Engineer: AC Evo: low-fuel warnings no longer play while the car is being fuelled on the grid, and save-fuel advice no longer plays after race time runs out.
- Race Engineer: a white flag right after a slow-car warning is no longer called separately.
- Race Engineer: damage to several parts in one crash is now a single call instead of one per part.
- Race Engineer: time-remaining and final-lap callouts no longer play while you are in the pits.
- Race Engineer: places gained while you are parked or in the pits are no longer called out, and places gained because other cars left the race are called without "nice pass" praise. Automobilista 2 and Forza Motorsport do not report other cars, so they always get just the position.
- Race Engineer: battles between cars ahead are now called out only when they are within 10 seconds; further away, you hear the gap to the next car instead.
- AC Evo: the opening lap of a race is now saved as its own lap instead of being merged into lap 2.
- Proximity radar and spotter: F1 25, AC Evo, and Le Mans Ultimate: cars on another track level, such as a bridge, are now ignored.

### Internal

- Game-specific lap lifecycle rules now live in each game's lap policy instead of the shared lap engine; long Forza pauses no longer log a false new session.
- UI change comments on pull requests now cover the session Debrief, Analyse, and Coaching pages.
- `bun run dev:tauri` serves production React without devtools, so overlays stay smooth beside a game. Client edits reload the page; use `bun run dev` for Fast Refresh.
- The desktop app reloads its hidden audio window and overlays when their page fails to load, so callouts return after a development server restart.
- Client warnings and errors in the server log now include `clientSource`, the file, line and function they came from.
- Overlays no longer log "Maximum update depth exceeded" on every live telemetry frame.
- Race Engineer coverage no longer lists callouts that cannot fire in ACC, Automobilista 2, F1 25, Forza Motorsport, and iRacing, and a test fails when a supported callout depends on telemetry the live frame does not carry.
- Isolate the legacy LMU opponent-removal integration test from background indexing and keep seeded LMU opponent-index dependencies stable across Playwright lanes. Stabilize Playwright checks for Forza tune cloning and F1 Spectate layout.
- Test recordings and other files of 5 MB or more now live in the public SpeedHQ/raceiq-fixtures repository and are downloaded only when needed.
