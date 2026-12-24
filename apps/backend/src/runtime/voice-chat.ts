import { getLiveEngineerCalloutLanguage } from "@raceiq/runtime-config/settings";
import {
  createListenSocketHandlers,
  createRecognizer,
  createSpeechModelService,
  createVoiceChatModelRoutes,
  defaultSpeechModelRoot,
} from "@raceiq/voice-chat/server";

const speechModels = createSpeechModelService({
  root: defaultSpeechModelRoot(),
  language: getLiveEngineerCalloutLanguage,
  releaseBase: process.env.RACEIQ_VOICE_CHAT_MODEL_URL || undefined,
  runtimeReleaseBase: process.env.RACEIQ_VOICE_CHAT_RUNTIME_URL || undefined,
});

export const voiceChatModelRoutes = createVoiceChatModelRoutes(speechModels);
export const voiceChatListen = createListenSocketHandlers(createRecognizer({ onFailure: speechModels.repair }), speechModels);
