import type { GameId } from "../../games/ids";
export interface ReleaseFeatureFlags {
  readonly liveSpotterEngineer: boolean;
  readonly liveSpotterEngineerGameIds: readonly GameId[];
}

export function defaultFeatureFlags(production: boolean): ReleaseFeatureFlags {
  return {
    liveSpotterEngineer: !production,
    liveSpotterEngineerGameIds: production ? [] : ["acc"],
  };
}

export type LiveEngineerSubsystem = "race-engineer" | "opponent-pace" | "live-spotter";
const SUBSYSTEM_GAMES: Readonly<Record<LiveEngineerSubsystem, readonly GameId[]>> = {
  "race-engineer": ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu"],
  "opponent-pace": ["f1-2025", "acc", "iracing"],
  "live-spotter": ["acc", "iracing"],
};
export function isLiveEngineerSubsystemSupported(gameId: GameId, subsystem: LiveEngineerSubsystem): boolean {
  return SUBSYSTEM_GAMES[subsystem].includes(gameId);
}
export function isLiveEngineerSubsystemEnabled(flags: ReleaseFeatureFlags, gameId: GameId, subsystem: LiveEngineerSubsystem): boolean {
  return flags.liveSpotterEngineer && flags.liveSpotterEngineerGameIds.includes(gameId) && isLiveEngineerSubsystemSupported(gameId, subsystem);
}
export function isLiveEngineerEnabled(flags: ReleaseFeatureFlags, gameId: GameId): boolean {
  return (["race-engineer", "opponent-pace", "live-spotter"] as const).some((subsystem) =>
    isLiveEngineerSubsystemEnabled(flags, gameId, subsystem),
  );
}
export function isLiveSpotterEngineerEnabled(flags: ReleaseFeatureFlags, gameId: GameId): boolean {
  return isLiveEngineerSubsystemEnabled(flags, gameId, "live-spotter");
}
