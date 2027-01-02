/** Browser specs that stay: one file and one happy path per main user journey. See docs/contributing/tests.md. */
const JOURNEYS: Record<string, string> = {
  "apps/e2e/tests/seeded/chats/streamed-setup.spec.ts": "Ask for setup advice in a chat",
  "apps/e2e/tests/seeded/dash/replay.spec.ts": "Watch live data on a dashboard",
  "apps/e2e/tests/seeded/driver/profile.spec.ts": "Read a driver profile",
  "apps/e2e/tests/seeded/live/race-engineer-answers.spec.ts": "Ask the Race Engineer a question",
  "apps/e2e/tests/seeded/live/screen-standings.spec.ts": "Read the standings board from the screen",
  "apps/e2e/tests/seeded/routes/health.spec.ts": "Open every page of a game",
  "apps/e2e/tests/tunes/ac-evo.spec.ts": "Create, edit and delete a setup",
  "apps/e2e/tests/tunes/experiments.spec.ts": "Open an experiment started from a setup",
  "packages/cars-catalogue/test/e2e/cars.spec.ts": "Browse cars",
  "packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts": "Compare with a Le Mans Ultimate opponent",
  "packages/lap-replay/test/e2e/compare/spectate.spec.ts": "Watch two laps in 3D",
  "packages/online/test/e2e/online.spec.ts": "Connect RaceIQ Online and choose what to share",
  "packages/overlays/test/e2e/overlay-layout.spec.ts": "Arrange an overlay",
  "packages/overlays/test/e2e/overlay-widgets.spec.ts": "Drive with an overlay open",
  "packages/paint-shop/test/e2e/paint-shop.spec.ts": "Paint a car by hand and with the AI",
  "packages/race-strategy/test/e2e/live-quick-plan.spec.ts": "Make a quick plan during a race",
  "packages/race-strategy/test/e2e/race-strategist.spec.ts": "Ask the race strategist for a plan",
  "packages/race-strategy/test/e2e/stint-strategy.spec.ts": "Compare the stints of a session",
  "packages/session-analyse/test/e2e/group-review.spec.ts": "Review a session and replay its best lap",
  "packages/sessions-page/test/e2e/lifecycle.spec.ts": "Delete a session",
  "packages/setups/test/e2e/f1-lifecycle.spec.ts": "Run an F1 experiment from start to archive",
  "packages/tracks-catalogue/test/e2e/tracks.spec.ts": "Find a driven track",
};

export function journeyErrors(specs: ReadonlyMap<string, number>, journeys = JOURNEYS): string[] {
  const errors: string[] = [];
  for (const [spec, tests] of specs) {
    if (!(spec in journeys)) errors.push(`${spec}: not a listed journey. Write a unit test instead, or add the journey to apps/e2e/config/journeys.ts`);
    else if (tests !== 1) errors.push(`${spec}: holds ${tests} tests, but a journey is one happy path. Move the rest to unit tests`);
  }
  for (const listed of Object.keys(journeys)) {
    if (!specs.has(listed)) errors.push(`${listed}: listed in apps/e2e/config/journeys.ts but does not exist; remove it`);
  }
  return errors;
}
