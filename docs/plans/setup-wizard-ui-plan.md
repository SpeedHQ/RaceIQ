# Setup wizard: UI plan

Approved design: Live preview. A full-window welcome screen with the 3D demo scene, then one question per step on the left and what it changes on the right. UI only: existing endpoints and settings, no server, data or setting changes, so there is no shared contract.

## Behaviour

- **W1 Welcome.** Fills the window: 3D demo scene, RaceIQ logo, version, "The complete sim racing companion.", four features (Live telemetry, Lap analysis, Race Engineer, Overlays), language and **Get Started**. Changing the language changes the page at once and is kept, before and after access is set up, as today. Race Engineer is left out while its feature flag is off.
- **W2 Scene.** The app's own `CarWireframe` with `DEMO_CAR` plays the demo lap with a slowly circling camera on plain black. The page is usable before it loads and when it fails or there is no GPU. It stops and frees its resources on leaving the welcome screen, pauses in a hidden tab, and shows a still frame with reduced motion.
- **W3 Steps.** Same steps, order, saving and rules as today: Access & security, Profile, Wheel, Units, Sound, Race Engineer (feature flag), Startup, Recording, Storage, Finish. Left card: step count, title, help, controls, Back and Next in a fixed place. Right card: preview that follows the choice. Upgrades start at Access & security.
- **W4 Previews** use the current choice and never look like live data: sign-in page, exported lap name, live wheel, units, sound, radio calls, startup, recording, storage, game check.
- **W5 Race Engineer.** Switches for Race Engineer and Spotter (`radioRaceEngineerEnabled`, `radioSpotterEnabled`), voice pack install, then the voice picker with the voices of the installed pack. The picker keeps its place and says why it is disabled until the pack is there. Nothing installs by itself. The button says "Skip for now" only while both are off and no pack is installed.
- **W6 Finish.** Shows whether a game is sending data: waiting, or connected as soon as data arrives, with setup help per game. Finish always works. Links to Discord and GitHub stay.
- **W7 Fit.** No page scroll and no moving buttons from 1280x800 up. Below 1000px workspace width the preview goes under the question; on phones Back and Next stay in reach. No sideways scroll at 390px.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Settings are locked until access is saved | Welcome uses only what works before sign-in; scene needs no protected request | W1, W2 |
| Password already set, or wizard reopened from Settings | Access step says it is configured | W3 |
| Old recordings must move first | Existing notice and lock stay on every step | W3 |
| Folder move, folder choice or pack install running | Back and Next locked, as today | W3, W5 |
| Pack install fails or voices cannot load | Existing error text with Retry; Next still works | W5 |
| Switch on without a pack | Kept, with a line that voices are needed | W5 |
| App language has no voice pack | Pack of the resolved callout language | W5 |
| Saving a switch or voice fails | Error text, control returns to the saved value | W5 |
| Data arrived before the last step | Connected right away | W6 |
| Scene or demo lap fails | Plain black, no error shown | W2 |

## Tasks

- **S1** `packages/settings/ui/onboarding/**` and the voice step in `packages/live-engineer/ui/settings`: shell, welcome layout, steps, previews, messages in English, tests, one story.
- **S2** Demo scene component in `apps/client`, passed in by the onboarding route; demo lap cut to one camera circle with only the channels the scene reads.
- **S3** Languages, `DESIGN.md`, user guides, `UNRELEASED.md`.

## Verification

Component tests in `packages/settings/test/unit` for W1 and W3 to W6 and in `apps/client/test/unit` for W2, extending existing files. The first-run browser journey is updated, not extended. W2 and W7 are checked in the running app at 1671x1306, 1440x900, 1280x800, 1000 and 390 on a new data folder.
