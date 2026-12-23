import { onExperimentRunEvent } from "@raceiq/backend-core/experiments/run-events";
import { createExperimentCallouts } from "@raceiq/live-engineer-core/experiment-callouts";
import { featureFlags } from "@raceiq/runtime-config/feature-flags";
import { getLiveEngineerCalloutLanguage, loadSettings } from "@raceiq/runtime-config/settings";
import { isLiveEngineerSubsystemEnabled } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { radioCalloutsForGame } from "@raceiq/shared/racing/radio-callouts";
import { getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { getSessions } from "@raceiq/backend-core/db/session-queries";
import { getSessionRawFile, getSessionTelemetryReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import {
  LiveEngineerReplaySourceError,
  createLiveEngineerDevRoutes,
  createLiveEngineerEngineRoutes,
  createLiveEngineerEngineService,
  createLiveEngineerRadioRoutes,
  createLiveEngineerReplayRoutes,
  createLiveEngineerTtsEngine,
  createLiveEngineerTtsRoutes,
  createLiveEngineerVoiceLibrary,
  createLiveEngineerVoiceRoutes,
  createLiveEngineerVoicePackRoutes,
  createLiveEngineerVoicePackService,
} from "@raceiq/live-engineer/server";
import type { GameId } from "@raceiq/shared/games/ids";
import { readRecordedTelemetry } from "../session-capture/replay-packets";

onExperimentRunEvent(createExperimentCallouts({
  emit: (line) => wsManager.broadcastNotification({ ...line }),
  settings: () => {
    const settings = loadSettings({ syncLaunchOnLogin: false });
    return {
      raceEngineer: isLiveEngineerSubsystemEnabled(featureFlags(), "ac-evo", "race-engineer") && radioCalloutsForGame(settings, "ac-evo").raceEngineer,
      lapCounted: settings.experimentLapCallouts,
    };
  },
  language: getLiveEngineerCalloutLanguage,
}));

async function loadSession(gameId: GameId, sessionId: number) {
  const session = (await getSessions(gameId)).find((candidate) => candidate.id === sessionId);
  if (!session) throw new LiveEngineerReplaySourceError("Session not found", 404);
  if (!await getSessionRawFile(sessionId, gameId)) {
    throw new LiveEngineerReplaySourceError("Session has no replayable raw capture", 409);
  }
  const [source, laps] = await Promise.all([
    getSessionTelemetryReplaySource(sessionId, gameId),
    getSessionLaps(gameId, sessionId),
  ]);
  if (source.packets.length === 0) {
    throw new LiveEngineerReplaySourceError("Session has no replayable raw capture", 409);
  }
  return { ...source, session, laps };
}

export const liveEngineerVoicePack = createLiveEngineerVoicePackService({
  broadcast: (event) => wsManager.broadcastNotification(event),
});
export const liveEngineerEngine = createLiveEngineerEngineService();
export const liveEngineerEngineRoutes = createLiveEngineerEngineRoutes(liveEngineerEngine);
export const liveEngineerVoicePackRoutes = createLiveEngineerVoicePackRoutes(liveEngineerVoicePack);
export const liveEngineerRadioRoutes = createLiveEngineerRadioRoutes({
  broadcast: (message) => wsManager.broadcastNotification(message),
});
export const liveEngineerVoiceLibrary = createLiveEngineerVoiceLibrary({
  packVoices: (language) => liveEngineerVoicePack.packVoices(language),
  resolveInstalledEngine: () => liveEngineerEngine.installedExecutable(),
  onVoiceSelected: () => wsManager.broadcastNotification({ type: "live-engineer-radio-greeting", language: getLiveEngineerCalloutLanguage() }),
});
export const liveEngineerVoiceRoutes = createLiveEngineerVoiceRoutes(liveEngineerVoiceLibrary);
export const liveEngineerTtsEngine = createLiveEngineerTtsEngine({
  resolveInstalledVoice: (language) => liveEngineerVoiceLibrary.selectedVoicePath(language),
  resolveInstalledEngine: () => liveEngineerEngine.installedExecutable(),
});
export const liveEngineerTtsRoutes = createLiveEngineerTtsRoutes(liveEngineerTtsEngine);
export const liveEngineerDevRoutes = createLiveEngineerDevRoutes({
  broadcast: (message) => wsManager.broadcastNotification(message),
});
const replayTrackCorridor = (gameId: GameId, trackId: string | undefined) => {
  const boundary = gameId === "ac-evo" ? resolveTrackBoundaryReference(gameId, trackId) : null;
  return boundary?.source === "track-data" ? boundary.corridor : null;
};
export const liveEngineerReplayRoutes = createLiveEngineerReplayRoutes({
  readRecording: readRecordedTelemetry,
  loadSession,
  trackCorridor: replayTrackCorridor,
});
