/** Browser specs that stay: one file and one happy path per main user journey. See docs/contributing/testing.md. */
const JOURNEYS: Record<string, string> = {
  "apps/e2e/tests/seeded/chats/streamed-setup.spec.ts": "Ask for setup advice in a chat",
  "apps/e2e/tests/seeded/dash/replay.spec.ts": "Watch live data on a dashboard",
  "apps/e2e/tests/seeded/driver/profile.spec.ts": "Read a driver profile",
  "apps/e2e/tests/seeded/live/race-engineer-answers.spec.ts": "Ask the Race Engineer a question",
  "apps/e2e/tests/seeded/routes/health.spec.ts": "Open every page of a game",
  "apps/e2e/tests/tunes/ac-evo.spec.ts": "Create, edit and delete a setup",
  "apps/e2e/tests/tunes/experiments.spec.ts": "Open an experiment started from a setup",
  "packages/cars-catalogue/test/e2e/cars.spec.ts": "Browse cars",
  "packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts": "Compare with a Le Mans Ultimate opponent",
  "packages/overlays/test/e2e/overlay-layout.spec.ts": "Arrange an overlay",
  "packages/overlays/test/e2e/overlay-widgets.spec.ts": "Drive with an overlay open",
  "packages/race-strategy/test/e2e/live-quick-plan.spec.ts": "Make a quick plan during a race",
  "packages/race-strategy/test/e2e/race-strategist.spec.ts": "Ask the race strategist for a plan",
  "packages/race-strategy/test/e2e/stint-strategy.spec.ts": "Compare the stints of a session",
  "packages/session-analyse/test/e2e/group-review.spec.ts": "Review a session and replay its best lap",
  "packages/sessions-page/test/e2e/lifecycle.spec.ts": "Delete a session",
  "packages/setups/test/e2e/f1-lifecycle.spec.ts": "Run an F1 experiment from start to archive",
  "packages/tracks-catalogue/test/e2e/tracks.spec.ts": "Find a driven track",
};

/**
 * Browser specs written before the rule, with the number of tests each may still hold. Only remove or lower entries;
 * docs/plans/browser-smoke-only-plan.md says where their tests go.
 */
const UNMIGRATED: Record<string, number> = {
  "apps/e2e/tests/seeded/analyse/core-flow.spec.ts": 1,
  "apps/e2e/tests/seeded/analyse/cross-game.spec.ts": 6,
  "apps/e2e/tests/seeded/analyse/outdated-report.spec.ts": 3,
  "apps/e2e/tests/seeded/analyse/qwen-ai.spec.ts": 4,
  "apps/e2e/tests/seeded/analyse/racing-line.spec.ts": 7,
  "apps/e2e/tests/seeded/analyse/states.spec.ts": 1,
  "apps/e2e/tests/seeded/analyse/telemetry.spec.ts": 1,
  "apps/e2e/tests/seeded/analyse/wheels-off-track.spec.ts": 1,
  "apps/e2e/tests/seeded/compare/ai-panel-design.spec.ts": 1,
  "apps/e2e/tests/seeded/compare/base-flow.spec.ts": 1,
  "apps/e2e/tests/seeded/compare/channels.spec.ts": 2,
  "apps/e2e/tests/seeded/compare/chart-zoom.spec.ts": 1,
  "apps/e2e/tests/seeded/compare/game-cases.spec.ts": 2,
  "apps/e2e/tests/seeded/compare/interactions.spec.ts": 1,
  "apps/e2e/tests/seeded/compare/stale-report.spec.ts": 1,
  "packages/lap-replay/test/e2e/analyse/corner-actions-compare.spec.ts": 1,
  "packages/lap-replay/test/e2e/analyse/corner-actions.spec.ts": 3,
  "packages/lap-replay/test/e2e/analyse/dock-edit.spec.ts": 21,
  "packages/lap-replay/test/e2e/analyse/mobile.spec.ts": 1,
  "packages/lap-replay/test/e2e/analyse/panel-stack.spec.ts": 1,
  "packages/lap-replay/test/e2e/analyse/progressive-replay.spec.ts": 7,
  "packages/lap-replay/test/e2e/analyse/spectate-cold-frame.spec.ts": 2,
  "packages/lap-replay/test/e2e/analyse/tab-order.spec.ts": 1,
  "packages/lap-replay/test/e2e/analyse/time-loss.spec.ts": 10,
  "packages/lap-replay/test/e2e/analyse/workspace.spec.ts": 5,
  "packages/lap-replay/test/e2e/compare/evo-car.spec.ts": 1,
  "packages/lap-replay/test/e2e/compare/f1-car.spec.ts": 1,
  "packages/lap-replay/test/e2e/compare/fm-scene.spec.ts": 3,
  "packages/lap-replay/test/e2e/compare/lmu-scene.spec.ts": 2,
  "packages/lap-replay/test/e2e/compare/spectate-analytics.spec.ts": 3,
  "packages/lap-replay/test/e2e/compare/spectate-cache.spec.ts": 1,
  "packages/lap-replay/test/e2e/compare/spectate-camera.spec.ts": 4,
  "packages/lap-replay/test/e2e/compare/spectate-data.spec.ts": 4,
  "packages/lap-replay/test/e2e/compare/spectate-field.spec.ts": 10,
  "packages/lap-replay/test/e2e/compare/spectate-focus.spec.ts": 3,
  "packages/lap-replay/test/e2e/compare/spectate-insights.spec.ts": 1,
  "packages/lap-replay/test/e2e/compare/spectate-native-camera.spec.ts": 1,
  "packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts": 9,
  "packages/lap-replay/test/e2e/compare/spectate-transition.spec.ts": 1,
  "packages/lap-replay/test/e2e/compare/spectate.spec.ts": 1,
};

export function journeyErrors(specs: ReadonlyMap<string, number>, journeys = JOURNEYS, unmigrated = UNMIGRATED): string[] {
  const errors: string[] = [];
  for (const [spec, tests] of specs) {
    if (spec in journeys) {
      if (tests !== 1) errors.push(`${spec}: holds ${tests} tests, but a journey is one happy path. Move the rest to unit tests`);
    } else if (!(spec in unmigrated)) {
      errors.push(`${spec}: not a listed journey. Write a unit test instead, or add the journey to apps/e2e/config/journeys.ts`);
    } else if (tests > unmigrated[spec]!) {
      errors.push(`${spec}: holds ${tests} tests, more than the ${unmigrated[spec]} it had. Write the new one as a unit test`);
    } else if (tests < unmigrated[spec]!) {
      errors.push(`${spec}: holds ${tests} tests now; lower its number in apps/e2e/config/journeys.ts`);
    }
  }
  for (const listed of [...Object.keys(journeys), ...Object.keys(unmigrated)]) {
    if (!specs.has(listed)) errors.push(`${listed}: listed in apps/e2e/config/journeys.ts but does not exist; remove it`);
  }
  return errors;
}
