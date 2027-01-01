import { setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import type { ReleaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { requestAuthStatus } from "@raceiq/client-platform/rpc/dashboard-auth";

function isReleaseFeatureFlags(value: unknown): value is ReleaseFeatureFlags {
  if (!value || typeof value !== "object") return false;
  const flags = value as Record<string, unknown>;
  return (
    typeof flags.experimentOverlayActions === "boolean" &&
    typeof flags.f1Experiments === "boolean" &&
    typeof flags.gameOverlays === "boolean" &&
    typeof flags.gt7 === "boolean" &&
    typeof flags.leaderboard === "boolean" &&
    typeof flags.liveSpotterEngineer === "boolean" &&
    typeof flags.racePlanner === "boolean" &&
    typeof flags.raceRoom === "boolean"
  );
}

export async function loadClientReleaseFeatures(
  requestStatus: () => Promise<Pick<Response, "ok" | "status" | "json">> = requestAuthStatus,
): Promise<ReleaseFeatureFlags> {
  const response = await requestStatus();
  if (!response.ok) throw new Error(`Failed to load runtime feature flags (${response.status})`);
  const status: unknown = await response.json();
  const value = status && typeof status === "object" ? (status as Record<string, unknown>).features : undefined;
  if (!isReleaseFeatureFlags(value)) throw new Error("Runtime feature flags response has invalid shape");
  const flags: ReleaseFeatureFlags = {
    experimentOverlayActions: value.experimentOverlayActions,
    f1Experiments: value.f1Experiments,
    gameOverlays: value.gameOverlays,
    gt7: value.gt7,
    leaderboard: value.leaderboard,
    liveSpotterEngineer: value.liveSpotterEngineer,
    racePlanner: value.racePlanner,
    raceRoom: value.raceRoom,
  };
  setFeatureFlags(flags);
  return flags;
}
