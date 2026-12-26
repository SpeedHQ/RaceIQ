import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { getLiveEngineerCalloutLanguage, loadSettings, subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import { onExperimentRunEvent } from "@raceiq/backend-core/experiments/run-events";
import { createExperimentCallouts } from "@raceiq/live-engineer-core/experiment-callouts";
import { isLiveEngineerSubsystemEnabled } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { getSessions } from "@raceiq/backend-core/db/session-queries";
import { getSessionRawFile, getSessionTelemetryReplaySource } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { handleLiveEngineerMessage, setRadioOutput } from "@raceiq/backend-core/telemetry/live-pipeline";
import { renderGreeting, renderRadioCheck } from "@raceiq/live-engineer-core/live-engineer-renderer";
import {
  LiveEngineerReplaySourceError,
  createLiveEngineerDevRoutes,
  createLiveEngineerEngineRoutes,
  createLiveEngineerEngineService,
  createLiveEngineerRadioRenderRoutes,
  createLiveEngineerRadioRoutes,
  createLiveEngineerReplayRoutes,
  createLiveEngineerTtsEngine,
  createLiveEngineerTtsRoutes,
  createLiveEngineerVoiceLibrary,
  createLiveEngineerVoiceRoutes,
  createLiveEngineerVoicePackRoutes,
  createLiveEngineerVoicePackService,
} from "@raceiq/live-engineer/server";
import type { RadioAnswerEnd } from "@raceiq/live-engineer/server/radio";
import type { GameId } from "@raceiq/shared/games/ids";
import { isRadioEnabledForAnyGame, radioCalloutsForGame } from "@raceiq/shared/racing/radio-callouts";
import { readRecordedTelemetry } from "@raceiq/game-servers/replay-packets";
import { radioWorker } from "./radio";

onExperimentRunEvent((event) => {
  if (event.kind !== "setup-found") radioWorker.producer.experimentRun({ id: event.run.id, revision: event.run.revision, ended: event.run.state === "ended" });
});
onExperimentRunEvent(createExperimentCallouts({
  emit: (line) => radioWorker.producer.line(line),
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
  broadcast(event) {
    wsManager.broadcastNotification(event);
    queueMicrotask(refreshSpeechEngine);
  },
});
export const liveEngineerEngine = createLiveEngineerEngineService();
export const liveEngineerEngineRoutes = createLiveEngineerEngineRoutes(liveEngineerEngine);
export const liveEngineerVoicePackRoutes = createLiveEngineerVoicePackRoutes(liveEngineerVoicePack);
export const liveEngineerRadioRoutes = createLiveEngineerRadioRoutes({
  playRadioCheck: (volume) => radioWorker.announce(renderRadioCheck({ language: getLiveEngineerCalloutLanguage() }), volume),
  playBeep: (volume) => radioWorker.producer.beep(0, volume),
});
export const liveEngineerVoiceLibrary = createLiveEngineerVoiceLibrary({
  packVoices: (language) => liveEngineerVoicePack.packVoices(language),
  resolveInstalledEngine: () => liveEngineerEngine.installedExecutable(),
  onVoiceSelected() {
    refreshSpeechEngine();
    playGreeting();
  },
});
export const liveEngineerVoiceRoutes = createLiveEngineerVoiceRoutes(liveEngineerVoiceLibrary);
export const liveEngineerTtsEngine = createLiveEngineerTtsEngine({
  resolveInstalledVoice: (language) => liveEngineerVoiceLibrary.selectedVoicePath(language),
  resolveInstalledEngine: () => liveEngineerEngine.installedExecutable(),
});
export const liveEngineerRadioRenderRoutes = createLiveEngineerRadioRenderRoutes(liveEngineerTtsEngine);
export const liveEngineerTtsRoutes = createLiveEngineerTtsRoutes(liveEngineerTtsEngine);
export const liveEngineerDevRoutes = createLiveEngineerDevRoutes({
  broadcast: (message) => wsManager.broadcastNotification(message),
});

let greetingCount = 0;
function playGreeting(): void {
  if (!featureFlags().liveSpotterEngineer) return;
  const settings = loadSettings();
  greetingCount++;
  radioWorker.announce(renderGreeting({ language: getLiveEngineerCalloutLanguage(), seed: String(greetingCount) }), settings.radioVolume);
}

let radioHasListener = false;
export const hasRadioListener = (): boolean => radioHasListener;

/** Drops speech of an earlier voice, language or engine, and has the first line's speech ready before it is needed. */
function refreshSpeechEngine(): void {
  const settings = loadSettings();
  const questionAudio = settings.radioQuestionAudioEnabled && settings.radioVolume > 0 && Boolean(settings.raceEngineerProvider || settings.chatProvider);
  if (radioHasListener && featureFlags().liveSpotterEngineer && (isRadioEnabledForAnyGame(settings) || questionAudio)) liveEngineerTtsEngine.warm();
  else liveEngineerTtsEngine.status();
}

/** Keeps the speech engine on the saved settings and greets in a newly chosen callout language. */
export function followRadioSettings(): () => void {
  let language = getLiveEngineerCalloutLanguage();
  return subscribeSettingsSaved(() => {
    refreshSpeechEngine();
    const next = getLiveEngineerCalloutLanguage();
    if (next === language) return;
    language = next;
    if (isRadioEnabledForAnyGame(loadSettings(), "raceEngineer")) playGreeting();
  });
}

interface RadioAnswerEvents {
  onCalloutChange(text: string | null): void;
  onAnswerEnd(id: string, status: RadioAnswerEnd): void;
  onListenerLost(): void;
}

export function startRadio(answers: RadioAnswerEvents): void {
  setRadioOutput(radioWorker.producer);
  followRadioSettings();
  radioWorker.launch({
    async synthesize(text, signal) {
      const speech = await liveEngineerTtsEngine.synthesize(text, signal);
      if (!speech.ok) throw new Error(speech.reason);
      return speech.wav;
    },
    subscribePrewarmed: (listener) => liveEngineerTtsEngine.subscribePrewarmed(listener),
    onStatus: handleLiveEngineerMessage,
    onListeningChange(listening) {
      radioHasListener = listening;
      refreshSpeechEngine();
      if (!listening) answers.onListenerLost();
    },
    onCalloutChange: answers.onCalloutChange,
    onAnswerEnd: answers.onAnswerEnd,
  });
}

const replayTrackCorridor = (gameId: GameId, trackId: string | undefined) => {
  const boundary = gameId === "ac-evo" ? resolveTrackBoundaryReference(gameId, trackId) : null;
  return boundary?.source === "track-data" ? boundary.corridor : null;
};
export const liveEngineerReplayRoutes = createLiveEngineerReplayRoutes({
  readRecording: readRecordedTelemetry,
  loadSession,
  trackCorridor: replayTrackCorridor,
});
