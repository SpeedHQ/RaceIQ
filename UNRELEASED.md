### Features

- Explain during onboarding that RaceIQ records telemetry automatically in its own format, so you can turn off MoTeC recording in your games to reduce PC load.
- AI chats: hold a hands-free voice conversation in English, German, Spanish, French, Italian, Dutch or Portuguese, or play any reply aloud again, with speech processed on your computer and the speech model downloaded on first use.
- AI chats: larger, clearer text, a roomier message box, a one-line lap analysis bar that leaves more space for the conversation, starter questions in an empty chat, and time gained or lost per corner shown as a table in Replay and Compare.

### Fixes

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

### Internal

- Run the live telemetry and recording path of every game on its own worker, with `RACEIQ_LIVE_WORKER=0` as a fallback (#679).
- `bun run dev:tauri` now uses the worktree's `data/` directory instead of the installed app's, so worktrees no longer break each other's database.
- The 342 client unit tests now run in CI; nine that had gone out of date are fixed.
- The 40 recording test files now run on every push to `main`; three outdated tests are fixed.
- `bun run test:shards` rejects test files and browser specs that no CI job would run.
- Every CI run now ends with one `CI result` check that fails when any needed job failed, was cancelled or did not run.
- Tooling tests that check affected-test selection no longer fail only on pushes to main.
- The slowest race strategy browser test now drives one lap per session instead of thirty, cutting it from about 100 seconds to under 20 with the same checks.
