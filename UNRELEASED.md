### Features

- Spectate and Replay now offer dock widgets. **Time loss** shows the car and driver as pictures: a corner coach that says in plain words what the faster lap did differently, pedal and steering traces, a grip gauge, and gain and loss by section. Compare opens on this page. **Springs & tires** draws the car from above with each spring compressing, where the weight sits, tire temperatures, and which tires lock, spin or slide. Section plots cover the whole section under the cursor (G-G, steering vs lateral G, RPM vs speed, brake vs longitudinal G, slip angle vs lateral G, speed and input traces, input distribution). Live widgets show the G-force circle, driver inputs, gear and RPM, tire temperatures, suspension travel and wheel slip at the replay position. Section stats cover braking, throttle pickup, corner phases, grip use, shifts, wheel slip, ERS, and tire temperatures. Laps show side by side when you compare them.
- Spectate and Replay panels can now be arranged with **Edit dock** from the **Actions** menu: a side drawer lists widgets by category, with search, while the dock stays in view; add or remove widgets (every docked panel is always shown), then save with **Done**. **Cancel** or Esc asks before throwing away changes. The dock can hold up to 20 pages you flip between (Alt+1 to Alt+9, Alt+0 for the tenth; a **More pages** menu lists the ones that don't fit), and you can rename, reorder (drag a tab or use **Move page left/right**), duplicate and delete pages, with **Undo** after a delete. Each game starts with the **Overview** layout plus premade pages that each answer one driving question, such as "Am I braking too early?", with a hint on what to look for (Time loss when comparing, Car now, Corner phases, Balance, Braking, Traction, Energy in F1 25, and Racing line in Replay, which also turns on your personal line), with widgets in two columns that fill the dock from top to bottom under one section header. Editing Overview or a premade page edits your own copy and leaves the original alone; deleted premade pages come back with **Restore built-in pages**. AI Analysis always stays at the right and takes no room when closed. On phones, the page's panels stack with a page switcher. A dock button hides the panels so the 3D view fills the width.
- Docked analysis widgets now show live **Now** values at the replay position and **So far** values for the section up to it.
- The Sessions page now groups practice, qualifying and race into one event, with lap pace at a glance. Switch to **List** to see every recording on its own, and click its track to open the track page.
- Le Mans Ultimate sessions now rank recorded opponents by best lap alongside yours, with gaps, sectors and a class filter.
- Tracks and Cars pages: see everything you have driven, latest first, with your best lap, progress, every lap on a chart and new tracks to try. The pages no longer show setup counts, Forza spec tables, car comparison, F1 team profiles or tyre temperature guides.
- Track pages: switch between a venue's layouts from a menu beside the title.
- Explain during onboarding that RaceIQ records telemetry automatically in its own format, so you can turn off MoTeC recording in your games to reduce PC load.
- AI chats: hold a hands-free voice conversation in English, German, Spanish, French, Italian, Dutch or Portuguese, or play any reply aloud again, with speech processed on your computer and the speech model downloaded on first use.
- AI chats: larger, clearer text, a roomier message box, a one-line lap analysis bar that leaves more space for the conversation, starter questions in an empty chat, and time gained or lost per corner shown as a table in Replay and Compare.
- The home page and each game's home are redesigned: they open on your latest session, show how far each sector was from your best, and add distance, new personal bests, 16 weeks of activity and, per game, your best laps and most-driven cars.
- Overlays: Standings and Nearby in race order now also work in Assetto Corsa Competizione, iRacing and Le Mans Ultimate.
- Replay and Compare: the game's own track scene now has a daytime sky with clouds instead of a black background.
- Add a macOS installation guide to the user documentation.
- Track guides now cover Madrid in F1 25 and 26 alternate layouts, mostly in Assetto Corsa Evo and Le Mans Ultimate, instead of showing the main circuit's corners or nothing.
- Race Engineer in iRacing now calls faster and slower classes around you, rain, debris, your pace-car row, time remaining, fuel to the finish, and when you are close to the incident limit.

### Fixes

- Resizing Spectate and Replay panels quickly, such as by holding an arrow key, no longer loses the new sizes on reload.
- Swiping sideways on a trackpad no longer navigates back or forward out of the current page.
- Compare now measures corners and brake points at the same track position as Replay, instead of up to about 20 m off.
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

### Internal

- The backend now mixes all Race Engineer radio audio and streams it to the browser or the desktop app, which replaces the desktop app's hidden radio window.
- The Game overlay page now shows outside RaceIQ Desktop, with a notice to install it and a link to the release page; inside RaceIQ Desktop it tells you to run your game in borderless or windowed mode. It stays behind the `gameOverlays` flag.
- Storybook checks pass again: the Sessions stories now have an offline track outline.
- Lap analysis and 3D scene decoding now share one pool of up to four background workers instead of separate pools; `bun run bench:worker-pool` measures it.
- Run the live telemetry and recording path of every game on its own worker, with `RACEIQ_LIVE_WORKER=0` as a fallback (#679).
- Running tests or a typecheck beside `bun run dev` no longer stalls the app's requests or reloads the page.
- `bun run dev:tauri` now uses the worktree's `data/` directory instead of the installed app's, so worktrees no longer break each other's database.
- The 342 client unit tests now run in CI; nine that had gone out of date are fixed.
- A test's folder now decides its suite: `test/unit`, `test/integration` or `test/recording`. The `*-files.txt` lists and the `tooling` suite are gone, and `test:e2e:recordings` is now `test:recording`.
- The Le Mans Ultimate and Automobilista 2 tests no longer run twice in CI.
- The 40 recording test files now run on every push to `main`; four faulty tests are fixed.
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
