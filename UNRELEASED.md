### Breaking

- Recordings compressed by this version cannot be opened by older versions of RaceIQ.

### Features

- Race Engineer: ask about your live race by voice or text, including gaps, laps to catch, corner pace against your own laps or a rival's, and car handling, and hear a short answer between callouts. An optional wake word keeps him quiet until you say “Engineer”.
- Experiments: start without a setup in Assetto Corsa EVO; RaceIQ shows where to save one and picks it up when you do, or takes one from your library or a file.
- Experiments: select **Start run** to record laps for a version; the run counts your clean laps toward a target, keeps going when you leave the page, and says why a lap did not count.
- Experiments: in Assetto Corsa EVO, saving over a tested setup in the game no longer loses the original; restore it or keep the change as a new version.
- Experiments: follow an Assetto Corsa EVO test run from the new Experiment overlay widget and spoken Race Engineer updates.
- The Sessions page now groups practice, qualifying and race into one event, with lap pace at a glance. Switch to **List** to see every recording on its own, and click its track to open the track page.
- Le Mans Ultimate sessions now rank recorded opponents by best lap alongside yours, with gaps, sectors and a class filter.
- Tracks and Cars pages: see everything you have driven, latest first, with your best lap, progress, every lap on a chart and new tracks to try. The pages no longer show setup counts, Forza spec tables, car comparison, F1 team profiles or tyre temperature guides.
- Track pages: switch between a venue's layouts from a menu beside the title.
- Explain during onboarding that RaceIQ records telemetry automatically in its own format, so you can turn off MoTeC recording in your games to reduce PC load.
- AI chats: hold a hands-free voice conversation in English, German, Spanish, French, Italian, Dutch or Portuguese, or play any reply aloud again, with speech processed on your computer and the speech model downloaded on first use.
- AI chats: larger, clearer text, a roomier message box, a one-line lap analysis bar that leaves more space for the conversation, starter questions in an empty chat, and time gained or lost per corner shown as a table in Replay and Compare.
- The home page and each game's home are redesigned: they open on your latest session, show how far each sector was from your best, and add distance, new personal bests, 16 weeks of activity and, per game, your best laps and most-driven cars.
- Overlays: Standings and Nearby in race order now also work in Assetto Corsa Competizione, iRacing and Le Mans Ultimate.
- Overlays: the Race starter preset is now a ready-made layout for each game that replaces the game's own on-screen display and fits your monitor, including ultrawides.
- Overlays: the Tires widget is larger and easier to read, and Speed and gear, Race, Weather and the zoomed track map stay clear in small sizes.
- Replay: a lap opens much sooner and can be played while the rest of it loads, with the loaded stretch shown on the timeline.
- Replay and Compare: the game's own track scene now has a daytime sky with clouds instead of a black background.
- Add a macOS installation guide to the user documentation.
- Track guides now cover Madrid in F1 25 and 26 alternate layouts, mostly in Assetto Corsa Evo and Le Mans Ultimate, instead of showing the main circuit's corners or nothing.
- Race Engineer in iRacing now calls faster and slower classes around you, rain, debris, your pace-car row, time remaining, fuel to the finish, and when you are close to the incident limit.
- Compare: select **More laps** in Spectate to replay up to 98 of your fastest laps of a track beside the two you compare, side by side by time or by position. Not available in iRacing, which does not record car positions.
- AI chats: ask how you drove one corner across up to 100 laps; compressed recordings load only that corner, so the answer takes seconds.

### Fixes

- New recordings are no longer compressed straight away. RaceIQ now waits 30 minutes, as intended.
=======
- Finishing a recording no longer waits on unrelated disks on macOS and Linux.
- Starting a chart zoom right after closing a dialog no longer gets ignored.
- Laps saved just before RaceIQ is closed by a crash are no longer deleted at the next start.
- Le Mans Ultimate: opponent laps no longer become permanently unavailable when their page is open while RaceIQ finishes preparing them on Windows.
- Live telemetry no longer freezes for up to a second at the start of a session on a track and car you already have laps for.
- RaceIQ no longer freezes for seconds while it works out line spread, setup evidence or corner coaching, and asking for the same result again is almost instant.
- RaceIQ on Windows now waits for a previous session that is still closing and then opens, or says what is using the data folder.
- Track maps and guides now use the official corner numbers for Bahrain, Interlagos, Monaco, Baku, Zandvoort, Fuji, Misano, Valencia, Nürburgring GP, Kyalami, Mount Panorama, Brands Hatch, Daytona and Lime Rock. Paul Ricard now counts 13 turns, without the Mistral chicane. Wrong corner names and left/right directions are fixed on many other circuits.
- Closing or updating RaceIQ no longer waits for every saved session to be reprocessed; the rest continue at the next start.
- The desktop update window now shows RaceIQ finishing up before it installs the update and restarts.
- AI chats: every turn named in a reply links to that corner in the replay again, and replies no longer repeat themselves after naming corners.
- AI lap chat: ask about other laps in the session and the engineer now checks and coaches them instead of saying only one lap is available.
- AI chats: replies sound more like an engineer talking, and spoken replies say times, speeds and corners in words.
- AI chat and analysis: OpenCode Go subscriptions now work as an OpenAI-compatible endpoint.
- On the Driver Profile page, laps are now analyzed in the background so live data and other pages stay responsive while your profile loads. New laps are analyzed after you finish recording, and a small notice shows while this happens.
- Overlays and live pages no longer freeze while RaceIQ is busy with other work.
- Assetto Corsa Competizione recordings no longer lose all opponent data when an update arrives while a frame is still being processed.
- Live laps, fuel use and tire wear no longer lose data when the game sends fewer than 30 packets per second or RaceIQ is briefly busy.
- Choosing a Race Engineer voice now always plays a line in that voice, even while the Race Engineer is turned off.
- AI voice chat in the desktop app now pauses for spotter and Race Engineer callouts, as it already did in the browser.
- Race Engineer in iRacing now calls the final lap when you start it, uses your class position, reads a slow-down penalty correctly instead of as a black flag, and stays quiet about engine warnings in the pits.
- Race Engineer in iRacing now tells you when the cars ahead and behind are closing or pulling away, and how their pace compares with yours.
- iRacing laps now use the fuel limit set by the session, and AI analysis reports your real incident count.
- Assetto Corsa EVO free-roam laps are now compared with the racing line for the route you drove.
- RaceIQ uses less CPU while you race: in our tests, processing live telemetry took about a fifth of the CPU time in Le Mans Ultimate and half in F1 25 compared with v0.29.0.
- RaceIQ uses less CPU while idle with a large session library: a repeated background check ran more than 20 times faster with 4,000 sessions.
- New Assetto Corsa Competizione recordings take less disk space: about 60% less in our test.
- Starting to record no longer waits for an older recording to finish being split into laps.
- Live recordings are now compressed automatically 30 minutes after they finish and use less disk space.

### Internal

- Browser and visual jobs in CI start after the smoke check, which stops them early when the app does not start. They also reuse the server that smoke built, so most of them no longer build it again.
- The test speed plan now lists measured CI times next to each target and what is still open.
- Each of the three integration test jobs in CI now runs its own third of the tests. Before, each one ran all of them.
- A change to lap replay no longer runs the race strategy browser tests, and a change to the AI panel now runs the replay tests that use it.
- Feature packages now import the controls, stores and API clients they use instead of receiving them from the app, so a change to one feature runs the browser tests of the features that use it.
- Types and helpers that several features share (settings, track maps, race strategy, feature flags) moved out of the feature packages, so shared client code no longer depends on a feature.
- Shared controls moved from `apps/client/src/components/ui` to the `@raceiq/client-ui` package, so feature packages can import them directly.
- `bun run test:smoke` and a new `smoke` CI job check in under a minute that the compiled app starts and that its nine main journeys work, from the setup wizard to export and import.
- Pull requests that only change documents, such as a README, no longer run every test suite.
- The backend now mixes all Race Engineer radio audio and streams it to the browser or the desktop app, which replaces the desktop app's hidden radio window.
- The Game overlay page now shows outside RaceIQ Desktop, with a notice to install it and a link to the release page; inside RaceIQ Desktop it tells you to run your game in borderless or windowed mode. It stays behind the `gameOverlays` flag.
- Storybook checks pass again: the Sessions stories now have an offline track outline.
- Lap analysis and 3D scene decoding now share one pool of up to four background workers instead of separate pools; `bun run bench:worker-pool` measures it.
- Run the live telemetry and recording path of every game on its own worker, with `RACEIQ_LIVE_WORKER=0` as a fallback (#679).
- Running tests or a typecheck beside `bun run dev` no longer stalls the app's requests or reloads the page.
- `bun run dev:tauri` now uses the worktree's `data/` directory instead of the installed app's, so worktrees no longer break each other's database.
- The 342 client unit tests now run in CI; nine that had gone out of date are fixed.
- Race strategy browser tests start fewer servers, and strategy checks that never open a page now run as integration tests.
- About 180 tests moved from the backend app to the packages they test, including the Race Engineer replays, so changing only the backend app no longer reruns them. Slow integration and browser tests also share imports and replays, with the same checks.
- A test's folder now decides its suite: `test/unit`, `test/integration` or `test/recording`. The `*-files.txt` lists and the `tooling` suite are gone, and `test:e2e:recordings` is now `test:recording`. Every misfiled test moved to the suite that matches what it does.
- A unit test that opens a database, server, process or file for writing now fails and names the folder it belongs in.
- The Le Mans Ultimate and Automobilista 2 tests no longer run twice in CI.
- The recording test files now run on every push to `main`; four faulty tests are fixed.
- `bun run test:shards` rejects test files and browser specs that no CI job would run.
- Every CI run now ends with one `CI result` check that fails when any needed job failed, was cancelled or did not run.
- Tests of six packages that CI never ran now run, and `bun run test:shards` rejects a package whose tests have no script.
- Every push to `main` now also runs all browser tests, finishes even when a newer push arrives, and reports failures in one issue.
- CI now runs each feature's browser tests separately, with its own server, database and named result, on about nine runners.
- CI now runs integration tests on three runners, split by recorded file times.
- The macOS and Windows desktop jobs now run on `main` only when the desktop app or its build inputs changed, as they already do on pull requests.
- Integration tests in CI keep their temporary files in memory, so a slow runner disk no longer makes them time out.
- In 25 packages, the folder a test is in now decides which suite runs it, so new tests there need no list entry.
- Added a guide for choosing a test tier, and a ledger with the current suite, target tier and owner of every test file.
- CI now runs the race strategy browser tests in three parallel parts, balanced by recorded time.
- CI now records how long each browser test file takes, and a weekly workflow proposes updated times in a pull request.
- Two race strategy browser tests that never opened a page now run as integration tests against a real server.
- Replay tests no longer repeat the same recordings through two routes for every game, which saves several minutes of integration tests.
- Pull request CI now starts E2E and visual checks without waiting for integration tests, and prepares the seeded database right after planning.
- Pull request CI now reuses passing unit, tooling and integration results for packages whose inputs did not change, while `main` still runs every test.
- Unit tests now run before a push instead of before every commit, which makes a commit about a minute faster.
- Tooling tests that check affected-test selection no longer fail only on pushes to main.
- The slowest race strategy browser test now drives one lap per session instead of thirty, cutting it from about 100 seconds to under 20 with the same checks.
- The settings browser tests and the Storybook snapshot check work again with the redesigned home and session pages.
- Live telemetry worker tests no longer fail when the test machine has a slow disk or briefly stands still.
- Session review browser tests now run when code the feature uses changes, found from its imports instead of a hand-written list.
- Shared client code (stores, data hooks, request handling, formatting and translations) now lives in its own package, so features can use it without depending on the app. Storybook is rebuilt when a shared package changes instead of reusing an old build.
