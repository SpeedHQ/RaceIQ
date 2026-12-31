import type { OnlineErrorCode, UploadItem } from "@raceiq/online/contracts";
import { LEADERBOARD_GAMES } from "@raceiq/online/contracts/leaderboard";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, readDb } from "./index";
import { experimentRuns, experimentVersions, laps, sessions } from "./schema";
import { withDatabaseWrite } from "./write-coordination";
import { getLocalAccountOwner } from "./local-account-queries";
import { releaseLocalAccountOwnerSql } from "./migrations";
import { getRecordingInstallationId } from "./recording-origin";
import { isWholeLapSelf, type DriverAttributionStint } from "@raceiq/shared/driver-attribution";

interface OnlineUploadWinner {
  lapId: number;
  gameId: string;
  trackId: string;
  carId: string;
  lapTimeMs: number;
}
interface OnlineLapRequestState {
  accountId: string;
  originalActivityId: string;
  lapGuid: string;
  result: string | null;
  requestAccountId: string | null;
  idempotencyKey: string | null;
  payloadFingerprint: string | null;
  remoteJobId: string | null;
  uploadedAt: string | null;
  retryAfter: string | null;
}
interface OnlineLapUpload extends OnlineUploadWinner, OnlineLapRequestState {}
interface OnlineUploadWinnerPage { items: OnlineUploadWinner[]; nextCursor: number | null }
interface RetainedOnlineLapRequest {
  accountId: string;
  idempotencyKey: string;
  payloadFingerprint: string;
}
/** What the server last said about a sent lap. `removed` is ours: the server no longer has it. */
interface OnlineLapServerState {
  status: "reserved" | "waiting" | "checking" | "held" | "accepted" | "refused" | "failed" | "expired" | "removed";
  reason: string | null;
  rank: number | null;
}
type OnlineLapOutcome =
  | { result: "success"; remoteJobId: string; server: OnlineLapServerState; nextCheckAt: string | null }
  | { result: "not_ranked" | OnlineErrorCode };
interface SentOnlineLap { lapId: number; remoteJobId: string; uploadedAt: string }

interface UploadRow extends OnlineUploadWinner, OnlineLapRequestState {
  serverStatus: OnlineLapServerState["status"] | null;
  serverReason: string | null;
  rank: number | null;
  stintsJson: string;
  sourceClockDomain: string;
  sourceLapStartMs: number;
  sourceLapEndMs: number;
  sourceValid: number;
  installationId: string;
}

const knownUploadErrorCodes: OnlineErrorCode[] = ["offline","service_unavailable","policy_unavailable","policy_changed","not_connected","auth_failed","auth_cancelled","consent_required","stale_state","invalid_request","preferences_failed","sharing_required","rate_limited","not_invited","uploads_paused","upload_in_progress","not_found","unsupported_game","mode_not_allowed","app_update_required","unknown_track","unknown_car","ineligible_lap","capture_active","driver_identity_required","mixed_driver_lap","activity_identity_ambiguous","activity_revision_conflict","activity_owner_conflict","lap_owner_conflict","lap_identity_conflict","f1_sanitization_failed","validation_rejected","account_unavailable","unsupported_recording_format","recording_too_large","recording_not_ready","unpublish_failed","external_open_failed","internal_error"];

const unreadableDriver = sql`l.is_valid=1 AND (l.classification IS NULL OR l.classification='pace') AND l.lap_time>0 AND l.online_upload_result IS NULL
  AND l.driver_attribution='Unknown' AND json_extract(l.driver_attribution_stints,'$[0].source')='ac-evo-native-unavailable'`;
/** Fastest lap of each track and car that would be sent, had its game version said who drove it. */
const heldForUnreadableDriver = (accountId: string) => sql`s.game_id='ac-evo' AND s.track_id NOT IN ('','-1') AND s.car_id NOT IN ('','-1') AND ${unreadableDriver}
  AND s.recording_origin='native_capture' AND s.recording_installation_id=${getRecordingInstallationId()}
  AND s.ownership='mine' AND s.owner_user_id=${accountId} AND s.cloud_import_origin IS NULL AND s.cloud_import_lap_id IS NULL
  AND NOT EXISTS(SELECT 1 FROM online_fastest_combo_laps w WHERE w.game_id=s.game_id AND w.track_id=s.track_id AND w.car_id=s.car_id
    AND w.lap_id IS NOT NULL AND w.lap_time_ms<=l.lap_time*1000)
  AND l.id=(SELECT l.id FROM laps l JOIN sessions fastest ON fastest.id=l.session_id
    WHERE fastest.game_id=s.game_id AND fastest.track_id=s.track_id AND fastest.car_id=s.car_id AND fastest.owner_user_id=s.owner_user_id
      AND fastest.recording_origin=s.recording_origin AND fastest.recording_installation_id=s.recording_installation_id
      AND fastest.ownership=s.ownership AND ${unreadableDriver}
    ORDER BY l.lap_time,l.id LIMIT 1)`;

type UploadView = "queue" | "history";
type UploadPageRow = UploadRow & { admittedAt: string; resultAt: string | null };

const uploadViewFilter = (view: UploadView, accountId: string) => view === "queue"
  ? sql`EXISTS(SELECT 1 FROM online_fastest_combo_laps w WHERE w.lap_id=l.id) AND ${sendableWhere} AND s.owner_user_id=${accountId}`
  : sql`((l.online_account_id=${accountId} AND l.online_upload_result IS NOT NULL) OR (${heldForUnreadableDriver(accountId)}))`;

const uploadViewOrder = (view: UploadView) => view === "queue"
  ? sql`l.online_evaluated_at ASC,('lap:'||l.id) ASC`
  : sql`COALESCE(l.online_result_at,l.online_evaluated_at) DESC,('lap:'||l.id) DESC`;

function afterUploadBoundary(view: UploadView, boundary: { time: number; id: string } | null) {
  if (!boundary) return sql``;
  const time = new Date(boundary.time).toISOString();
  return view === "queue"
    ? sql`AND (l.online_evaluated_at>${time} OR (l.online_evaluated_at=${time} AND ('lap:'||l.id)>${boundary.id}))`
    : sql`AND (COALESCE(l.online_result_at,l.online_evaluated_at)<${time} OR (COALESCE(l.online_result_at,l.online_evaluated_at)=${time} AND ('lap:'||l.id)<${boundary.id}))`;
}

function isSendable(row: UploadPageRow, installationId: string): boolean {
  return eligible(row, installationId) && Number.isSafeInteger(row.lapId) && Number.isSafeInteger(row.lapTimeMs) && row.lapTimeMs > 0;
}

function toUploadItem(row: UploadPageRow): UploadItem {
  const timestamp = row.resultAt ?? row.admittedAt;
  return { id: `lap:${row.lapId}`, kind: "lap", gameId: row.gameId || null, lapId: row.lapId, lapGuid: row.lapGuid || null,
    trackId: row.trackId || null, carId: row.carId || null, admittedAt: row.admittedAt, updatedAt: timestamp,
    settledAt: row.result === null ? null : timestamp, attemptCount: null, nextAttemptAt: row.result === null ? row.retryAfter : null,
    acceptedAt: row.uploadedAt, remoteJobId: row.remoteJobId, ...uploadProgress(row) };
}

const uploadRowBoundary = (row: UploadPageRow, view: UploadView) =>
  ({ time: Date.parse(view === "queue" ? row.admittedAt : row.resultAt ?? row.admittedAt), id: `lap:${row.lapId}` });

/** Null for a queued lap whose stored evidence no longer allows sending it. */
function readUploadRow(row: UploadPageRow, view: UploadView, installationId: string): UploadItem | null {
  if (view === "history") row.result ??= "unsupported_recording_format";
  else if (!isSendable(row, installationId)) return null;
  return toUploadItem(row);
}

/** Read stable, account-scoped lap queue/history rows for the public upload page. */
export async function readLapUploadItems(accountId: string, view: UploadView, boundary: { time: number; id: string } | null, limit: number): Promise<UploadItem[]> {
  if (!accountId || await getLocalAccountOwner() !== accountId || !Number.isSafeInteger(limit) || limit < 1) return [];
  const boundedLimit = Math.min(limit, 101);

  const installationId = getRecordingInstallationId();
  const items: UploadItem[] = [];
  let scannedBoundary = boundary;
  while (items.length < boundedLimit) {
    const rows = await readDb.all<UploadPageRow>(sql`SELECT ${selectWinnerFields},${requestFields},l.online_evaluated_at AS admittedAt,l.online_result_at AS resultAt
      FROM laps l JOIN sessions s ON s.id=l.session_id
      WHERE ${uploadViewFilter(view, accountId)}
        ${afterUploadBoundary(view, scannedBoundary)}
      ORDER BY ${uploadViewOrder(view)} LIMIT ${boundedLimit}`);
    if (rows.length === 0) break;
    for (const row of rows) {
      scannedBoundary = uploadRowBoundary(row, view);
      const item = readUploadRow(row, view, installationId);
      if (item) items.push(item);
      if (items.length === boundedLimit) break;
    }
    if (rows.length < boundedLimit) break;
  }
  return items;
}

const MAX_PAGE_SIZE = 250;
const supportedGameSql = sql` s.game_id IN ('acc','ac-evo','iracing','lmu','f1-2025') AND (s.game_id<>'f1-2025' OR s.car_id='41') `;
function decodeStints(json: string): DriverAttributionStint[] | null {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) && value.every((item) => item !== null && typeof item === "object")
      ? value as DriverAttributionStint[] : null;
  } catch { return null; }
}
function eligible(row: UploadRow, installationId: string): boolean {
  const stints = decodeStints(row.stintsJson);
  return row.sourceValid === 1 && row.installationId === installationId && row.gameId !== "" && row.trackId !== "" && row.trackId !== "-1" && row.carId !== "" && row.carId !== "-1" &&
    stints !== null && isWholeLapSelf(stints, row.sourceLapStartMs, row.sourceLapEndMs, row.sourceClockDomain);
}

type UploadProgress = Pick<UploadItem, "delivery" | "validation" | "publication" | "refusalReason" | "rank" | "error">;
function uploadProgress({ result, serverStatus, serverReason, rank }: UploadRow): UploadProgress {
  const none: UploadProgress = { delivery: "awaiting", validation: "not_requested", publication: "not_requested", refusalReason: null, rank: null, error: null };
  if (result === null) return none;
  if (result === "not_ranked") return { ...none, delivery: "superseded", validation: "not_ranked" };
  if (result !== "success") return { ...none, delivery: "rejected", error: { code: uploadErrorCode(result), retryable: false, retryAfter: null } };
  const sent: UploadProgress = { ...none, delivery: "accepted" };
  switch (serverStatus) {
    case "reserved": case "waiting": case "checking": return { ...sent, validation: "pending" };
    case "held": return { ...sent, validation: "held" };
    case "accepted": return { ...sent, validation: "validated", publication: "public", rank };
    case "refused": case "failed": case "expired": return { ...sent, validation: "rejected", refusalReason: serverReason };
    case "removed": return { ...sent, delivery: "withdrawn", validation: "unavailable", publication: "withdrawn" };
    case null: return { ...sent, validation: "unavailable", publication: "unavailable" };
  }
}
function uploadErrorCode(value: string): OnlineErrorCode {
  return knownUploadErrorCodes.includes(value as OnlineErrorCode) ? value as OnlineErrorCode : "validation_rejected";
}
const selectWinnerFields = sql`l.id AS lapId,s.game_id AS gameId,s.track_id AS trackId,s.car_id AS carId,
  CAST(ROUND(CASE WHEN l.total_time_ms>0 THEN l.total_time_ms ELSE l.lap_time*1000 END) AS INTEGER) AS lapTimeMs`;
const requestFields = sql`s.owner_user_id AS accountId,s.original_activity_id AS originalActivityId,l.lap_guid AS lapGuid,
  l.online_upload_result AS result,l.online_account_id AS requestAccountId,l.online_idempotency_key AS idempotencyKey,
  l.online_payload_fingerprint AS payloadFingerprint,l.online_remote_job_id AS remoteJobId,
  l.online_uploaded_at AS uploadedAt,l.online_retry_after AS retryAfter,l.online_server_status AS serverStatus,
  l.online_server_reason AS serverReason,l.online_rank AS rank,l.driver_attribution_stints AS stintsJson,
  l.source_clock_domain AS sourceClockDomain,l.source_lap_start_ms AS sourceLapStartMs,l.source_lap_end_ms AS sourceLapEndMs,
  l.is_valid AS sourceValid,s.recording_installation_id AS installationId`;
const eligibleJoins = sql`FROM online_fastest_combo_laps w JOIN laps l ON l.id=w.lap_id JOIN sessions s ON s.id=l.session_id`;
const eligibleWhere = sql`l.is_valid=1 AND (l.classification IS NULL OR l.classification='pace') AND l.lap_time>0 AND l.driver_attribution='Self' AND l.lap_guid IS NOT NULL AND l.driver_attribution_stints IS NOT NULL
  AND l.source_clock_domain IS NOT NULL AND l.source_lap_start_ms IS NOT NULL AND l.source_lap_end_ms IS NOT NULL
  AND l.online_upload_blocked_reason IS NULL
  AND s.recording_origin='native_capture' AND s.recording_installation_id=${getRecordingInstallationId()}
  AND s.ownership='mine' AND s.owner_user_id IS NOT NULL AND s.cloud_import_origin IS NULL AND s.cloud_import_lap_id IS NULL
  AND ${supportedGameSql}`;
/** Winners are kept for every supported game, but not every game has a leaderboard. */
const hasLeaderboard = sql`s.game_id IN (${sql.join(LEADERBOARD_GAMES.map((gameId) => sql`${gameId}`), sql`,`)})`;
const sendableWhere = sql`${eligibleWhere} AND ${hasLeaderboard} AND l.online_upload_result IS NULL`;

/** Gives every combo whose winner was deleted or disqualified its next best stored lap, or forgets the combo. */
export async function refillOnlineWinners(): Promise<void> {
  const emptyCombos = sql`SELECT game_id AS gameId,track_id AS trackId,car_id AS carId FROM online_fastest_combo_laps WHERE lap_id IS NULL`;
  if ((await readDb.all(sql`${emptyCombos} LIMIT 1`)).length === 0) return;
  const installationId = getRecordingInstallationId();
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    for (const { gameId, trackId, carId } of await tx.all<Pick<OnlineUploadWinner, "gameId" | "trackId" | "carId">>(emptyCombos)) {
      const candidates = await tx.all<UploadRow>(sql`SELECT ${selectWinnerFields},l.driver_attribution_stints AS stintsJson,
        l.source_clock_domain AS sourceClockDomain,l.source_lap_start_ms AS sourceLapStartMs,l.source_lap_end_ms AS sourceLapEndMs,
        l.is_valid AS sourceValid,s.recording_installation_id AS installationId
        FROM laps l JOIN sessions s ON s.id=l.session_id
        WHERE ${eligibleWhere} AND s.game_id=${gameId} AND s.track_id=${trackId} AND s.car_id=${carId} ORDER BY lapTimeMs,l.id`);
      const best = candidates.find((row) => eligible(row, installationId));
      const combo = sql`game_id=${gameId} AND track_id=${trackId} AND car_id=${carId}`;
      await tx.run(best
        ? sql`UPDATE online_fastest_combo_laps SET lap_id=${best.lapId},lap_time_ms=${best.lapTimeMs} WHERE ${combo}`
        : sql`DELETE FROM online_fastest_combo_laps WHERE ${combo}`);
    }
  }));
}

/** Current eligible winners set before `recordedBefore`, ordered by selected lap ID; cursor is independent of initialization. */
export async function getOnlineUploadWinnerPage(afterLapId: number | null, limit: number, recordedBefore = new Date()): Promise<OnlineUploadWinnerPage> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Upload winner page limit must be a positive integer");
  const ownerId = await getLocalAccountOwner();
  if (!ownerId) return { items: [], nextCursor: null };
  const boundedLimit = Math.min(limit, MAX_PAGE_SIZE);
  const rows = await readDb.all<UploadRow>(sql`SELECT ${selectWinnerFields},${requestFields}
    ${eligibleJoins} WHERE ${sendableWhere} AND s.owner_user_id=${ownerId} AND l.id>${afterLapId ?? 0} AND datetime(l.created_at)<=datetime(${recordedBefore.toISOString()})
    ORDER BY l.id LIMIT ${boundedLimit + 1}`);
  const hasMore = rows.length > boundedLimit;
  const scanned = rows.slice(0, boundedLimit);
  const installationId = getRecordingInstallationId();
  const items = scanned.filter((row) => eligible(row, installationId) && Number.isSafeInteger(row.lapId) && Number.isSafeInteger(row.lapTimeMs) && row.lapTimeMs > 0)
    .map(({ lapId, gameId, trackId, carId, lapTimeMs }) => ({ lapId, gameId, trackId, carId, lapTimeMs }));
  return { items, nextCursor: hasMore ? scanned.at(-1)?.lapId ?? null : null };
}

/** Recheck origin, attribution, validity and current winner immediately before transport. */
export async function readOnlineLapUpload(lapId: number): Promise<OnlineLapUpload | null> {
  if (!Number.isSafeInteger(lapId) || lapId < 1) return null;
  const ownerId = await getLocalAccountOwner();
  if (!ownerId) return null;
  const rows = await readDb.all<UploadRow>(sql`SELECT ${selectWinnerFields},${requestFields}
    ${eligibleJoins} WHERE ${eligibleWhere} AND l.id=${lapId} AND s.owner_user_id=${ownerId} LIMIT 1`);
  const row = rows[0];
  if (!row || !eligible(row, getRecordingInstallationId()) || !row.originalActivityId || !row.lapGuid || !Number.isSafeInteger(row.lapTimeMs) || row.lapTimeMs <= 0) return null;
  return { lapId: row.lapId, gameId: row.gameId, trackId: row.trackId, carId: row.carId, lapTimeMs: row.lapTimeMs,
    accountId: row.accountId, originalActivityId: row.originalActivityId, lapGuid: row.lapGuid, result: row.result,
    requestAccountId: row.requestAccountId, idempotencyKey: row.idempotencyKey, payloadFingerprint: row.payloadFingerprint,
    remoteJobId: row.remoteJobId, uploadedAt: row.uploadedAt, retryAfter: row.retryAfter };
}

/** Saves the key before anything is sent, only for the still-current winner, and only over the key the caller last saw. */
export async function retainOnlineLapRequest(lapId: number, request: RetainedOnlineLapRequest, replacedKey: string | null): Promise<boolean> {
  if (!request.accountId || !request.idempotencyKey || !request.payloadFingerprint) return false;
  if (await getLocalAccountOwner() !== request.accountId || !await readOnlineLapUpload(lapId)) return false;
  const saved = await withDatabaseWrite(() => db.run(sql`UPDATE laps SET online_account_id=${request.accountId},
    online_idempotency_key=${request.idempotencyKey},online_payload_fingerprint=${request.payloadFingerprint},online_retry_after=NULL
    WHERE id=${lapId} AND online_upload_blocked_reason IS NULL AND online_upload_result IS NULL AND online_idempotency_key IS ${replacedKey}
      AND EXISTS(SELECT 1 FROM online_fastest_combo_laps w WHERE w.lap_id=laps.id)
      AND EXISTS(SELECT 1 FROM sessions s WHERE s.id=laps.session_id AND s.owner_user_id=${request.accountId}
        AND s.recording_origin='native_capture' AND s.recording_installation_id=${getRecordingInstallationId()})`));
  return saved.rowsAffected === 1;
}

function sentLapValues(outcome: OnlineLapOutcome) {
  if (outcome.result !== "success") return { remoteJobId: null, status: null, reason: null, rank: null, nextCheckAt: null };
  const { remoteJobId, server, nextCheckAt } = outcome;
  return { remoteJobId, status: server.status, reason: server.reason, rank: server.rank, nextCheckAt };
}

/** Ends the sending of one lap: it was sent, or it never will be. A lap that never counts leaves its place to the next best one. */
export async function settleOnlineLapUpload(lapId: number, accountId: string, idempotencyKey: string | null, outcome: OnlineLapOutcome): Promise<boolean> {
  const sent = sentLapValues(outcome);
  const resultAt = new Date().toISOString();
  const uploadedAt = outcome.result === "success" ? resultAt : null;
  const isOutOfTheRunning = outcome.result === "mode_not_allowed";
  const updated = await withDatabaseWrite(() => db.transaction(async (tx) => {
    const settled = await tx.run(sql`UPDATE laps SET online_upload_result=${outcome.result},online_account_id=${accountId},
    online_remote_job_id=${sent.remoteJobId},online_uploaded_at=${uploadedAt},online_result_at=${resultAt},
    online_server_status=${sent.status},online_server_reason=${sent.reason},online_rank=${sent.rank},
    online_retry_after=${sent.nextCheckAt},
    online_upload_blocked_reason=${isOutOfTheRunning ? outcome.result : null}
    WHERE id=${lapId} AND online_idempotency_key IS ${idempotencyKey} AND online_upload_result IS NULL`);
    if (isOutOfTheRunning && settled.rowsAffected === 1) await tx.run(sql`UPDATE online_fastest_combo_laps SET lap_id=NULL,lap_time_ms=NULL WHERE lap_id=${lapId}`);
    return settled;
  }));
  return updated.rowsAffected === 1;
}

const MAX_LAP_SETUP_BYTES = 64 * 1024;
/** The exact setup file the driver confirmed for the AC EVO test run this lap belongs to. Null when that is not certain. */
export async function getConfirmedLapSetup(lapId: number): Promise<{ content: Uint8Array; sha256: string } | null> {
  const rows = await readDb.select({ content: experimentVersions.setupContent, sha256: experimentVersions.setupSha256 })
    .from(laps)
    .innerJoin(sessions, eq(sessions.id, laps.sessionId))
    .innerJoin(experimentRuns, eq(experimentRuns.id, laps.experimentRunId))
    .innerJoin(experimentVersions, and(eq(experimentVersions.id, laps.experimentVersionId), eq(experimentVersions.id, experimentRuns.versionId)))
    .where(and(eq(laps.id, lapId), eq(sessions.gameId, "ac-evo"), isNotNull(experimentRuns.setupConfirmedAt)))
    .limit(1);
  const { content, sha256 } = rows[0] ?? {};
  if (!content?.byteLength || content.byteLength > MAX_LAP_SETUP_BYTES || !sha256) return null;
  return new Bun.CryptoHasher("sha256").update(content).digest("hex") === sha256.toLowerCase() ? { content, sha256: sha256.toLowerCase() } : null;
}

export async function setOnlineLapRetryAfter(lapId: number, idempotencyKey: string | null, retryAfter: string | null): Promise<boolean> {
  const updated = await withDatabaseWrite(() => db.run(sql`UPDATE laps SET online_retry_after=${retryAfter}
    WHERE id=${lapId} AND online_idempotency_key IS ${idempotencyKey} AND online_upload_result IS NULL`));
  return updated.rowsAffected === 1;
}

/** Sent laps whose next check is due: first the ones without a result, then the accepted ones, which may be removed later. */
export async function getOnlineLapsToFollow(accountId: string, now: Date): Promise<SentOnlineLap[]> {
  return readDb.all<SentOnlineLap>(sql`SELECT id AS lapId,online_remote_job_id AS remoteJobId,online_uploaded_at AS uploadedAt FROM laps
    WHERE online_account_id=${accountId} AND online_upload_result='success' AND online_remote_job_id IS NOT NULL
      AND online_server_status IN ('reserved','waiting','checking','held','accepted')
      AND (online_retry_after IS NULL OR online_retry_after<=${now.toISOString()})
    ORDER BY online_server_status='accepted',online_retry_after,id LIMIT 20`);
}

/** A held lap can be removed as well: it is on the server and may still get a place. */
export async function getAcceptedOnlineLap(accountId: string, remoteJobId: string): Promise<{ lapId: number } | null> {
  const rows = await readDb.all<{ lapId: number }>(sql`SELECT id AS lapId FROM laps
    WHERE online_account_id=${accountId} AND online_remote_job_id=${remoteJobId} AND online_server_status IN ('accepted','held')`);
  return rows[0] ?? null;
}

/** A removed lap stays settled, so it is never sent again. */
export async function setOnlineLapServerState(lapId: number, remoteJobId: string, server: OnlineLapServerState, nextCheckAt: string | null): Promise<boolean> {
  const updated = await withDatabaseWrite(() => db.run(sql`UPDATE laps SET online_server_status=${server.status},online_server_reason=${server.reason},
    online_rank=${server.rank},online_retry_after=${nextCheckAt}
    WHERE id=${lapId} AND online_remote_job_id=${remoteJobId} AND online_server_status<>'removed'`));
  return updated.rowsAffected === 1;
}

export async function setOnlineLapNextCheck(lapId: number, remoteJobId: string, nextCheckAt: string): Promise<boolean> {
  const updated = await withDatabaseWrite(() => db.run(sql`UPDATE laps SET online_retry_after=${nextCheckAt}
    WHERE id=${lapId} AND online_remote_job_id=${remoteJobId} AND online_server_status IN ('reserved','waiting','checking','held','accepted')`));
  return updated.rowsAffected === 1;
}

/** The file never reached the server, so the lap goes back to waiting and gets a new key. */
export async function reofferOnlineLap(lapId: number, remoteJobId: string): Promise<boolean> {
  const updated = await withDatabaseWrite(() => db.run(sql`UPDATE laps SET online_upload_result=NULL,online_uploaded_at=NULL,online_result_at=NULL,
    online_account_id=NULL,online_idempotency_key=NULL,online_payload_fingerprint=NULL,online_remote_job_id=NULL,online_retry_after=NULL,
    online_server_status=NULL,online_server_reason=NULL,online_rank=NULL
    WHERE id=${lapId} AND online_remote_job_id=${remoteJobId} AND online_server_status<>'removed'`));
  return updated.rowsAffected === 1;
}

/** Call only after the server confirmed that this account was deleted; a new account can then sign in and send its laps again. */
export async function releaseLocalAccountOwner(accountId: string): Promise<void> {
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    const owner = await tx.all<{ accountId: string | null }>(sql`SELECT online_user_id AS accountId FROM local_account_owner WHERE id=1`);
    if (owner[0]?.accountId !== accountId) return;
    for (const statement of releaseLocalAccountOwnerSql) await tx.run(sql.raw(statement));
    await tx.run(sql`UPDATE laps SET online_upload_result=NULL,online_uploaded_at=NULL,online_result_at=NULL,online_account_id=NULL,
      online_idempotency_key=NULL,online_identity_json=NULL,online_payload_fingerprint=NULL,online_reservation_token=NULL,
      online_remote_job_id=NULL,online_retry_after=NULL,online_server_status=NULL,online_server_reason=NULL,online_rank=NULL
      WHERE online_account_id=${accountId}`);
  }));
}

export async function getOnlineLapUploadStatus(accountId: string): Promise<{ queued: number; rejected: number; lastSyncedAt: string | null }> {
  if (!accountId || await getLocalAccountOwner() !== accountId) return { queued: 0, rejected: 0, lastSyncedAt: null };
  const candidates = await readDb.all<UploadRow>(sql`SELECT ${selectWinnerFields},${requestFields} ${eligibleJoins}
    WHERE ${sendableWhere} AND s.owner_user_id=${accountId}`);
  const rejected = await readDb.all<{ rejected: number }>(sql`SELECT COUNT(*) AS rejected FROM laps WHERE online_account_id=${accountId} AND online_upload_result IS NOT NULL AND (online_upload_result NOT IN ('success','not_ranked') OR online_server_status IN ('refused','failed'))`);
  const synced = await readDb.all<{ lastSyncedAt: string | null }>(sql`SELECT MAX(online_uploaded_at) AS lastSyncedAt FROM laps WHERE online_account_id=${accountId} AND online_upload_result='success'`);
  return { queued: candidates.filter(row => eligible(row, getRecordingInstallationId()) && Number.isSafeInteger(row.lapTimeMs) && row.lapTimeMs > 0).length,
    rejected: Number(rejected[0]?.rejected ?? 0), lastSyncedAt: synced[0]?.lastSyncedAt ?? null };
}
