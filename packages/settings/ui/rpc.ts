import type { VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { client as platformClient } from "@raceiq/client-platform/rpc/platform-client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { LocalReasoningOption } from "@raceiq/shared/integrations/ai/local-reasoning";
import type { AiProviderSummary, WheelOption } from "../contracts";
import type { SettingsRoutes } from "../server";

const client = createRpcClient<SettingsRoutes>();

export const fetchAiProviders = async () => rpcJson<AiProviderSummary[]>(await client.api["ai-providers"].$get());

export async function checkLocalReasoning(model: string, option: LocalReasoningOption, signal: AbortSignal) {
  const response = await client.api["ai-reasoning-check"].$post({ json: { model, option } }, { init: { signal } });
  return response.json();
}

export const fetchWheels = async () => rpcJson<WheelOption[]>(await client.api.wheels.$get());

export async function fetchVersion(): Promise<VersionInfo> {
  const response = await platformClient.api.version.$get();
  if (!response.ok) throw new Error(`version request failed: ${response.status}`);
  return response.json() as Promise<VersionInfo>;
}
