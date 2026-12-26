import { client } from "@raceiq/client-platform/rpc/platform-client";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";

export async function fetchVoiceModelStatus(): Promise<VoiceChatModelStatus> {
  const response = await client.api["voice-chat"].models.$get();
  if (!response.ok) throw new Error(`Speech model request failed (${response.status})`);
  return await response.json();
}

export async function installVoiceModel(): Promise<VoiceChatModelStatus> {
  const response = await client.api["voice-chat"].models.install.$post();
  if (!response.ok) throw new Error(`Speech model request failed (${response.status})`);
  return await response.json();
}
