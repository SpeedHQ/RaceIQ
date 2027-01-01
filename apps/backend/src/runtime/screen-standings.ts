import { getRunningGame } from "@raceiq/backend-core/games/running-game";
import { liveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { ScreenStandingsService, type ScreenStandingsLivePort } from "@raceiq/backend-core/live-strategy/screen-standings/service";
import { getRemoteLivePipeline } from "@raceiq/backend-core/telemetry/remote-live-pipeline";
import { didSettingsLoadFail, loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { type ScreenStandingsGameSettings, ScreenStandingsGameSchema, type ScreenStandingsGame } from "@raceiq/shared/telemetry/live/screen-standings";
import { createScreenStandingsRoutes } from "@raceiq/settings/server";
import { isTrustedLocalRequest } from "./http-access";

const thisThread: ScreenStandingsLivePort = {
  read: async (read) => liveScreenStandings.read(read),
  state: async () => liveScreenStandings.state,
  questionAsked: () => liveScreenStandings.questionAsked(),
};

let worker: ScreenStandingsLivePort | null = null;
/** The running live worker; the pipeline of this thread answers without one. */
export function setScreenStandingsWorker(port: ScreenStandingsLivePort | null): void { worker = port; }

const livePort = (): ScreenStandingsLivePort => worker && getRemoteLivePipeline()?.state.session ? worker : thisThread;

function saveRegions(gameId: ScreenStandingsGame, regions: Pick<ScreenStandingsGameSettings, "region" | "lapRegion">): void {
  const settings = loadSettings({ syncLaunchOnLogin: false });
  if (didSettingsLoadFail()) throw new Error("The settings file could not be read, so the board area was not stored");
  const { screenStandings } = settings;
  saveSettings({ ...settings, screenStandings: { ...screenStandings, [gameId]: { ...screenStandings[gameId], ...regions } } });
}

const service = new ScreenStandingsService({
  live: { read: (read) => livePort().read(read), state: () => livePort().state(), questionAsked: () => livePort().questionAsked() },
  settings: () => loadSettings().screenStandings,
  saveRegions,
  runningGame: () => ScreenStandingsGameSchema.safeParse(getRunningGame()?.id).data ?? null,
});

liveScreenStandings.onChange = () => service.changed();

/** The board of the running live worker may have changed. */
export const screenStandingsChanged = (): void => service.changed();
export const standingsQuestionAsked = (): void => service.questionAsked();
/** Lets the desktop app's held requests end before the server stops. */
export const closeScreenStandings = (): void => service.close();

export const screenStandingsRoutes = createScreenStandingsRoutes({
  isTrustedLocalRequest: (request) => isTrustedLocalRequest(request),
  config: (after, signal) => service.config(after, signal),
  read: (read) => service.read(read),
  status: (gameId) => service.status(gameId),
  setProblem: (problem) => service.setProblem(problem),
  startEdit: (request) => service.startEdit(request),
  editStatus: (editId) => service.editStatus(editId),
  cancelEdit: (editId) => service.cancelEdit(editId),
  reportEdit: (editId, report) => service.reportEdit(editId, report),
});
