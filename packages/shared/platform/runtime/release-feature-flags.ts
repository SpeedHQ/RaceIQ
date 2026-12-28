import type { GameId } from "../../games/ids";
export interface ReleaseFeatureFlags {
  readonly experimentOverlayActions: boolean;
  readonly f1Experiments: boolean;
  readonly gameOverlays: boolean;
  readonly gt7: boolean;
  readonly liveSpotterEngineer: boolean;
  readonly racePlanner: boolean;
}

export function defaultFeatureFlags(release: boolean): ReleaseFeatureFlags {
  return {
    experimentOverlayActions: !release,
    f1Experiments: !release,
    gameOverlays: !release,
    gt7: false,
    liveSpotterEngineer: true,
    racePlanner: !release,
  };
}

export type LiveEngineerSubsystem = "race-engineer" | "opponent-pace" | "live-spotter";
const SUBSYSTEM_GAMES: Readonly<Record<LiveEngineerSubsystem, readonly GameId[]>> = {
  "race-engineer": ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"],
  "opponent-pace": ["f1-2025", "acc", "iracing"],
  "live-spotter": ["acc", "ac-evo", "iracing"],
};
export function isLiveEngineerSubsystemSupported(gameId: GameId, subsystem: LiveEngineerSubsystem): boolean {
  return SUBSYSTEM_GAMES[subsystem].includes(gameId);
}
export function isLiveEngineerSubsystemEnabled(flags: ReleaseFeatureFlags, gameId: GameId, subsystem: LiveEngineerSubsystem): boolean {
  return flags.liveSpotterEngineer && isLiveEngineerSubsystemSupported(gameId, subsystem);
}
export function isLiveEngineerEnabled(flags: ReleaseFeatureFlags, gameId: GameId): boolean {
  return (["race-engineer", "opponent-pace", "live-spotter"] as const).some((subsystem) =>
    isLiveEngineerSubsystemEnabled(flags, gameId, subsystem),
  );
}
export function isLiveSpotterEngineerEnabled(flags: ReleaseFeatureFlags, gameId: GameId): boolean {
  return isLiveEngineerSubsystemEnabled(flags, gameId, "live-spotter");
}
