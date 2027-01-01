import type { VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { createRpcClient } from "@raceiq/client-platform/rpc/client";
import { client as platformClient } from "@raceiq/client-platform/rpc/platform-client";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { isDesktopApp } from "@raceiq/online/ui";
import type { LocalReasoningOption } from "@raceiq/shared/integrations/ai/local-reasoning";
import type { Hono } from "hono";
import type { BlankEnv } from "hono/types";
import type { AiProviderSummary, WheelOption } from "../contracts";
import type { SettingsRoutes } from "../server";

/** The app's backend serves this route, so no exported server type has a path for it. */
type SignInRoutes = Hono<BlankEnv, {
  "/api/auth/discord/start": { $post: { input: { json: { desktop: boolean; language: string } }; output: { authorizationUrl?: string; error?: string }; outputFormat: "json"; status: 200 | 400 | 401 | 403 | 409 | 503 } };
}, "/">;

const client = createRpcClient<SettingsRoutes>();
const signInClient = createRpcClient<SignInRoutes>();

/** Returns the Discord page that finishes signing in. */
export async function startDiscordSignIn(language: string): Promise<string> {
  const response = await signInClient.api.auth.discord.start.$post({ json: { desktop: isDesktopApp(), language } });
  const { authorizationUrl, error } = await response.json();
  if (!response.ok || !authorizationUrl) throw new Error(error ?? "request_failed");
  return authorizationUrl;
}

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
