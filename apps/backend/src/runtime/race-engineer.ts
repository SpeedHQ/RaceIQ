import { lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { getLiveEngineerCalloutLanguage, subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import { liveEngineerTtsEngine } from "./live-engineer";
import { answerWithModel, engineerModelKey } from "./race-engineer-answer";
import { RaceEngineerConversation } from "./race-engineer-conversation";
import { createEngineerQueryPort } from "./race-engineer-queries";

export const raceEngineerConversation = new RaceEngineerConversation({
  port: createEngineerQueryPort(),
  answer: answerWithModel,
  modelKey: engineerModelKey,
  liveGameId: () => lapDetector.session?.gameId ?? null,
  language: getLiveEngineerCalloutLanguage,
  synthesizeFixed: async (text) => {
    const speech = await liveEngineerTtsEngine.synthesize(text);
    return speech.ok ? { status: "audio", stream: new Blob([speech.wav]).stream() } : { status: "unavailable" };
  },
  synthesizeAnswer: async (text, signal) => {
    const speech = await liveEngineerTtsEngine.synthesizeStream(text, signal);
    if (speech.ok) return { status: "audio", stream: speech.stream };
    return { status: speech.error === "preempted" ? "busy" : "unavailable" };
  },
  sink: {
    connected: () => wsManager.hasRadioSink,
    send: (message) => wsManager.sendEngineerSpeech(message),
  },
  publish: (conversation) => wsManager.setEngineerConversation(conversation),
});

wsManager.subscribeCalloutActive((active) => raceEngineerConversation.setCalloutActive(active));
wsManager.subscribeVoiceLine((line) => { if (typeof line.text === "string") raceEngineerConversation.calloutSpoken(line.text); });
wsManager.subscribeEngineerSpeechStatus((status) => raceEngineerConversation.speechStatus(status));
wsManager.subscribeEngineerSpeechSinkLost(() => raceEngineerConversation.sinkLost());
subscribeSettingsSaved(() => raceEngineerConversation.settingsChanged());
