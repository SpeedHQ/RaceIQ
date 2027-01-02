import { lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { getLiveEngineerCalloutLanguage, loadSettings, subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import { hasRadioListener, liveEngineerTtsEngine, type startRadio } from "./live-engineer";
import { answerWithModel, engineerModelKey } from "./race-engineer-answer";
import { RaceEngineerConversation } from "./race-engineer-conversation";
import { createEngineerRecord } from "./race-engineer-record";
import { createEngineerQueryPort } from "./race-engineer-queries";
import { radioWorker } from "./radio";
import { standingsQuestionAsked } from "./screen-standings";

export const raceEngineerConversation = new RaceEngineerConversation({
  port: createEngineerQueryPort(),
  record: createEngineerRecord(() => {
    const { session, fuelHistory } = lapDetector;
    return session ? { sessionId: session.sessionId, lap: fuelHistory.length > 0 ? fuelHistory.at(-1)!.lap + 1 : null } : null;
  }),
  questionAsked: standingsQuestionAsked,
  answer: answerWithModel,
  modelKey: engineerModelKey,
  liveGameId: () => lapDetector.session?.gameId ?? null,
  language: getLiveEngineerCalloutLanguage,
  needsWakePhrase: () => loadSettings().raceEngineerWakeWord,
  synthesizeFixed: async (text) => {
    const speech = await liveEngineerTtsEngine.synthesize(text);
    return speech.ok ? { status: "audio", wav: speech.wav } : { status: "unavailable" };
  },
  synthesizeAnswer: async (text, signal) => {
    const speech = await liveEngineerTtsEngine.synthesizeStream(text, signal);
    if (!speech.ok) return { status: speech.error === "preempted" ? "busy" : "unavailable" };
    // A callout takes the voice engine from an answer by breaking its stream.
    return new Response(speech.stream).arrayBuffer().then((wav) => ({ status: "audio", wav }), () => ({ status: "busy" }));
  },
  radio: {
    listening: hasRadioListener,
    play: (id, wav, fromMs) => radioWorker.playAnswer(id, wav, fromMs),
    stop: (id) => radioWorker.stopAnswer(id),
  },
  publish: (conversation) => wsManager.setEngineerConversation(conversation),
});

export const raceEngineerRadioEvents: Parameters<typeof startRadio>[0] = {
  onCalloutChange: (text) => raceEngineerConversation.calloutChanged(text),
  onAnswerEnd: (id, status) => raceEngineerConversation.lineEnded(id, status),
  onListenerLost: () => raceEngineerConversation.listenerLost(),
};
subscribeSettingsSaved(() => raceEngineerConversation.settingsChanged());
