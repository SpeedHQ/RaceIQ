import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import { buildWebSocketUrl, type DevWebSocketTarget } from "@/hooks/websocket-url";
import { client } from "@/lib/rpc";
import voiceWorkletUrl from "./voice-capture.worklet.js?url&no-inline";

declare const __RACEIQ_DEV_WS_TARGET__: DevWebSocketTarget;

async function voiceModel(response: { ok: boolean; status: number; json(): Promise<unknown> }): Promise<VoiceChatModelStatus> {
  if (!response.ok) throw new Error(`Speech model request failed (${response.status})`);
  return await response.json() as VoiceChatModelStatus;
}

export const voiceInputHost = {
  modelStatus: async () => voiceModel(await client.api["voice-chat"].models.$get()),
  installModel: async () => voiceModel(await client.api["voice-chat"].models.install.$post()),
  listenUrl: () => buildWebSocketUrl(window.location, import.meta.env.DEV ? __RACEIQ_DEV_WS_TARGET__ : undefined).replace(/\/ws$/, "/api/voice-chat/listen"),
  workletUrl: voiceWorkletUrl,
};
