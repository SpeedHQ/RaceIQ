### Features

- AI chats: hold a hands-free voice conversation in English, German, Spanish, French, Italian, Dutch or Portuguese, or play any reply aloud again, with speech processed on your computer and the speech model downloaded on first use.
- AI chats: larger, clearer text, a roomier message box, a one-line lap analysis bar that leaves more space for the conversation, starter questions in an empty chat, and time gained or lost per corner shown as a table in Replay and Compare.
- Live radar: adjust proximity-radar sensitivity and maximum beep frequency from the radar widget, and beep volume from Settings → Audio; default radar sensitivity and beep rate are slightly lower.
- Race Engineer: cars graded medium or high risk are called out briefly by colour ("orange risk" or "red risk") when within five seconds.

### Fixes

- AI chats: every turn named in a reply links to that corner in the replay again, and replies no longer repeat themselves after naming corners.
- AI lap chat: ask about other laps in the session and the engineer now checks and coaches them instead of saying only one lap is available.
- AI chats: replies sound more like an engineer talking, and spoken replies say times, speeds and corners in words.
- AI chat and analysis: OpenCode Go subscriptions now work as an OpenAI-compatible endpoint.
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
- Race Engineer: F1 25: the proximity radar and spotter now work.
- Race Engineer: iRacing: the spotter, flag, and gap callouts now work during races, and full-course cautions quiet the spotter instead of blue flags.
- Race Engineer: iRacing: yellow, blue, and black flags are now called out.
- Race Engineer: Assetto Corsa Competizione: penalty and rain callouts now work.
- Race Engineer: Automobilista 2: the finish callout now works.
- Race Engineer: Forza Motorsport, Automobilista 2, and Le Mans Ultimate: each completed lap is now called once, with the correct lap number.
- Race Engineer: Assetto Corsa Competizione and F1 25: tyres that are already hot on the first lap are now called out.
- Race Engineer: F1 25 and iRacing: final-lap and green-flag callouts no longer play outside races.
- Race Engineer: Le Mans Ultimate: formation and green-flag callouts now work at race starts.
- Race Engineer: AC Evo: cold and overheated tyres are now called out.
- Race Engineer: AC Evo, Le Mans Ultimate, F1 25, and iRacing: pace callouts now compare your current lap with your previous one, skipping invalid and pit laps.
- Proximity radar and spotter: F1 25, AC Evo, and Le Mans Ultimate: cars on another track level, such as a bridge, are now ignored.

### Internal

- Race Engineer coverage no longer lists callouts that cannot fire in ACC, Automobilista 2, F1 25, Forza Motorsport, and iRacing, and a test fails when a supported callout depends on telemetry the live frame does not carry.
- Isolate the legacy LMU opponent-removal integration test from background indexing and keep seeded LMU opponent-index dependencies stable across Playwright lanes. Stabilize Playwright checks for Forza tune cloning and F1 Spectate layout.
- Test recordings and other files of 5 MB or more now live in the public SpeedHQ/raceiq-fixtures repository and are downloaded only when needed.
- `bun run dev:tauri` now uses the worktree's `data/` directory instead of the installed app's, so worktrees no longer break each other's database.
