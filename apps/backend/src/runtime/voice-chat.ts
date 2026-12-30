import { getLiveEngineerCalloutLanguage, loadSettings, subscribeSettingsSaved } from "@raceiq/runtime-config/settings";
import { setTalkKeyWanted, subscribeTalkKey } from "@raceiq/overlays/server";
import {
  createListenSocketHandlers,
  createRecognizer,
  createSpeechModelService,
  createVoiceChatModelRoutes,
  defaultSpeechModelRoot,
  type RaceEngineerListening,
} from "@raceiq/voice-chat/server";
import { raceEngineerConversation } from "./race-engineer";

const speechModels = createSpeechModelService({
  root: defaultSpeechModelRoot(),
  language: getLiveEngineerCalloutLanguage,
  releaseBase: process.env.RACEIQ_VOICE_CHAT_MODEL_URL || undefined,
  runtimeReleaseBase: process.env.RACEIQ_VOICE_CHAT_RUNTIME_URL || undefined,
});

export const voiceChatModelRoutes = createVoiceChatModelRoutes(speechModels);

let pushToTalkSessions = 0;

function updateTalkKey() {
  setTalkKeyWanted(pushToTalkSessions > 0 ? loadSettings().raceEngineerTalkKey || null : null);
}

export const raceEngineerListening: RaceEngineerListening = {
  heard: (speech) => raceEngineerConversation.hear(speech),
  subscribeTalkKey,
  pushToTalkActive(active) {
    pushToTalkSessions += active ? 1 : -1;
    updateTalkKey();
  },
};
subscribeSettingsSaved(() => { if (pushToTalkSessions > 0) updateTalkKey(); });

export const voiceChatListen = createListenSocketHandlers(
  createRecognizer({ onFailure: speechModels.repair }),
  speechModels,
  undefined,
  raceEngineerListening,
);
