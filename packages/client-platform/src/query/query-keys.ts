import type { GameId } from "@raceiq/shared/games/ids";

export const queryKeys = {
  laps: ["laps"] as const,
  iracingIncidentReport: (sessionId: number | null) => ["laps", "iracing-incidents", sessionId] as const,
  settings: ["settings"] as const,
  storageSessions: ["storage", "sessions"] as const,
  recordingDirectoryStatus: ["storage", "recording-directory", "status"] as const,
  recordingLayoutMigration: ["storage", "layout-migration"] as const,
  sessionDownsampleStatus: ["storage", "session-downsample"] as const,
  recordingDirectorySelect: ["storage", "recording-directory", "select"] as const,
  recordingLayoutMigrationStart: ["storage", "layout-migration", "start"] as const,
  splitMigration: ["storage", "split-migration"] as const,
  splitMigrationStart: ["storage", "split-migration", "start"] as const,
  recordingDirectoryMove: ["storage", "recording-directory", "move"] as const,
  cacheStatus: ["cache", "status"] as const,
  trackName: (key: number | string) => ["track-name", key] as const,
  trackSectors: (key: number | string) => ["track-sectors", key] as const,
  trackSectorBoundaries: (key: number | string) => ["track-sector-boundaries", key] as const,
  trackOutline: (key: number | string) => ["track-outline", key] as const,
  /** Omit `gameId` to match every game's replay of the lap. */
  lapSemanticTelemetry: (lapId: number | null, gameId?: GameId | null) =>
    gameId === undefined ? (["lap-semantic-telemetry", lapId] as const) : (["lap-semantic-telemetry", lapId, gameId] as const),
  /** Omit `gameId` to match every game's replay of the lap. */
  lapReplayParts: (lapId: number | null, gameId?: GameId | null) =>
    gameId === undefined ? (["lap-replay-parts", lapId] as const) : (["lap-replay-parts", lapId, gameId] as const),
  sessions: ["sessions"] as const,
  tracks: ["tracks"] as const,
  carName: (key: number | string) => ["car-name", key] as const,
  userTunes: ["user-tunes"] as const,
  catalogTunes: ["catalog-tunes"] as const,
  driverProfile: (gameId: GameId | null) => ["driver-profile", gameId] as const,
  driverProfileRuns: (gameId: GameId | null) => ["driver-profile-runs", gameId] as const,
  sessionResults: ["session-result"] as const,
  sessionResult: (sessionId: number | null, gameId: GameId | null) => ["session-result", sessionId, gameId] as const,
  raceResultSummaries: ["race-result-summary"] as const,
  raceResultSummary: (gameId: GameId | null, trackId?: string) => ["race-result-summary", gameId, trackId] as const,
  raceResultRecents: ["race-result-recent"] as const,
  raceResultRecent: (gameId: GameId | null) => ["race-result-recent", gameId] as const,
};
