import type { GameId } from "../../games/ids";

export type GamePackError = "network" | "not-found" | "invalid-archive" | "disk";

export interface GamePackStatus {
  gameId: GameId;
  state: "queued" | "downloading" | "ready" | "failed";
  /** Set only while downloading. */
  progress: { receivedBytes: number; totalBytes: number } | null;
  /** Set only when failed. */
  error: GamePackError | null;
  /** An older version is in use until this one is ready. */
  usingOlderVersion: boolean;
}

/** WebSocket notification with the full list, sent on state changes and throttled for progress. */
export interface AssetPacksMessage {
  type: "asset-packs";
  packs: GamePackStatus[];
}

export interface ReleaseInfo {
  version: string;
  notes: string;
  date: string;
}

export interface VersionInfo {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  updatesDisabled: boolean;
  externalUpdateUrl: string | null;
  /** All releases newer than current version */
  newReleases: ReleaseInfo[];
  /** Deprecated compatibility field; release history now comes from API bodies. */
  fullReleaseNotes: string | null;
  currentReleaseNotes: string | null;
  currentReleaseDate: string | null;
  lastChecked: string | null;
  checked: boolean;
  /** The native desktop app installs updates; show the desktop update dialog. */
  desktop: boolean;
  /** `latest.json` notes for the version the desktop app can install. */
  desktopRelease: { notes: string | null; date: string | null } | null;
  /** Shown games that have an asset pack; empty in bundled builds and until setup is finished. */
  packs: GamePackStatus[];
}
