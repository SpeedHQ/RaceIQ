import { CHANNEL_PLATFORMS, isChannelPlatform, isChannelSignInUrl } from "../../contracts/channels";
import type { ChannelConnection, ChannelPlatform, ConnectChannelResult, ConnectResult, OnlineCommandResult, OnlineConnection, OnlineConsent, OnlineError, OnlineErrorCode, OnlineIdentity, OnlinePolicy, OnlinePreferences, OnlinePublication, OnlineState, OnlineSync, OnlineSyncBlock, OnlineTransportError, PolicyVersions, RaceIqOnlinePort } from "@raceiq/online/contracts";

export type { RaceIqOnlinePort };

export class OnlineTransportFailure extends Error implements OnlineTransportError {
  readonly kind = "transport";
  readonly code: OnlineTransportError["code"];
  readonly retryable: boolean;
  constructor(code: OnlineTransportError["code"]) {
    super(code);
    this.name = "OnlineTransportFailure";
    this.code = code;
    this.retryable = code === "backend_unreachable";
  }
}
export function isCurrentOnlineGeneration(requestGeneration: number, currentGeneration: number): boolean {
  return requestGeneration === currentGeneration;
}
export function isOnlineStateRevisionCurrent(current: OnlineState | undefined, next: OnlineState): boolean {
  return current === undefined || current.accountEpoch !== next.accountEpoch || next.revision >= current.revision;
}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isNullableString = (v: unknown): v is string | null => v === null || isString(v);
const isIso = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v) && Number.isFinite(Date.parse(v));
const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => Object.keys(value).length === expected.length && expected.every((key) => key in value);
const isHttpsUrl = (v: unknown): v is string => {
  if (typeof v !== "string") return false;
  try { const url = new URL(v); return url.protocol === "https:" && !url.username && !url.password; } catch { return false; }
};
const isLocalServer = (url: URL) => url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname);
/** Sign-in may only open the leaderboard server; a server on this computer is used in development and tests. */
export function isSignInUrl(url: URL, authOrigin: string | null): boolean {
  const isTrusted = isLocalServer(url) || (authOrigin === null ? url.protocol === "https:" : url.origin === authOrigin);
  return isTrusted && !url.username && !url.password && url.pathname === "/v1/auth/start";
}
/** Connecting a channel may only open that platform; the local server checks the address against its own settings as well. */
export function isChannelUrl(url: URL, platform: ChannelPlatform): boolean {
  return isChannelSignInUrl(url, platform) || (isLocalServer(url) && !url.username && !url.password);
}
const isEnum = <T extends string>(v: unknown, values: readonly T[]): v is T => values.some((candidate) => candidate === v);
const errorCodes: readonly OnlineErrorCode[] = ["offline", "service_unavailable", "policy_unavailable", "policy_changed", "not_connected", "auth_failed", "auth_cancelled", "consent_required", "sharing_required", "stale_state", "invalid_request", "preferences_failed", "rate_limited", "unsupported_game", "unknown_track", "unknown_car", "ineligible_lap", "capture_active", "driver_identity_required", "mixed_driver_lap", "activity_identity_ambiguous", "activity_revision_conflict", "activity_owner_conflict", "lap_owner_conflict", "lap_identity_conflict", "f1_sanitization_failed", "validation_rejected", "account_unavailable", "unsupported_recording_format", "recording_too_large", "recording_not_ready", "not_invited", "uploads_paused", "upload_in_progress", "sign_ups_closed", "not_found", "name_taken", "name_not_allowed", "name_changed_recently", "no_channel", "channel_cancelled", "channel_failed", "channel_expired", "unpublish_failed", "external_open_failed", "internal_error"];
const blocks: readonly OnlineSyncBlock[] = ["signed_out", "consent_required", "private", "preferences_unconfirmed", "offline", "service_unavailable", "account_unavailable"];
function isError(v: unknown): v is OnlineError { return isRecord(v) && hasExactKeys(v, ["code", "retryable", "retryAfter"]) && isEnum(v.code, errorCodes) && typeof v.retryable === "boolean" && (v.retryAfter === null || isIso(v.retryAfter)); }
function isVersions(v: unknown): v is PolicyVersions { return isRecord(v) && hasExactKeys(v, ["termsVersion", "privacyVersion"]) && isString(v.termsVersion) && isString(v.privacyVersion); }
function isPreferences(v: unknown): v is OnlinePreferences { return isRecord(v) && hasExactKeys(v, ["visibility"]) && isEnum(v.visibility, ["private", "public"] as const); }
function isConnection(v: unknown): v is OnlineConnection {
  if (!isRecord(v)) return false;
  if (v.status === "signed_out") return hasExactKeys(v, ["status"]);
  if (v.status === "signing_in") return hasExactKeys(v, ["status", "flowId"]) && isString(v.flowId);
  if (v.status === "error") return hasExactKeys(v, ["status", "error"]) && isError(v.error);
  return v.status === "connected" && hasExactKeys(v, ["status", "account"]) && isRecord(v.account) && (hasExactKeys(v.account, ["userId", "displayName", "avatarUrl"]) || hasExactKeys(v.account, ["userId", "displayName", "avatarUrl", "discordUsername"])) && isString(v.account.userId) && isString(v.account.displayName) && isNullableString(v.account.avatarUrl) && (!("discordUsername" in v.account) || v.account.discordUsername === null || isString(v.account.discordUsername));
}
function isPolicy(v: unknown): v is OnlinePolicy {
  if (!isRecord(v)) return false;
  if (v.status === "unavailable") return hasExactKeys(v, ["status", "error"]) && (v.error === null || isError(v.error));
  return v.status === "available" && hasExactKeys(v, ["status", "versions", "termsUrl", "privacyUrl"]) && isVersions(v.versions) && isHttpsUrl(v.termsUrl) && isHttpsUrl(v.privacyUrl);
}
function isConsent(v: unknown): v is OnlineConsent {
  if (!isRecord(v)) return false;
  if (v.status === "not_accepted") return hasExactKeys(v, ["status"]);
  if (v.status === "accepted") return hasExactKeys(v, ["status", "versions", "acceptedAt"]) && isVersions(v.versions) && isIso(v.acceptedAt);
  return v.status === "required" && hasExactKeys(v, ["status", "previousVersions"]) && (v.previousVersions === null || isVersions(v.previousVersions));
}
function isSync(v: unknown): v is OnlineSync {
  const count = (value: unknown) => value === null || Number.isSafeInteger(value) && Number(value) >= 0;
  return isRecord(v) && hasExactKeys(v, ["status", "blockedBy", "queued", "inFlight", "rejected", "lastSyncedAt", "lastError"]) && isEnum(v.status, ["idle", "running", "paused", "blocked"] as const) && (v.blockedBy === null || isEnum(v.blockedBy, blocks)) && count(v.queued) && count(v.inFlight) && count(v.rejected) && (v.lastSyncedAt === null || isIso(v.lastSyncedAt)) && (v.lastError === null || isError(v.lastError)) && ((v.status === "idle" || v.status === "running") ? v.blockedBy === null : v.blockedBy !== null);
}
function isPublication(v: unknown): v is OnlinePublication { return isRecord(v) && hasExactKeys(v, ["status", "error"]) && isEnum(v.status, ["none", "pending", "complete", "failed", "unavailable"] as const) && (v.error === null || isError(v.error)); }
function isChannel(v: unknown): boolean { return v === null || isRecord(v) && hasExactKeys(v, ["id", "name", "url"]) && isString(v.id) && isString(v.name) && isHttpsUrl(v.url); }
function isChannelConnection(v: unknown): v is ChannelConnection {
  if (!isRecord(v)) return false;
  if (v.status === "idle") return hasExactKeys(v, ["status"]);
  if (v.status === "waiting") return hasExactKeys(v, ["status", "platform"]) && isChannelPlatform(v.platform);
  return v.status === "error" && hasExactKeys(v, ["status", "platform", "error"]) && isChannelPlatform(v.platform) && isError(v.error);
}
function isIdentity(v: unknown): v is OnlineIdentity {
  return isRecord(v) && hasExactKeys(v, ["email", "signedInWithDiscord", "nameChosen", "nextNameChangeAt", "channels", "connectable", "channelConnection"]) && isNullableString(v.email) && typeof v.signedInWithDiscord === "boolean" && typeof v.nameChosen === "boolean"
    && (v.nextNameChangeAt === null || isIso(v.nextNameChangeAt)) && isRecord(v.channels) && hasExactKeys(v.channels, CHANNEL_PLATFORMS) && Object.values(v.channels).every(isChannel)
    && Array.isArray(v.connectable) && v.connectable.every(isChannelPlatform) && isChannelConnection(v.channelConnection);
}
function hasStateVersion(v: Record<string, unknown>): boolean {
  return v.contractVersion === 1 && Number.isSafeInteger(v.revision) && Number(v.revision) >= 0 && isString(v.accountEpoch);
}
function hasAccountState(v: Record<string, unknown>): boolean {
  return isEnum(v.service, ["available", "offline", "unavailable"] as const) && isConnection(v.connection) && (v.invited === null || typeof v.invited === "boolean") && typeof v.accountBlocked === "boolean" && (v.identity === null || isIdentity(v.identity));
}
function hasSharingState(v: Record<string, unknown>): boolean {
  return isPolicy(v.policy) && isConsent(v.consent) && (v.preferences === null || isPreferences(v.preferences)) && (v.persistedPreferences === null || isPreferences(v.persistedPreferences)) && isEnum(v.preferencePersistence, ["unconfirmed", "confirmed", "pending", "failed"] as const) && typeof v.uploadAllowed === "boolean" && isSync(v.sync) && isPublication(v.publicationWithdrawal);
}
export function isOnlineState(v: unknown): v is OnlineState {
  return isRecord(v) && hasExactKeys(v, ["contractVersion", "revision", "accountEpoch", "service", "connection", "invited", "accountBlocked", "identity", "policy", "consent", "preferences", "persistedPreferences", "preferencePersistence", "uploadAllowed", "sync", "publicationWithdrawal"]) && hasStateVersion(v) && hasAccountState(v) && hasSharingState(v);
}
export function isOnlineCommandResult(v: unknown): v is OnlineCommandResult { return isRecord(v) && typeof v.ok === "boolean" && hasExactKeys(v, v.ok ? ["ok", "state"] : ["ok", "error", "state"]) && isOnlineState(v.state) && (v.ok ? !("error" in v) : isError(v.error)); }
export function isConnect(v: unknown): v is ConnectResult { return isRecord(v) && typeof v.ok === "boolean" && hasExactKeys(v, v.ok ? ["ok", "state", "authorizationUrl", "flowId"] : ["ok", "state", "error"]) && isOnlineState(v.state) && (v.ok ? isString(v.authorizationUrl) && isString(v.flowId) : isError(v.error)); }
export function isConnectChannel(v: unknown): v is ConnectChannelResult { return isRecord(v) && typeof v.ok === "boolean" && hasExactKeys(v, v.ok ? ["ok", "state", "authorizationUrl"] : ["ok", "state", "error"]) && isOnlineState(v.state) && (v.ok ? isString(v.authorizationUrl) : isError(v.error)); }
type OnlineResponse = Pick<Response, "status" | "json">;
export async function receiveOnlineResponse<T>(response: OnlineResponse, validate: (value: unknown) => value is T, expected: readonly number[]): Promise<T> {
  let value: unknown;
  try { value = await response.json(); } catch { throw new OnlineTransportFailure("invalid_response"); }
  if (!expected.includes(response.status) || !validate(value)) throw new OnlineTransportFailure("invalid_response");
  if (isRecord(value) && "ok" in value) {
    if ((response.status >= 400 && value.ok !== false) || (response.status < 400 && value.ok === false)) throw new OnlineTransportFailure("invalid_response");
  }
  return value;
}
