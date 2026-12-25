import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import type { createLiveEngineerTtsRoutes } from "@raceiq/live-engineer/server";
import type { createSettingsRoutes } from "@raceiq/settings/server";
import type { ChatGptPricingSnapshot } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import type { createVoiceChatModelRoutes } from "@raceiq/voice-chat/server";

const settingsClient = createRpcClient<ReturnType<typeof createSettingsRoutes>>();
const speechClient = createRpcClient<ReturnType<typeof createLiveEngineerTtsRoutes>>();
const voiceClient = createRpcClient<ReturnType<typeof createVoiceChatModelRoutes>>();

export function fetchCachedLapAnalysis(lapId: number) {
  return client.api.laps[":id"].analyse.$post({ param: { id: String(lapId) }, query: { cacheOnly: "true" } });
}

export function deleteLapChatMessage(lapId: string, messageId: string) {
  return client.api.laps[":id"].chat.messages[":messageId"].$delete({ param: { id: lapId, messageId } });
}

export function compactChatThread(threadId: string) {
  return client.api.chats[":threadId"].compact.$post({ param: { threadId } });
}

export async function fetchAiChatPricing(): Promise<ChatGptPricingSnapshot> {
  const response = await settingsClient.api["ai-chat-pricing"].$get();
  if (!response.ok) throw new Error(`AI chat pricing failed (${response.status})`);
  return response.json();
}

async function voiceModel(response: { ok: boolean; status: number; json(): Promise<unknown> }): Promise<VoiceChatModelStatus> {
  if (!response.ok) throw new Error(`Speech model request failed (${response.status})`);
  return await response.json() as VoiceChatModelStatus;
}

export async function fetchVoiceModelStatus(): Promise<VoiceChatModelStatus> {
  return voiceModel(await voiceClient.api["voice-chat"].models.$get());
}

export async function installVoiceModel(): Promise<VoiceChatModelStatus> {
  return voiceModel(await voiceClient.api["voice-chat"].models.install.$post());
}

export function synthesizeSpeech(text: string, signal: AbortSignal) {
  return speechClient.api["live-engineer"].tts.stream.$post({ json: { text } }, { init: { signal } });
}
