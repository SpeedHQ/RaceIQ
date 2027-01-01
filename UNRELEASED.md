### Breaking

- The desktop app is now the only version of RaceIQ for Windows, macOS and Linux; the browser version continues only as a Docker image. If you still use the browser version on Windows, installing the update replaces it with the desktop app and keeps your laps and settings. On Linux, replace the old AppImage with the new one, or let an AppImage update tool do it.
- Older versions of RaceIQ cannot open recordings compressed by this version, or F1 25 sessions, which it converts in the background after the update. F1 25 laps you export can still be imported there.
- The generated lap report (**Analyse Lap**) is gone. Ask **AI chat** about the lap instead.
- The **Community Leaderboard** times in a track's **Laps** tab are gone. The tab now shows your own stats and laps only.
- The **Pit Crew** page for Forza Motorsport, Forza spec tables, car comparison, F1 team profiles and tire temperature guides are gone. Corner advice moved from a track's **Guides** tab to **Info**.

### Features

- **Complete new look**: every main page is redesigned, including Home, Live, Sessions, Tracks, Cars, Setups, Compare, Experiments, Chat Sessions and Settings, with a slim icon sidebar and larger, clearer figures.
- Setup wizard: pick your games, turn on the Race Engineer and Spotter with a voice, and see whether your game is sending data. RaceIQ downloads track maps and car images only for the games you pick, so the installer is smaller; they download again after each app update.
- **Settings → Games** shows which games RaceIQ detected and lets you change their install folders.
- Updates: a new version shows once in a corner card and then as a sidebar tile, never starts installing while you drive, and shows once what changed. Corrections to car names, track names and corners now arrive without an app update.
- Sessions in Le Mans Ultimate rank recorded opponents by best lap alongside yours, with gaps, sectors and a class filter.
- Session **Coaching**: see what to change on your next lap, with your driving grouped into habits and each corner showing where to brake, how slow to go and where to be back on full throttle, in 2D or **3D**.
- Session **Consistency**: see how far your laps are from your best or theoretical best, corner by corner. Also in Experiments review.
- Session debrief and Experiments: open an issue to see its possible causes, the measurements for and against each, and what a setup change would make worse. Rear wheelspin, cold tires and running short of virtual energy in Le Mans Ultimate are now listed as issues.
- **Driver** page: choose a part of your driving style to see what to change, how to practise it and how you know it worked. **Details** shows which turns you drive least consistently.
- **Compare**: pick a track and two laps from one list, then read on **Summary** which lap was faster, by how much and at which corners. **Compare both laps with AI** adds a verdict, corner cards and coaching; reports saved before this update need to be run again.
- Compare and Replay: **Time loss** colors the track by where a lap loses time and compares braking, speed and gear corner by corner. Select a corner to zoom in on its racing lines.
- Compare: **More laps** in Spectate replays up to 98 of your fastest laps of a track beside the two you compare. Not available in iRacing, which does not record car positions.
- Replay and Spectate: ready-made pages each answer one driving question, such as **Where time goes**, **Braking** and **Traction**. Replay adds **Timings** and **Insights** pages, a **Compare** button and the track's racing line.
- Replay and Spectate in 3D: load real tracks and cars from your installed Assetto Corsa EVO and F1 25, and tracks from Le Mans Ultimate, under a daytime sky. New tire trails, driving lines colored by energy use and light strips on the tires show what the car is doing.
- Replay and Compare load faster: laps open 1.3 to 2.5 times faster (F1 25: 0.8 instead of 1.9 seconds in our tests) and play while the rest loads, and Compare charts load 70 to 93% less lap data.
- Track pages: see the track from above behind the map in Assetto Corsa EVO, F1 25, Forza Motorsport and Le Mans Ultimate.
- Track guides now cover Madrid in F1 25 and 26 alternate layouts, mostly in Assetto Corsa EVO and Le Mans Ultimate, and are available in German.
- Setups: read each setup beside your fastest lap, sectors and lap count with it, and compare two to four setups side by side.
- Setups in Le Mans Ultimate and Assetto Corsa EVO: edit your setup files beside a 3D car. Le Mans Ultimate setups can also be imported, compared and used in Experiments and AI advice, and edits save as a new file.
- Experiments: select **Start run** to count clean laps toward a target; the next run starts by itself when you drive out again, and RaceIQ says why a lap did not count. In Assetto Corsa Competizione the map says **Clear** or **Wait** for the pit exit.
- Experiments in Assetto Corsa EVO: start without a setup, hear Race Engineer updates during a run, and restore a tested setup after saving over it in the game.
- Experiments: search and filter past laps by lap time, tune, date or validity in **Add laps from history**.
- Race Engineer: ask about your live race by voice or text, including gaps, corner pace and car handling, and hear a short answer between callouts. An optional wake word keeps him quiet until you say “Engineer”.
- Race Engineer in iRacing now calls faster and slower classes, rain, debris, your pace-car row, time remaining, fuel to the finish, the incident limit, and whether the cars ahead and behind are closing.
- AI chats: talk hands-free or play replies aloud in English, German, Spanish, French, Italian, Dutch or Portuguese, with speech processed on your computer.
- AI chats: replies show small charts, tables and cards for lap comparisons, setup changes, brake points and drills, with clearer text and starter questions.
- AI chats: ask about any channel recorded for your car, other laps in the session, or one corner across up to 100 laps (about 1 second instead of 12 for 100 F1 25 laps in our tests). In F1 25, ask how much battery each lap used on a straight.
- **Settings → AI**: LM Studio models that can think now use their own thinking setting, so answers can take longer, and OpenCode Go subscriptions now work.
- Recordings take less disk space: about 1.9 GB instead of 4.1 GB in a sample of our recordings, 27 to 29% less for F1 25 sessions and about 60% less for new Assetto Corsa Competizione recordings. RaceIQ converts older recordings in the background and pauses while you drive.
- Storage: in Le Mans Ultimate, RaceIQ can remove other cars' data from old recordings and keep your own laps. Turn it on in **Settings → Storage**; it skips favorites.
- Automobilista 2: the four McLaren cars and the Istanbul Park GP track map from version 1.7 are available, car classes show their in-game names, and the Cars page shows a picture of each car.
- The user documentation now has a macOS installation guide.

### Fixes

- RaceIQ uses less CPU while you race: processing live telemetry took about a fifth of the CPU time in Le Mans Ultimate and half in F1 25 compared with v0.29.0 in our tests. It also uses less while idle with a large session library.
- Pages and live data no longer freeze at the start of a session, while your **Driver** page loads, or while RaceIQ works out line spread, setup evidence or corner coaching.
- F1 25 laps open about twice as fast: 76 to 135 instead of 168 to 323 milliseconds in our tests.
- Recording no longer stops while a lap is being saved, loses laps or live data when your PC is briefly busy, or splits one session in two on a slow disk. If a recording does fail, RaceIQ now always tells you.
- Laps saved just before a crash are no longer deleted at the next start, and moving the recordings folder no longer risks losing track of your recordings.
- Live recordings are now compressed 30 minutes after they finish instead of straight away.
- Closing or updating RaceIQ no longer waits for every saved session to be reprocessed. On Windows, RaceIQ waits for a previous session that is still closing, or says what is using the data folder.
- A new installation opens on the welcome page and is reachable only from your own PC until you allow other devices.
- The desktop app no longer shows features that are still in development: race strategy planning, F1 25 experiments and on-screen game overlays.
- Track analysis charts, recording imports, setup lists, game start instructions, the back button in an experiment and names in Analyse now follow your chosen language.
- Track maps and guides use the official corner numbers for Bahrain, Interlagos, Monaco, Baku, Zandvoort, Fuji, Misano, Valencia, Nürburgring GP, Kyalami, Mount Panorama, Brands Hatch, Daytona, Lime Rock and Paul Ricard, and wrong corner names and directions are fixed on many other circuits.
- Track guides and AI advice no longer use corner notes from another circuit, layout or direction, such as road course notes on the Homestead, Daytona and Indianapolis ovals. A layout without its own guide shows none.
- Le Mans Ultimate: corner names sit on the right bends at Le Mans and Daytona, and ten alternate layouts, including Bahrain Outer and Silverstone National, show their real corners.
- Forza Motorsport: corner guides for Eaglerock, Grand Oak, Hakone, Maple Valley and Sunset Peninsula cover every turn on the map.
- iRacing track maps: Miami, Misano and 27 other layouts start at the real start-finish line, corner names sit at the right corners on many circuits, and wrong or reversed maps are fixed on tracks such as Suzuka, Monza and Oran Park.
- Compare: corners and brake points are measured at the same track position as in Replay, instead of up to about 20 m off, and the map in **Focus View** is no longer mirrored.
- Compare no longer crashes when you zoom a lap without tire wear data, loses its track map when track edges cannot be loaded, or loses the highlight when you play a corner from an AI comparison.
- F1 25: speed, position, pedals and tire data at one point of a lap now all come from the same moment, so graphs, corner analysis and first-lap fuel use are more accurate.
- Lap insights no longer miss a late throttle pickup after a brief steering correction, and say correctly which checks were unavailable.
- Session Coaching: brake and throttle markers on the track map now point the way you drive through the corner.
- Laps that cannot be opened, and laps on a track page that cannot be deleted, now say why.
- Changing the track of a recorded session now updates its distance on the home page, and reprocessing a session keeps laps you drove as your own.
- Setup advice moves brake bias forward when only the rear wheels lock, suggests the rear wing for fast corners on tracks with named corners, and no longer judges tire pressures in other games by Assetto Corsa Competizione's 27.5 psi target.
- Setups: importing shows only files the game can load and fills in the car, Forza tire pressures entered in psi show as psi instead of bar, and BMW M4 GT3 Evo setups for Assetto Corsa EVO can be imported again.
- Experiments: **Add laps from history** shows the real lap times instead of about 0:00.090 for every lap, and chat replies that record a drill or apply a setup change no longer disappear.
- AI chats: corner speeds, times and braking points come from the right corner when a recording misses part of the lap, turn names link to the replay again, and spoken replies say times and speeds in words.
- **Settings → AI**: the **Default** model now works in chats and Compare reports, and saving no longer loses a key you are typing or a Gemini thinking budget.
- Race Engineer warns about low fuel when the fuel-per-lap estimate only becomes available after you start driving, and keeps a question you type while the previous one is being sent. Choosing a voice always plays a line in it.
- Race Engineer in iRacing calls the final lap when you start it, uses your class position, reads a slow-down penalty correctly instead of as a black flag, and stays quiet about engine warnings in the pits.
- iRacing: laps use the session's fuel limit, AI analysis reports your real incident count, tire readings from your last pit stop stay visible for the whole stint on the Live page, and the 3D replay shows your car on tracks without a 3D map.
- Assetto Corsa Competizione: opponents return by themselves after the broadcasting connection drops and no longer show another car's lap times, and older recordings with broadcast data can be split into laps.
- Assetto Corsa EVO: laps driven on game versions 0.8.0.1, 0.9.1, 0.10.1 and 0.10.2 count as your own, and free-roam laps are compared with the racing line for the route you drove.
- Assetto Corsa EVO in 3D: suspension parts in Spectate are green when the car is parked and change color from there, and reopening a car no longer builds it again.
- Le Mans Ultimate: opponent laps no longer become permanently unavailable on Windows, and laps from early imports no longer show every rolling wheel as spinning or locked.
- Live: Forza's first lap shows as lap 1 instead of lap 0, and your pit status no longer comes from another car.
- Swiping sideways on a trackpad no longer navigates out of the current page, and resized Spectate and Replay panels keep their sizes on reload.
- **Settings > Games** has a tab per game, with its install folder, tire health limits and, for iRacing, the recording switch.
- Desktop app: **Launch on Login** and **Keep running when window closes** are switches in setup and in **Settings > General**, not only in the tray menu.
- Desktop app: links to other websites open in your browser, and **Change folder** opens the system's own folder window.

### Internal

- Code quality checks now run the same Fallow version on a developer's machine and in CI.
- Features that stay off in release builds changed too. Overlays: a layout per game that switches automatically, a Race starter preset, larger widgets, an Experiment widget, and Standings and Nearby in Assetto Corsa Competizione, iRacing and Le Mans Ultimate. Race strategy: correct tire-change, refuelling, energy and fuel-use figures, no dry tires on wet laps, and a clear message when a race is too short for its pit stops. RaceRoom is on in development builds only.
- Releases no longer build the Inno Setup installer, the server AppImage or the macOS server archive. The desktop installer and AppImage take over their file names, so installed servers find the update and replace themselves.
- Track maps, car images, birds-eye pictures, and car and track data now live in [raceiq-game-packs](https://github.com/SpeedHQ/raceiq-game-packs). Development, tests and builds download the pinned files (`bun run assets:pull`), installers contain only the data, and Docker images keep all of them.
- The live telemetry and recording path of every game runs on its own worker, with `RACEIQ_LIVE_WORKER=0` as a fallback (#679). Lap analysis and 3D scene decoding share one pool of up to four workers (`bun run bench:worker-pool`).
- The backend mixes all Race Engineer radio audio and streams it to the browser or the desktop app, which replaces the desktop app's hidden radio window.
- Compressing, sorting and moving recordings saves the database to disk before deleting the original, so a power cut cannot leave a session without its recording.
- F1 25 live telemetry gives one update per game frame, so replaying a recorded race through the live path takes 5.7 instead of 18.6 seconds. F1 recordings are read once per session when they are converted, and checksums share one XXH3 function.
- `GET /api/laps/:id` streams Le Mans Ultimate laps instead of running out of memory, and lists `lmuReadings` only when they change.
- Assetto Corsa EVO developer dumps have their own file header; older dumps still open. Experiment runs match its cars even when punctuation or capitals in the name differ.
- Feature packages import the controls, stores and API clients they use from shared packages such as `@raceiq/client-ui`, so shared client code no longer depends on a feature or the app.
- Parsers, lap detectors, setup readers and much of the lap, comparison, recording and settings code are split into simpler functions. Fallow is now version 4 and fails changes that add unused code, copied code or complexity.
- Dependencies are updated to their latest compatible versions, including Mastra, the AI SDK, Effect, Hono, Three.js, Storybook and TypeScript.
- Tests: a test's folder decides its suite (`test/unit`, `test/integration` or `test/recording`), about 180 backend tests moved to the packages they test, and `bun run test:shards` rejects tests that no CI job would run.
- Tests: browser tests cover only the main user journeys, `bun run test:smoke` checks the compiled app in under a minute, and recording tests share prepared results, which cuts the backend part from about 19 minutes to under 3.
- Tests: many tests no longer depend on machine speed, disk speed, free memory or a free UDP port, and upgrade tests report the error that failed them.
- CI: pull requests run only the checks their changes affect and reuse passing results, `main` also runs recording and browser tests, and one `CI result` check covers every needed job.
- CI: jobs share the Bun package cache and the built server, desktop jobs run only when the desktop app changes, and downloads of test recordings are retried.
- The benchmark comment on pull requests also lists parsing and pipeline speed and memory for six games, and warns about metrics that were not collected.
- Development: `bun run dev` opens the desktop app with the worktree's own `data/` directory, `bun run dev:web` runs RaceIQ in a browser, tests and typechecks no longer stall `bun run dev`, `bun run db:seed` takes about 27 seconds instead of 78, and unit tests run before a push instead of before every commit.
- Documentation: `AGENTS.md` holds only the rules agents need, `docs/` has a new guide for writing tests, and an architecture decision record holds the rules for test tiers and CI jobs.
- Maintainers on Windows can prepare a checkout to generate OmniVoice clips with one setup script.
- Removed the trademark note from the RaceRoom logo source file.
