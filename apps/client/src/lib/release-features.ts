import type { GameId } from "@raceiq/shared/games/ids";
import type { ReleaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { client } from "./rpc";

const resolvedClientReleaseFeatures = {
  f1Experiments: false,
  liveSpotterEngineer: false,
  liveSpotterEngineerGameIds: [] as GameId[],
};

export const clientReleaseFeatures: ReleaseFeatureFlags = resolvedClientReleaseFeatures;

function isReleaseFeatureFlags(value: unknown): value is ReleaseFeatureFlags {
  if (!value || typeof value !== "object") return false;
  const flags = value as Record<string, unknown>;
  return (
    typeof flags.f1Experiments === "boolean" &&
    typeof flags.liveSpotterEngineer === "boolean" &&
    Array.isArray(flags.liveSpotterEngineerGameIds) &&
    flags.liveSpotterEngineerGameIds.every((gameId) => typeof gameId === "string")
  );
}

export async function loadClientReleaseFeatures(requestStatus: () => Promise<Pick<Response, "ok" | "status" | "json">> = () => client.api.auth.status.$get()): Promise<ReleaseFeatureFlags> {
  const response = await requestStatus();
  if (!response.ok) throw new Error(`Failed to load runtime feature flags (${response.status})`);
  const status: unknown = await response.json();
  const value = status && typeof status === "object" ? (status as Record<string, unknown>).features : undefined;
  if (!isReleaseFeatureFlags(value)) throw new Error("Runtime feature flags response has invalid shape");
  resolvedClientReleaseFeatures.f1Experiments = value.f1Experiments;
  resolvedClientReleaseFeatures.liveSpotterEngineer = value.liveSpotterEngineer;
  resolvedClientReleaseFeatures.liveSpotterEngineerGameIds = [...value.liveSpotterEngineerGameIds];
  return resolvedClientReleaseFeatures;
}
