import { gameStore } from "@raceiq/client-platform/stores/game";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import type { LiveEngineerVoicePackCollection, LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import type { LiveEngineerEngineStatus } from "../contracts/engine";
import type { LiveEngineerTtsStatus, LiveEngineerVoice, LiveEngineerVoiceList } from "../contracts";
import type {
  createLiveEngineerEngineRoutes,
  createLiveEngineerRadioRoutes,
  createLiveEngineerTtsRoutes,
  createLiveEngineerVoicePackRoutes,
  createLiveEngineerVoiceRoutes,
} from "../server";

const voicePackClient = createRpcClient<ReturnType<typeof createLiveEngineerVoicePackRoutes>>();
const engineClient = createRpcClient<ReturnType<typeof createLiveEngineerEngineRoutes>>();
const ttsClient = createRpcClient<ReturnType<typeof createLiveEngineerTtsRoutes>>();
const voiceClient = createRpcClient<ReturnType<typeof createLiveEngineerVoiceRoutes>>();
const radioClient = createRpcClient<ReturnType<typeof createLiveEngineerRadioRoutes>>();

export const voicePack = {
  async status(): Promise<LiveEngineerVoicePackStatus> {
    const response = await voicePackClient.api["live-engineer"]["voice-pack"].$get();
    if (!response.ok) throw new Error(`Voice pack status failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackStatus;
  },
  async run(action: "check" | "install", language?: LiveEngineerCalloutLanguage): Promise<LiveEngineerVoicePackStatus> {
    const response = action === "install"
      ? await voicePackClient.api["live-engineer"]["voice-pack"].install.$post({ json: { language } })
      : await voicePackClient.api["live-engineer"]["voice-pack"].check.$post();
    if (!response.ok) throw new Error(`Voice pack ${action} failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackStatus;
  },
  async list(): Promise<LiveEngineerVoicePackCollection> {
    const response = await voicePackClient.api["live-engineer"]["voice-packs"].$get();
    if (!response.ok) throw new Error(`Voice pack list failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackCollection;
  },
  async checkAll(): Promise<LiveEngineerVoicePackCollection> {
    const response = await voicePackClient.api["live-engineer"]["voice-packs"].check.$post();
    if (!response.ok) throw new Error(`Voice pack check failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackCollection;
  },
  async updateAll(): Promise<LiveEngineerVoicePackCollection> {
    const response = await voicePackClient.api["live-engineer"]["voice-packs"].update.$post();
    if (!response.ok) throw new Error(`Voice pack update failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackCollection;
  },
  async remove(language: LiveEngineerCalloutLanguage): Promise<LiveEngineerVoicePackCollection> {
    const response = await voicePackClient.api["live-engineer"]["voice-packs"][":language"].$delete({ param: { language } });
    if (!response.ok) throw new Error(`Voice pack remove failed (${response.status})`);
    return await response.json() as LiveEngineerVoicePackCollection;
  },
};

export const engine = {
  async status(): Promise<LiveEngineerEngineStatus> {
    const response = await engineClient.api["live-engineer"].engine.$get();
    if (!response.ok) throw new Error(`Pocket TTS engine status failed (${response.status})`);
    return await response.json() as LiveEngineerEngineStatus;
  },
  async install(): Promise<LiveEngineerEngineStatus> {
    const response = await engineClient.api["live-engineer"].engine.install.$post();
    if (!response.ok) throw new Error(`Pocket TTS engine install failed (${response.status})`);
    return await response.json() as LiveEngineerEngineStatus;
  },
};

export async function fetchTtsStatus(): Promise<LiveEngineerTtsStatus> {
  const response = await ttsClient.api["live-engineer"].tts.$get();
  if (!response.ok) throw new Error(`Pocket TTS status failed (${response.status})`);
  return await response.json() as LiveEngineerTtsStatus;
}

async function voiceError(response: { json(): Promise<unknown> }): Promise<Error> {
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  return new Error(typeof body?.error === "string" ? body.error : "failed");
}

/** Methods reject with an Error whose `message` is a `LiveEngineerVoiceErrorCode` when the server reports one. */
export const voices = {
  async list(): Promise<LiveEngineerVoiceList> {
    const response = await voiceClient.api["live-engineer"].voices.$get();
    if (!response.ok) throw await voiceError(response);
    return await response.json() as LiveEngineerVoiceList;
  },
  async upload(file: File, name: string): Promise<LiveEngineerVoice> {
    const response = await voiceClient.api["live-engineer"].voices.$post({ form: { file, name } });
    if (!response.ok) throw await voiceError(response);
    return await response.json() as LiveEngineerVoice;
  },
  async select(voiceId: string): Promise<void> {
    const response = await voiceClient.api["live-engineer"].voices.selected.$put({ json: { voiceId } });
    if (!response.ok) throw await voiceError(response);
  },
  async remove(voiceId: string): Promise<void> {
    const response = await voiceClient.api["live-engineer"].voices[":voiceId"].$delete({ param: { voiceId } });
    if (!response.ok) throw await voiceError(response);
  },
};

/** Asks the server to play the radio-check line at this volume (0..1) on the client that plays radio audio. */
export async function testRadioVolume(volume: number): Promise<void> {
  const response = await radioClient.api["live-engineer"]["radio-test"].$post({ json: { volume } });
  if (!response.ok) throw new Error(`Radio test failed (${response.status})`);
}

export function previewProximityBeep(volume: number): void {
  void radioClient.api["live-engineer"]["beep-preview"].$post({ json: { volume } })
    .then((response) => { if (!response.ok) console.warn(`[Settings] Beep preview failed: ${response.status}`); })
    .catch((error: unknown) => console.warn("[Settings] Beep preview failed", error));
}

export const questions = {
  async ask(text: string): Promise<"accepted" | "no-live-session"> {
    const { gameId } = gameStore.get();
    if (!gameId) return "no-live-session";
    const response = await client.api["race-engineer"].ask.$post({ json: { text } }, { headers: { "X-Game-Id": gameId } });
    if (!response.ok) throw new Error(`Race Engineer question failed (${response.status})`);
    return "accepted";
  },
  async cancel(): Promise<void> {
    const response = await client.api["race-engineer"].ask.$delete();
    if (!response.ok) throw new Error(`Race Engineer cancel failed (${response.status})`);
  },
};
