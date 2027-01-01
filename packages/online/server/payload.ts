import { createHash } from "node:crypto";
import type { OnlineError } from "../contracts/index";
import { LEADERBOARD_GAME_IDS, type LeaderboardGameId } from "../contracts/leaderboard";
import { OnlineAdapterError } from "./adapter-error";

/** Other games are recorded and ranked locally, but have no leaderboard. */
export const isUploadOpen = (gameId: string): gameId is LeaderboardGameId => LEADERBOARD_GAME_IDS.has(gameId);
/** The leaderboard refuses anything larger. */
export const MAX_ONLINE_UPLOAD_BYTES = 20 * 1024 * 1024;

/** Only named public failures leave the worker; never parser errors or paths. */
export function getOnlineRecordingError(cause: unknown): OnlineError {
  if (cause instanceof OnlineAdapterError) {
    return { code: cause.code === "invalid_response" ? "internal_error" : cause.code, retryable: cause.retryable, retryAfter: cause.retryAfter };
  }
  const code = cause instanceof Error && "code" in cause ? cause.code : null;
  switch (code) {
    case "unsupported_recording_format": case "recording_too_large": case "ineligible_lap": case "mode_not_allowed": case "unknown_track":
    case "driver_identity_required": case "mixed_driver_lap": case "activity_identity_ambiguous":
    case "activity_owner_conflict": case "lap_identity_conflict":
      return { code, retryable: false, retryAfter: null };
    case "recording_not_ready":
      return { code, retryable: true, retryAfter: null };
    default:
      return { code: "service_unavailable", retryable: true, retryAfter: null };
  }
}

interface OnlineLapIdentity {
  lapGuid: string;
  originalActivityId: string;
  sourceRevision: string;
  sourceKind: "native_capture" | "verified_portable";
  ownerUserId: string;
}
export interface LapSetup {
  content: Uint8Array;
  sha256: string;
}
/** Prepared bytes are supplied by the per-lap recording producer, never a session slicer. */
export interface PreparedOnlineLapUpload extends OnlineLapIdentity {
  gameId: LeaderboardGameId;
  trackId: string;
  carId: string;
  lapId: number;
  lapTimeMs: number;
  recording: Uint8Array<ArrayBuffer>;
  fingerprint: string;
  /** The setup this lap was driven with, or null when that is not known for certain. */
  setup: LapSetup | null;
  /** Ephemeral source snapshot check; never persisted with immutable payload bytes. */
  isSourceCurrent(): Promise<boolean>;
}

export async function uploadPayloadFingerprint(recording: Uint8Array): Promise<string> {
  const hash = createHash("sha256");
  for (let offset = 0; offset < recording.byteLength; offset += 1024 * 1024) {
    await Bun.sleep(0);
    hash.update(recording.subarray(offset, offset + 1024 * 1024));
  }
  return hash.digest("hex");
}
