### Features

- Session analysis now opens on a Debrief showing your result, what to work on next, where you lost time, and your pace, with detected issues, tires and stint trends on the same page.
- Live radar: adjust proximity-radar sensitivity and maximum beep frequency from the radar widget, and beep volume from Settings → Audio; default radar sensitivity and beep rate are slightly lower.
- Race Engineer: cars graded medium or high risk are called out briefly by colour ("orange risk" or "red risk") when within five seconds.

### Fixes
- Pages and session tabs now open immediately while telemetry is still loading.
- Fixed front-wheel steering direction in live analysis and lap replay across simulators.

- F1 recordings now display the 2025 Formula 2 team names for car IDs 465 through 475.
- Le Mans Ultimate: Track Map, Segments, and Car Damage overlays now load on tracks that share a display name across layouts, and Car Damage marks flat and detached wheels.
- Race Engineer: Le Mans Ultimate hazard and spotter callouts now work in practice, qualifying, and race sessions.
- Race Engineer: Le Mans Ultimate yellow flag callouts now name active sectors and call out a cleared sector.
- AC Evo: sector times and the Segments overlay now work when a session starts while the track is still loading.
- AC Evo: Brake points and Throttle pickup now follow the RaceIQ racing line on free-roam routes.
- Race Engineer: bodywork damage is now announced even when the crash also causes suspension damage, and further heavy damage to a bodywork zone already reported is called out again.
- Race Engineer: incident callouts now warn only about incidents ahead within 500 m and name the clear gap instead of the incident side.
- Race Engineer: stopped cars sitting on track are now called out even when they never moved, and stopped-car warnings have the highest priority.
- Race Engineer: stopped or slow cars ahead are now called out up to eight seconds ahead, including cars moving back onto the track from the run-off.
- Race Engineer: gap callouts ignore off-track and pit cars, repeat only when the gap keeps changing in the announced direction, read repeated gaps briefly as "Now ... gap" with minutes and seconds, and omit gap-change rates that exceed the current gap.

### Internal

- UI change comments on pull requests now cover the session Debrief, Analyse, and Coaching pages.
- Isolate the legacy LMU opponent-removal integration test from background indexing and keep seeded LMU opponent-index dependencies stable across Playwright lanes. Stabilize Playwright checks for Forza tune cloning and F1 Spectate layout.
- Test recordings and other files of 5 MB or more now live in the public SpeedHQ/raceiq-fixtures repository and are downloaded only when needed.
