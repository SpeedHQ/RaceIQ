# AppShell checklist

One line per browser test. Tick a line only when the old test is gone or kept, and name the result:
`unit`, `integration`, `covered`, `dropped` or `journey`, then the path and test name.

## `apps/e2e/tests/fresh-install/fresh-install.spec.ts`

- [x] 61: user steps through wizard and lands on home page → covered: journey `apps/e2e/tests/smoke/first-run.spec.ts` "a new driver finishes the setup wizard and reaches the home page"; access step unit `packages/settings/test/unit/access-setup-form.test.tsx` "setup asks for a password or an explicit choice to go without"; break: `exposureConfirmed: false`. The width checks are dropped (D2)
- [x] 179: replaying the wizard keeps the default recording folder → unit `packages/settings/test/unit/recording-location.test.tsx` "finishing setup saves only that it is done and leaves the recording folder alone"; break: also send `recordingDirectory`; "setup saves the chosen recording frequency"; break: always save 100 Hz
- [x] 206: ${prefix} tracks and cars pages list the catalog before any driving → covered `apps/client/test/unit/tracks-logbook.test.tsx` "a failed request offers a retry, and without driving the new venues still show" and `apps/client/test/unit/cars-logbook.test.tsx` "a failed request offers a retry, and without driving the catalogue still shows" (LmuCarsTracks group)
- [x] 226: sidebar navigation selects games and persists collapse → unit `apps/client/test/unit/app-sidebar.test.tsx` "choosing another game opens the same page of that game, and hidden games are not offered"; break: always open the game root; "a game page links every page of its game, and only those the game supports"; break: no feature filter; "the sidebar can be folded, and folded links name themselves on hover"; break: `onCollapsedChange(collapsed)`; persistence `packages/client-platform/test/unit/use-local-storage.test.tsx` "a stored choice survives a reload, and unreadable data gives the default"; break: no `setItem`
- [x] 262: dash catalogue lists dashboards → unit `apps/client/test/unit/dash-catalogue.test.tsx` "both dashes are offered, with a code for the address that is served on the network"; break: share any address
- [x] 272: overlays button switches the sidebar to overlay pages → unit `apps/client/test/unit/app-sidebar.test.tsx` "overlay pages list the overlay pages instead of games"; break: ignore the `gameOverlays` flag; `apps/client/test/unit/shared-routes.test.ts` "the overlays entry opens the dashboards"; break: redirect to streaming; empty dashes `apps/client/test/unit/dash-catalogue.test.tsx` "a dash without live data says what it waits for"; break: ignore the missing track
- [x] 301: dashboard passwords support login, logout, change, disable and authenticated WebSockets → unit `packages/settings/test/unit/access-setup-form.test.tsx` "a password must be long enough and typed twice, and can be shown"; break: no minimum length; "disabling the password needs the current one and says that access is open"; break: do not require it; `apps/client/test/unit/login-screen.test.tsx`; break: ignore the failed answer; `apps/client/test/unit/root-navigation.test.tsx` "a visitor finishes setup, then login, then the welcome before a page opens"; break: no login redirect; `packages/client-platform/test/unit/dashboard-auth.test.ts` "an access answer that was on its way during a password change is asked again"; break: no generation count; server and WebSocket covered by `apps/backend/test/integration/runtime/dashboard-auth.test.ts`. The form width check is dropped (D2)
- [x] 412: dashboard sharing shows active LAN links and copies them without credentials → unit `packages/settings/test/unit/dashboard-sharing.test.tsx` "only an active address on the local network is shared"; break: also share the tailnet; "a server that listens everywhere shares every local network address and mentions the password"; break: ignore `0.0.0.0`; "nothing is shared while only this computer is served"; "a link is copied with or without clipboard access, and a failure is reported"; break: ignore a failed copy command
- [x] 495: setup wizard applies native recording-folder choices immediately and safely → unit `packages/settings/test/unit/recording-location.test.tsx` "setup cannot continue while a folder is chosen or moved, and moves it at once"; break: ignore the open picker; ignore the running move; "closing the folder picker moves nothing"; break: no null check; "an unusable folder is reported and moves nothing"; break: skip the check before the move; server covered by `apps/backend/test/integration/routes/recording-directory.test.ts`

## `apps/e2e/tests/fresh-install/onboarding-migration-recovery.spec.ts`

- [x] 99: reload at Welcome exposes same-destination retry and blocks navigation until complete → unit `packages/settings/test/unit/recording-location.test.tsx` "Welcome: a half-finished organization blocks setup until the retry succeeds"; break: retry with an empty folder
- [x] 111: pending recordings require organization before onboarding can continue → unit `packages/settings/test/unit/recording-location.test.tsx` "unorganized recordings block setup, also after the question is closed"; break: ignore the file count
- [x] 141: Storage step exposes same-destination retry → unit `packages/settings/test/unit/recording-location.test.tsx` "Storage: a half-finished organization blocks setup until the retry succeeds"; break: retry with an empty folder
- [x] 161: recording folder path copy falls back when Clipboard API is absent or rejected → unit `packages/settings/test/unit/recording-location.test.tsx` "the folder path is copied with or without clipboard access, and a failure is reported"; break: ignore the failure

## `apps/e2e/tests/fresh-install/recording-location-migration.spec.ts`

- [x] 5: an empty recording folder does not show a migration dialog → unit `packages/settings/test/unit/recording-location.test.tsx` "the app asks to organize recordings only when there are any"; break: always ask

## `apps/e2e/tests/recording/demo.spec.ts`

- [x] 27: record demo render → journey (demo video recorder, not a regression test); kept unchanged

## `apps/e2e/tests/seeded/dash/catalogue.spec.ts`

- [x] 9: dashboard catalogue selects detected interfaces but shares only active listeners → unit `apps/client/test/unit/dash-catalogue.test.tsx` "an address that is not served gets no code but a way to the access settings"; break: offer the tailnet; make a code for an inactive address; "a saved host name replaces the network address, with the origin it needs"; break: save the raw text; "without a network interface there is no address to choose"
- [x] 81: dashboard catalogue links select each combination and survive reload → unit `apps/client/test/unit/dash-catalogue.test.tsx` "both dashes are offered, with a code for the address that is served on the network"; break: share any address; addresses `apps/client/test/unit/shared-routes.test.ts`; opening combo-1 and combo-2 stays in the replay journey

## `apps/e2e/tests/seeded/dash/live-mode.spec.ts`

- [x] 5: shared live routes resolve without game-specific URL prefixes → unit `apps/client/test/unit/shared-routes.test.ts` "/live/pit is its own page, not a page of a game"; break: rename the route

## `apps/e2e/tests/seeded/dash/radio-playback.spec.ts`

- [x] 122: proximity beep preview plays through the backend stream once a gesture allows sound → dropped (D2): browser audio permission
- [x] 145: radio audio is relayed when the direct port is blocked → covered `packages/live-engineer/test/unit/ui/radio-audio-player.test.ts` "stays on the main socket when the direct port is ..." and `apps/backend/test/integration/radio-worker/radio-stream.test.ts`
- [x] 185: a volume change plays a test line on one page while every page learns that the radio is speaking → unit `packages/live-engineer/test/unit/ui/sound-settings.test.tsx` "a new radio volume is saved, then heard once at that volume"; break: test another volume; streaming to one page covered by `apps/backend/test/integration/radio-worker/radio-stream.test.ts`
- [x] 214: streamed audio keeps playing across a callout toggle and opening settings → unit `packages/live-engineer/test/unit/ui/radio-audio.test.tsx` "callout toggles keep the same player and socket, and leaving the page closes them"; break: effect without a dependency list; and `apps/client/test/unit/global-pages.test.tsx` "changing callouts, opening settings and changing page keep the one radio connection"; break: remount `RadioAudio` when settings open; mount it only while a callout is on. Audible browser playback is dropped (D2)
- [x] 251: Race Engineer settings report the speech engine and keep the chosen callout language → unit `packages/live-engineer/test/unit/ui/sound-settings.test.tsx` "a missing speech program is named, and the callout language can still be chosen"; break: show the reason code; save nothing

## `apps/e2e/tests/seeded/dash/replay.spec.ts`

- [x] 12: dash/fm-2023 replay binds combo-1 values and combo-2 track flow → journey `apps/e2e/tests/seeded/dash/replay.spec.ts`; kept unchanged

## `apps/e2e/tests/seeded/driver/ai-advice.spec.ts`

- [x] 12: E14 valid advice sits on its fault and invalid runs keep the good one → unit `apps/client/test/unit/driver-profile-page.test.tsx` "advice sits on its fault, and a failed run keeps the last good summary"; break: ignore the error of the latest run; server covered by `apps/backend/test/integration/driver-profile/runner.test.ts`
- [x] 56: E15 old runs read as out of date and stale advice is hidden → unit `apps/client/test/unit/driver-profile-page.test.tsx` "an old summary reads as out of date, and advice for a fault that is gone is hidden"; break: treat every summary as current; give advice to any fault

## `apps/e2e/tests/seeded/driver/error-state.spec.ts`

- [x] 9: E7 overview and analysis failures stay in their section and retry → unit `apps/client/test/unit/driver-profile-page.test.tsx` "a failed overview stays in its section and can be loaded again"; break: hide the failure; "a stopped lap analysis is reported until a later run succeeds, and one bad page does not stop the rest"; break: do not count failed laps; hide the failure
- [x] 59: E12 Details shows measurements and keeps its failure inside → unit `apps/client/test/unit/driver-profile-page.test.tsx` "failed details stay inside Details"; break: hide the failure; "Details shows the measurements it loads"

## `apps/e2e/tests/seeded/driver/leave-to-home.spec.ts`

- [x] 5: Leaving a game page for Home while auth is pending keeps the game page alive → unit `apps/client/test/unit/root-navigation.test.tsx` "the shell keeps the shown page's address until the next page is ready"; break: read `state.location`

## `apps/e2e/tests/seeded/driver/overview.spec.ts`

- [x] 27: E2 both windows give exact scores, changes, strength and next → unit `apps/client/test/unit/driver-profile-cards.test.tsx` "strength and next name their trait, its change and its most frequent fault"; break: show the strength trait as next; scores covered by `apps/backend/test/integration/driver-profile/overview-route.test.ts`
- [x] 51: E3 current laps only read as new → unit `apps/client/test/unit/driver-profile-cards.test.tsx` "each trait is read out with its score and change, or with the reason it has none"; break: no "New" for a trait without an earlier score; "strength and next name their trait, its change and its most frequent fault"
- [x] 65: E4 analysing remaining laps shows progress and raises coverage → unit `apps/client/test/unit/driver-profile-page.test.tsx` "analysing the remaining laps shows progress, then the new coverage"; break: never report running
- [x] 92: E5 a game with no laps shows an empty state without zero scores → unit `apps/client/test/unit/driver-profile-cards.test.tsx` "a driver without laps, or without recent laps, gets an explanation instead of zero scores"; break: ignore the lap window; "strength and next name their trait, its change and its most frequent fault"
- [x] 106: E6 racecraft is measured for F1 25 and unsupported elsewhere → unit `apps/client/test/unit/driver-profile-cards.test.tsx` "each trait is read out with its score and change, or with the reason it has none"; break: give every trait the same reason; measuring covered by `apps/backend/test/integration/driver-profile/overview-route.test.ts`
- [x] 117: E8 switching game during a request shows only the new game → unit `apps/client/test/unit/driver-profile-page.test.tsx` "an answer for the previous game never replaces the game on screen"; break: query key without the game
- [x] 143: E9 pending sessions show a still-updating note → unit `apps/client/test/unit/driver-profile-cards.test.tsx` "sessions that are not counted yet are announced"; break: always show it
- [x] 150: E10 mobile width keeps analysis and Details reachable by keyboard → dropped (D2): layout at mobile width
- [x] 169: E11 faults rank by measured loss, with one consistency value and one AI status → unit `apps/client/test/unit/driver-profile-cards.test.tsx` "faults keep the server's order, and only measured time loss is shown"; break: always print a time loss; `apps/client/test/unit/driver-profile-page.test.tsx` "without a provider the page says so once and cannot refresh the summary"; break: ignore `configured`
- [x] 190: E13 old laps only, then laps without faults → unit `apps/client/test/unit/driver-profile-cards.test.tsx` "no faults reads differently for clean laps and for laps that were never analysed"; break: use the eligible lap count; "a driver without laps, or without recent laps, gets an explanation instead of zero scores"; break: ignore the lap window
- [x] 216: E16 graph shape, reasons, previous outline and strength copy follow the measured traits → unit `apps/client/test/unit/driver-profile-cards.test.tsx` "the graph has one corner per measured trait and an outline only when every trait has an earlier score"; break: outline for any earlier score; graph from two traits

## `apps/e2e/tests/seeded/driver/profile.spec.ts`

- [x] 11: E1 ${game.name} Driver profile matches the overview API → journey `apps/e2e/tests/seeded/driver/profile.spec.ts` "a driver reads their profile and opens their laps" (FM23 only); other games unit `apps/client/test/unit/driver-profile-page.test.tsx` "...: the lap button opens the game's sessions and distance follows the unit setting"; break: link without the game; `apps/client/test/unit/driver-profile-cards.test.tsx` "the career record shows laps, circuits, wheel time and distance"; break: seconds as minutes

## `apps/e2e/tests/seeded/landing/landing.spec.ts`

- [x] 15: global landing cards, period filters, and recent sessions navigate → unit `apps/client/test/unit/home-page.test.tsx` "home links every game that is not hidden"; break: ignore hidden games; "the period starts on this week, and another one asks for its own range"; break: start on today; "a recent session opens its debrief"; "a session that is still processed cannot be opened"; break: always open. Sessions without valid laps: `packages/session-analyse/test/unit/analyse-route.test.tsx` "a session with only invalid laps says so and loads no telemetry"; break: `showsNoValidLaps` returns `false` (Sessions group)
- [x] 67: ${game.name} dashboard is healthy, hides unsupported features and its recap navigates to session laps → unit `apps/client/test/unit/home-page.test.tsx` "...: the latest session offers its analysis and its best lap's replay"; break: ignore the best lap; "a free-roam run opens its replay and has no analysis"; break: ignore the run; unsupported features `apps/client/test/unit/app-sidebar.test.tsx` "a game page links every page of its game, and only those the game supports"; best lap covered by `packages/backend-core/test/unit/lap-analysis/recap/core-pace.test.ts`
- [x] 142: landing presents empty state when game has no recorded sessions → unit `apps/client/test/unit/home-page.test.tsx` "a game without laps in the period says so"; break: never empty
- [x] 161: landing recovers after dashboard API error → unit `apps/client/test/unit/home-page.test.tsx` "a failed load is reported and the next successful one replaces it"; break: ignore the error

## `apps/e2e/tests/seeded/routes/health.spec.ts`

- [x] 18: Global — ${route.label} (${route.path}) → unit `apps/client/test/unit/global-pages.test.tsx` "/, /live, /live/pit, /dev, /overlay, /overlays/{dashboards,streaming,game,combo-1,combo-2} renders inside the app"; break: throw while rendering, once per page; addresses `apps/client/test/unit/shared-routes.test.ts`
- [x] 33: ${gameName} — seeded routes → journey `apps/e2e/tests/seeded/routes/health.spec.ts` "every F1 25 page opens"; other games dropped (plan: one game)
