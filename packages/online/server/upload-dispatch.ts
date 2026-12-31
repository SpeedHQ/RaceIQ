import { Effect } from "effect";
import { parseAcEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import type { OnlineError } from "../contracts/index";
import { OnlineAdapterError, type OnlineFailureCode } from "./adapter-error";
import { getOnlineRecordingError, isUploadOpen, MAX_ONLINE_UPLOAD_BYTES, type PreparedOnlineLapUpload } from "./payload";
import type { SendLapInput, SendLapResult } from "./send-lap";
import type { WorkerUpload } from "./worker-api";

export interface OnlineUploadContext { accountId: string; accountEpoch: string; revision: number }
interface OnlineUploadDispatchPort {
  getContext(): Promise<OnlineUploadContext | null>;
  isAuthorized(context: OnlineUploadContext): boolean;
  prepareRecording(lapId: number): Promise<PreparedOnlineLapUpload>;
  sendLap(input: SendLapInput, context: OnlineUploadContext, mayStart: () => boolean): Promise<SendLapResult>;
}
export interface OnlineUploadRow {
  lapId: number;
  gameId: string;
  trackId: string;
  carId: string;
  lapTimeMs: number;
  accountId: string;
  originalActivityId: string;
  lapGuid: string;
  result: string | null;
  requestAccountId: string | null;
  idempotencyKey: string | null;
  payloadFingerprint: string | null;
  retryAfter: string | null;
}
type OnlineUploadOutcome =
  | { result: "success"; remoteJobId: string; server: WorkerUpload; nextCheckAt: string | null }
  | { result: "not_ranked" | "recording_too_large" | "mode_not_allowed" };
export interface OnlineUploadStorage {
  readOnlineLapUpload(lapId: number): Promise<OnlineUploadRow | null>;
  retainOnlineLapRequest(lapId: number, request: { accountId: string; idempotencyKey: string; payloadFingerprint: string }, replacedKey: string | null): Promise<boolean>;
  settleOnlineLapUpload(lapId: number, accountId: string, idempotencyKey: string | null, outcome: OnlineUploadOutcome): Promise<boolean>;
  setOnlineLapRetryAfter(lapId: number, idempotencyKey: string | null, retryAfter: string | null): Promise<boolean>;
}
export type OnlineUploadAttemptResult = {
  /** `paused`: the last answer applies to every lap, so nothing is sent for now. */
  status: "success" | "not_ranked" | "rejected" | "skipped" | "retry" | "paused";
  error: OnlineError | null;
};
export type OnlineUploadDispatcher = (lapId: number, mayStart?: () => boolean) => Promise<OnlineUploadAttemptResult>;
export type UploadPageBoundary = { time: number; id: string };

const MINUTE_MS = 60_000;
export const FIRST_RESULT_CHECK_MS = MINUTE_MS;
const IN_PROGRESS_WAIT_MS = 10 * MINUTE_MS;
const LAP_WAIT_MS = 60 * MINUTE_MS;
/** The server can close a game for a while. */
const GAME_CLOSED_WAIT_MS = 8 * 60 * MINUTE_MS;
const UNUSABLE_RECORDING_WAIT_MS = 24 * 60 * MINUTE_MS;
/** Answers about the account or the service. `Infinity` waits for the driver: signing in or accepting terms changes the context. */
const ACCOUNT_WAIT_MS: Partial<Record<OnlineFailureCode, number>> = {
  offline: 5 * MINUTE_MS, service_unavailable: 5 * MINUTE_MS, not_connected: 5 * MINUTE_MS,
  uploads_paused: 30 * MINUTE_MS, not_invited: 60 * MINUTE_MS, rate_limited: 60 * MINUTE_MS,
  auth_failed: Infinity, consent_required: Infinity, policy_changed: Infinity, sharing_required: Infinity, account_unavailable: Infinity, app_update_required: Infinity,
};
const SKIPPED: OnlineUploadAttemptResult = { status: "skipped", error: null };

const call = <T>(run: () => Promise<T>) => Effect.tryPromise({ try: run, catch: (cause) => cause });
/** AC EVO names a track and its layout together; F1 has one layout per track. */
function serverTrack({ gameId, trackId }: Pick<OnlineUploadRow, "gameId" | "trackId">): { trackId: string; layoutId: string } | null {
  if (gameId !== "ac-evo") return { trackId, layoutId: "" };
  const track = parseAcEvoTrackId(trackId);
  return track ? { trackId: track.trackName, layoutId: track.trackConfiguration } : null;
}
const sameLap = (left: Omit<PreparedOnlineLapUpload, "isSourceCurrent" | "recording" | "fingerprint" | "setup" | "sourceRevision" | "sourceKind">, right: OnlineUploadRow) =>
  left.lapId === right.lapId && left.gameId === right.gameId && left.trackId === right.trackId && left.carId === right.carId &&
  left.lapTimeMs === right.lapTimeMs && left.ownerUserId === right.accountId && left.lapGuid === right.lapGuid &&
  left.originalActivityId === right.originalActivityId;

export function createOnlineUploadDispatcher(port: OnlineUploadDispatchPort, storage: OnlineUploadStorage, now: () => number = Date.now): OnlineUploadDispatcher {
  let pause: { accountEpoch: string; revision: number; until: number } | null = null;
  const at = (delay: number) => new Date(now() + delay).toISOString();

  const attempt = (lapId: number, mayStart: () => boolean) => Effect.gen(function* () {
    const context = yield* call(() => port.getContext());
    if (!context || !mayStart()) return SKIPPED;
    if (pause && pause.accountEpoch === context.accountEpoch && pause.revision === context.revision && now() < pause.until) {
      return { status: "paused", error: null } satisfies OnlineUploadAttemptResult;
    }
    const isAuthorized = () => mayStart() && port.isAuthorized(context);
    const row = yield* call(() => storage.readOnlineLapUpload(lapId));
    if (!row || !isUploadOpen(row.gameId) || row.accountId !== context.accountId || row.result !== null ||
        (row.retryAfter && Date.parse(row.retryAfter) > now()) || !isAuthorized()) return SKIPPED;
    let key = row.idempotencyKey;

    const hold = (delay: number, error: OnlineError) => call(() => storage.setOnlineLapRetryAfter(lapId, key, at(delay))).pipe(
      Effect.as({ status: "retry", error: { ...error, retryAfter: at(delay) } } satisfies OnlineUploadAttemptResult));
    const settle = (outcome: OnlineUploadOutcome, result: OnlineUploadAttemptResult) =>
      call(() => storage.settleOnlineLapUpload(lapId, context.accountId, key, outcome)).pipe(Effect.map((settled) => settled ? result : SKIPPED));

    const retainNewKey = (payloadFingerprint: string) => Effect.gen(function* () {
      const next = Bun.randomUUIDv7();
      const isRetained = yield* call(() => storage.retainOnlineLapRequest(lapId, {
        accountId: context.accountId, idempotencyKey: next, payloadFingerprint,
      }, key));
      if (isRetained) key = next;
      return isRetained;
    });

    const send = Effect.gen(function* () {
      const track = serverTrack(row);
      if (!track) return yield* Effect.fail(Object.assign(new Error("unknown_track"), { code: "unknown_track" }));
      const prepared = yield* call(() => port.prepareRecording(lapId));
      if (!sameLap(prepared, row)) return SKIPPED;
      if (prepared.recording.byteLength > MAX_ONLINE_UPLOAD_BYTES) return yield* Effect.fail(new OnlineAdapterError("recording_too_large", false));
      const isCurrent = async () => {
        if (!isAuthorized() || !await prepared.isSourceCurrent()) return false;
        const latest = await storage.readOnlineLapUpload(lapId);
        return latest !== null && latest.result === null && latest.idempotencyKey === key && sameLap(prepared, latest) && isAuthorized();
      };

      let needsKey = key === null || row.requestAccountId !== context.accountId || row.payloadFingerprint !== prepared.fingerprint;
      for (let tries = 0; tries < 2; tries++) {
        if (needsKey && !(yield* retainNewKey(prepared.fingerprint))) return SKIPPED;
        const idempotencyKey = key!;
        const sent = yield* call(() => port.sendLap({
          idempotencyKey, gameId: prepared.gameId, carId: prepared.carId, ...track,
          lapTimeMs: prepared.lapTimeMs, recording: prepared.recording, setup: prepared.setup, isCurrent,
        }, context, mayStart));
        if (sent.status === "not_ranked") return yield* settle({ result: "not_ranked" }, { status: "not_ranked", error: null });
        if (sent.upload.status === "expired") { needsKey = true; continue; }
        if (sent.upload.status === "reserved") break;
        return yield* settle({ result: "success", remoteJobId: sent.upload.id, server: sent.upload, nextCheckAt: at(FIRST_RESULT_CHECK_MS) }, { status: "success", error: null });
      }
      return yield* Effect.fail(new OnlineAdapterError("upload_in_progress", true));
    });

    /** Null leaves the failure to the lap's own rules. */
    const handleAdapterError = (cause: OnlineAdapterError, error: OnlineError): Effect.Effect<OnlineUploadAttemptResult, unknown> | null => {
      if (cause.code === "activity_revision_conflict" || (cause.code === "not_connected" && !isAuthorized())) return Effect.succeed(SKIPPED);
      const accountWait = ACCOUNT_WAIT_MS[cause.code];
      if (accountWait !== undefined) {
        pause = { accountEpoch: context.accountEpoch, revision: context.revision, until: now() + accountWait };
        return Effect.succeed<OnlineUploadAttemptResult>({ status: "retry", error: { ...error, retryAfter: Number.isFinite(accountWait) ? at(accountWait) : null } });
      }
      if (cause.code === "upload_in_progress") return hold(IN_PROGRESS_WAIT_MS, error);
      return cause.code === "unsupported_game" ? hold(GAME_CLOSED_WAIT_MS, error) : null;
    };

    return yield* send.pipe(Effect.catch((cause): Effect.Effect<OnlineUploadAttemptResult, unknown> => {
      const error = getOnlineRecordingError(cause);
      const handled = cause instanceof OnlineAdapterError ? handleAdapterError(cause, error) : null;
      if (handled) return handled;
      if (error.code === "recording_too_large" || error.code === "mode_not_allowed") return settle({ result: error.code }, { status: "rejected", error });
      if (cause instanceof OnlineAdapterError) return hold(LAP_WAIT_MS, error);
      return hold(error.retryable ? IN_PROGRESS_WAIT_MS : UNUSABLE_RECORDING_WAIT_MS, error);
    }));
  });
  return (lapId, mayStart = () => true) => Effect.runPromise(attempt(lapId, mayStart));
}
