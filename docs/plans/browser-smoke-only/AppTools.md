# AppTools checklist

One line per browser test. Tick a line only when the old test is gone or kept, and name the result:
`unit`, `integration`, `covered`, `dropped` or `journey`, then the path and test name.

## `apps/e2e/tests/seeded/chats/disposable-lifecycle.spec.ts`

- [x] 6: disposable Analyse and tune threads delete through production persistence → integration: `apps/backend/test/integration/routes/chats-delete.test.ts` "deleting an analyse chat…", "deleting a tune chat removes every generation of it and no other chat"; break: only the base thread deleted

## `apps/e2e/tests/seeded/chats/list-states.spec.ts`

- [x] 6: Chats route lists the seeded sessions of a game → unit: `apps/client/test/unit/chats-page.test.tsx` "lists this game's chats and opens each one where it was held"; break: compare route to laps
- [x] 22: Chats shows loading and error states from production list route → unit: `apps/client/test/unit/chats-page.test.tsx` "says it is loading, then that there are no chats", "a failed list shows the error instead of an empty page"; break: ignored `!res.ok`

## `apps/e2e/tests/seeded/chats/saved-workspace.spec.ts`

- [x] 5: saved Analyse and Compare chats open their AI workspaces without a provider → unit: `apps/client/test/unit/chats-page.test.tsx` "lists this game's chats and opens each one where it was held" and `packages/assistant-ui/test/unit/chat-panel.test.tsx` "saved replies show how long the model thought, but open no empty reasoning"; breaks: compare route to laps, ms shown as seconds

## `apps/e2e/tests/seeded/chats/streamed-setup.spec.ts`

- [x] 6: Setup chat submits a prompt and renders a streamed response → journey: kept, one happy path. Rest unit: `packages/assistant-ui/test/unit/chat-panel.test.tsx` (saved reasoning, usage, cost, compact); breaks: cost hidden, generations not re-read. Send button position dropped (D2)

## `apps/e2e/tests/seeded/dev-tools/ac-evo.spec.ts`

- [x] 6: developer AC Evo raw inspector decodes replay telemetry values → unit: `apps/client/test/unit/raw-telemetry-page.test.tsx` "AC Evo shows the decoded fields, the offset check and the bytes of each memory page"; break: verify URL to raw. Decoding covered by `apps/backend/test/integration/routes/e2e-migrated-dev-routes.test.ts`

## `apps/e2e/tests/seeded/dev-tools/engineer-replay-opponents.spec.ts`

- [x] 44: ACC replay shares sorted player-focused standings, source loss, and timeline clearance → unit: `packages/live-engineer/test/unit/ui/engineer-replay-page.test.tsx` "ACC standings follow the replayed frame through every loss of the opponent source", "the page leaves room for the timeline that stays over its last row" and `apps/client/test/unit/acc-opponent-standings.test.tsx` "shows every car on request, player marked, and goes back to the focused view"; breaks: always frame 0, no clearance, no sort. Pixel overlap dropped (D2)
- [x] 94: late replay response cannot replace changed ${selection} selection → unit: `packages/live-engineer/test/unit/ui/engineer-replay-page.test.tsx` "a replay that arrives late cannot replace the newly chosen session" / "game"; break: no request guard
- [x] 129: replay audio cancels a pending render and stops playing audio on mute and unmount → unit: same file "muting cancels a callout still being made and stops one that plays, as does leaving the page"; breaks: no abort signal, no abort on unmount

## `apps/e2e/tests/seeded/dev-tools/server-import.spec.ts`

- [x] 8: developer disconnect control closes only isolated browser clients → unit: `packages/backend-core/test/unit/runtime/websocket-manager.test.ts` "a simulated server restart closes every client with its reason"; break: close without code and reason. Route: integration `apps/backend/test/integration/routes/e2e-migrated-dev-routes.test.ts` "POST /api/dev/disconnect closes every client as a server restart would"; break: route does not disconnect clients
- [x] 23: developer dump import saves a lap through the production pipeline and cleans imported state → integration: `apps/backend/test/integration/routes/dev-import-dump.test.ts` "a dump saves its laps through the live pipeline", "refuses a file with …"; breaks: ownership check off, wrong lap ids returned. Panel unit: `apps/client/test/unit/import-dump-panel.test.tsx`; break: lap number used as lap id in the link

## `apps/e2e/tests/seeded/dev-tools/viewer-state.spec.ts`

- [x] 6: developer recording viewer loads source packets and scrubs values → unit: `packages/settings/test/unit/e2e-viewer.test.tsx` "draws a recording, reads the speed at the scrubbed packet and narrows to one lap"; break: scrub index ignored lap start
- [x] 46: developer state pause and resume controls update state view → unit: `apps/client/test/unit/dev-state-viewer.test.tsx` "pausing keeps the shown server state until it is resumed"; break: no pause check

## `apps/e2e/tests/seeded/live/channels.spec.ts`

- [x] 17: ${game.name} live channels${reconnects ? " and reconnect" : ""} use committed recording → unit + integration. Reconnect: `apps/client/test/unit/websocket-reconnect.test.tsx` "a server restart clears the live data, then the app reconnects and asks for the same channels" (breaks: no reconnect, no resubscribe). iRacing: `apps/client/test/unit/iracing-live-dashboard.test.tsx` (break: no freshness check). Raw values: `apps/client/test/unit/raw-telemetry-page.test.tsx`. Status label: covered by `connection-status-logic.test.ts`. Dashboard values: covered by `apps/client/test/unit/telemetry-capabilities-ui.test.ts`. Frames per game: integration `apps/backend/test/integration/routes/e2e-migrated-dev-routes.test.ts` "%s sends clients moving semantic frames and raw packets" (Forza, ACC, AC Evo, iRacing); break: every frame repeats the first packet. F1: `apps/e2e/tests/smoke/journey.spec.ts`

## `apps/e2e/tests/seeded/live/driver-risk.spec.ts`

- [x] 118: relative widget shows a coloured risk marker per graded neighbour and none when untracked → unit: `packages/overlays/test/unit/overlay-widgets/driver-risk-markers.test.tsx` "each graded neighbour carries its risk level, and an untracked game shows none"; break: untracked shown as clean
- [x] 142: radar draws risk rings for low, medium and high cars only → unit: same file "the radar rings only cars with a raised risk, and its outer circle follows the range"; break: ring for every car. Pixel colours dropped (D2)

## `apps/e2e/tests/seeded/live/lap-pace.spec.ts`

- [x] 78: lap pace panel shows neighbour, player and fastest lap values with derived label → unit: `packages/overlays/test/unit/lap-pace-panel.test.tsx` "shows the cars around the player, signed deltas and the fastest lap of the class", "labels times RaceIQ measured…"; breaks: delta sign, derived label
- [x] 118: lap pace panel is hidden when no pace data exists → unit: same file "disappears when no car has a lap time"; break: no empty check

## `apps/e2e/tests/seeded/live/race-engineer-answers.spec.ts`

- [x] 54: S4 S11 questions without a session, without a speech model, with the radio off, without a provider and with a failing one say what is wrong → unit: `packages/live-engineer/test/unit/ui/ask-engineer-panel.test.tsx` (4 tests; breaks: no-session problem, speech setup hidden) + covered by `apps/backend/test/integration/live-engineer/race-engineer-conversation.test.ts` "a question without a live session fails and says so", "provider failures have their own message, and a missing provider is told apart", "a muted radio, a missing radio and a missing voice leave the answer as text"
- [x] 93: S1 S9 the acknowledgement plays before a slow model answers, and a long answer stops at three sentences → covered: `apps/backend/test/integration/live-engineer/race-engineer-conversation.test.ts` "the acknowledgement plays before the model answers, and its wording rotates", "answers stop at three sentences or 400 characters whatever the provider sends"
- [x] 109: S3 a second question replaces the first → covered: `apps/backend/test/integration/live-engineer/race-engineer-conversation.test.ts` "a new question replaces the pending one and ignores its late output and statuses". Lacked item unit: `ask-engineer-panel.test.tsx` "an accepted question leaves the box, and one typed while it was sent stays"; break: box always cleared
- [x] 131: S10 his own model answers instead of AI Chat's, and three slow answers bring up a warning → unit: `packages/settings/test/unit/engineer-slow-model.test.tsx` "slow answers advise a faster model for as long as the server calls the model slow"; break: `modelSlow` ignored. Covered: `apps/backend/test/integration/live-engineer/race-engineer-conversation.test.ts` "three slow answers flag the model until another one is chosen", `packages/assistant/test/unit/race-engineer-feature.test.ts` "race engineer uses its own provider and model when set"
- [x] 147: S6 S14 one lap is not enough to compare, and a lap that just began says so while the last one can be read → integration: `apps/backend/test/integration/live-engineer/race-engineer-recorded-answers.test.ts` "one lap is not enough to compare, and a lap that just began says so while the last one can be read"; break: too few laps answered as an empty comparison. Recorded bytes needed: expected values come from the game, not from RaceIQ's parser (E4); drives the pipeline directly, no server.
- [x] 164: S1 S7 S8 S12 S13 S14 answers match the game's own bytes → integration: `apps/backend/test/integration/live-engineer/race-engineer-recorded-answers.test.ts` "position, gaps, pace, history and trace match the game's own bytes"; break: invalid laps counted in the average. Recorded bytes needed: expected values come from the game, not from RaceIQ's parser (E4); drives the pipeline directly, no server.
- [x] 226: S16 S17 a corner against a rival matches both cars' own distances → integration: `apps/backend/test/integration/live-engineer/race-engineer-recorded-answers.test.ts` "a corner against a rival matches both cars' own distances"; break: loss sign swapped. Recorded bytes needed: expected values come from the game, not from RaceIQ's parser (E4); drives the pipeline directly, no server.
- [x] 258: S5 S6 S15 sector losses rank as the game timed them, unknown corners are asked about, and balance names corner and phase → integration: `apps/backend/test/integration/live-engineer/race-engineer-recorded-answers.test.ts` "sector losses rank as the game timed them, unknown corners are asked about, and balance names corner and phase"; break: losses ranked the wrong way round. Recorded bytes needed: expected values come from the game, not from RaceIQ's parser (E4); drives the pipeline directly, no server.
- [x] 297: S4 a model that stalls times out, and callouts go on → covered: `apps/backend/test/integration/live-engineer/race-engineer-conversation.test.ts` "a model that takes too long ends in a timeout, but speaking a finished answer does not"
- [x] 307: S3 S8 a new session cancels the question; qualifying has no gaps → covered: `apps/backend/test/integration/live-engineer/race-engineer-conversation.test.ts` "a session change ends the question and clears the memory". Qualifying: integration `apps/backend/test/integration/live-engineer/race-engineer-recorded-answers.test.ts` "qualifying names the car ahead but has no gap to it"; break: an unknown gap reported as 0
- [x] 328: S8 S12 a game without rival data says so and still reads the car → covered: `apps/backend/test/unit/live-strategy/engineer-queries.test.ts` "a game without rival data still answers about the player"; Forza bytes: integration `apps/backend/test/integration/live-engineer/race-engineer-recorded-answers.test.ts` "a game without rival data says so and still reads the car"; break: Forza position lost

## `apps/e2e/tests/seeded/live/race-engineer-callouts.spec.ts`

- [x] 62: S2 S13 a question changes no callout, never talks over one, and the page playing the radio can close at any time → covered: `apps/backend/test/integration/live-engineer/race-engineer-conversation.test.ts` "a callout during the acknowledgement stops it at once…", "a callout during a sentence restarts that sentence, not the answer", "a callout between sentences holds the next one"; `apps/backend/test/integration/radio-worker/radio-stream.test.ts` "one client gets the audio…" (playing page closes, next takes over); `apps/backend/test/unit/live-strategy/engineer-queries.test.ts` "position history keeps the newest 30 laps and says what is missing". Three-server audio comparison dropped (D2)

## `apps/e2e/tests/seeded/raw/ac-evo.spec.ts`

- [x] 5: Assetto Corsa EVO raw exposes parsed, fields, verify, hex, and data tabs → unit: `apps/client/test/unit/raw-telemetry-page.test.tsx` "AC Evo shows the decoded fields, the offset check and the bytes of each memory page", "AC Evo says when its memory cannot be read"; break: verify URL to raw

## `apps/e2e/tests/seeded/raw/catalog.spec.ts`

- [x] 86: ${game.name} raw telemetry presents catalog metadata → unit: `apps/client/test/unit/raw-telemetry-page.test.tsx` "…asks for raw packets only while the page is open and follows each new one", "a packet from another game is not shown as this game's data"; breaks: no unsubscribe, no game check. Catalog metadata: covered by `apps/client/test/unit/raw-telemetry-catalog.test.tsx`
