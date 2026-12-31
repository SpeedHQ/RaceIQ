import { getRunningGame } from "@raceiq/backend-core/games/running-game";
import { liveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { ScreenStandingsService, type ScreenStandingsLivePort } from "@raceiq/backend-core/live-strategy/screen-standings/service";
import { getRemoteLivePipeline } from "@raceiq/backend-core/telemetry/remote-live-pipeline";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { ScreenStandingsGameSchema } from "@raceiq/shared/telemetry/live/screen-standings";
import { createScreenStandingsRoutes } from "@raceiq/settings/server";
import { isTrustedLocalRequest } from "./http-access";

const thisThread: ScreenStandingsLivePort = {
  read: async (read) => liveScreenStandings.read(read),
  state: async () => liveScreenStandings.state,
};

let worker: ScreenStandingsLivePort | null = null;
/** The running live worker; the pipeline of this thread answers without one. */
export function setScreenStandingsWorker(port: ScreenStandingsLivePort | null): void { worker = port; }

const livePort = (): ScreenStandingsLivePort => worker && getRemoteLivePipeline()?.state.session ? worker : thisThread;

const service = new ScreenStandingsService({
  live: { read: (read) => livePort().read(read), state: () => livePort().state() },
  settings: () => loadSettings().screenStandings,
  runningGame: () => ScreenStandingsGameSchema.safeParse(getRunningGame()?.id).data ?? null,
});

export const screenStandingsRoutes = createScreenStandingsRoutes({
  isTrustedLocalRequest: (request) => isTrustedLocalRequest(request),
  config: () => service.config(),
  read: (read) => service.read(read),
  status: (gameId) => service.status(gameId),
  setProblem: (problem) => service.setProblem(problem),
  requestSnapshot: (gameId) => service.requestSnapshot(gameId),
  storeSnapshot: (requestId, png) => service.storeSnapshot(requestId, png),
  snapshot: (requestId) => service.snapshot(requestId),
  requestTest: (requestId, request) => service.requestTest(requestId, request),
  storeTest: (testId, read) => service.storeTest(testId, read),
  test: (testId) => service.test(testId),
});
