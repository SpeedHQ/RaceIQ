import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import type {
  CancelSignInInput, ConnectInput, ConnectResult, ConsentInput, DisplayNameInput,
  ExportAccountResult, OnlineCommandResult, OnlineConsent, OnlineError, OnlineIdentity, OnlineKeystore,
  OnlineMutationContext, OnlinePolicy, OnlineState, OnlineSyncBlock, OnlineVisibility, PolicyVersions, PreferencesInput, RaceIqOnlinePort,
} from "../contracts/index";
import { OnlineAdapterError } from "./adapter-error";
import { createDashboardSignIn } from "./dashboard-signin";
import { createDesktopAuth, SignInError, type DesktopAuth, type SignInAttempt } from "./desktop-auth";
import { sendLap, type SendLapInput, type SendLapResult } from "./send-lap";
import { OnlineStateStorage } from "./state-storage";
import { notifyOnlineSync } from "./sync-events";
import type { OnlineUploadContext } from "./upload-dispatch";
import { createWorkerApi, type WorkerApi, type WorkerProfile, type WorkerUpload } from "./worker-api";
import { OLD_ONLINE_SESSION_SECRET, ONLINE_SESSION_SECRET, type DashboardSignInAttempt, type DashboardSignInCompletion } from "./worker-protocol";

const POLICY_MAX_AGE_MS = 60 * 60_000;
const ACCOUNT_REFUSALS: ReadonlySet<string> = new Set(["sharing_required", "not_invited", "account_unavailable"]);
const POLICY_RETRY_MS = 30_000;
const ACCOUNT_MAX_AGE_MS = 10 * 60_000;
const SIGN_IN_TTL_MS = 10 * 60_000;
const STATE_ACCOUNT_MAX_AGE_MS = 30_000;

interface OnlineAccountContext { accountId: string; accountEpoch: string; revision: number }
type UploadStatus = { queued: number | null; inFlight: number | null; rejected: number | null; lastSyncedAt: string | null; lastError: OnlineError | null };
type PendingSignIn = { flowId: string; attempt: SignInAttempt; timer: ReturnType<typeof setTimeout>; completing: boolean };

export type OnlineServiceOptions = {
  storage?: OnlineStateStorage;
  keystore: OnlineKeystore;
  getUploadStatus?: (accountId: string) => Promise<UploadStatus | null>;
  onAccountConnected?: (onlineUserId: string, isCurrent: () => boolean) => Promise<void>;
  /** The account this PC's data belongs to, or null while no account claimed it. */
  getAccountOwner?: () => Promise<string | null>;
  /** Releases this PC once the server confirmed that the account is deleted. */
  onAccountDeleted?: (onlineUserId: string) => Promise<void>;
  redirectUri?: string;
  /** Required unless `onlineDisabled` is set. */
  baseUrl?: string;
  /** Where the sign-in page is, when it is not at `baseUrl`. */
  signInOrigin?: string;
  fetch?: typeof globalThis.fetch;
  onlineDisabled?: boolean;
  auth?: DesktopAuth;
  api?: WorkerApi;
};

export type RaceIqOnlineService = RaceIqOnlinePort & {
  beginDashboardSignIn(input: { callbackUrl: string }): Promise<DashboardSignInAttempt>;
  completeDashboardSignIn(input: { attemptId: string; callbackUrl: string }): Promise<DashboardSignInCompletion>;
  consumeDashboardSignIn(input: { attemptId: string }): Promise<DashboardSignInCompletion>;
  cancelDashboardSignIn(input: { attemptId: string }): Promise<void>;
  handleAuthCallback(url: string): Promise<boolean>;
  getUploadContext(): Promise<OnlineUploadContext | null>;
  isUploadContextCurrent(context: OnlineUploadContext): boolean;
  getUploadStatus(accountId: string): Promise<UploadStatus | null>;
  isAccountContextCurrent(context: OnlineAccountContext): boolean;
  getAccountContext(): Promise<OnlineAccountContext | null>;
  stopAdmission(): void;
  invalidatePreparation(input: OnlineMutationContext): Promise<OnlineCommandResult>;
  isMutationContextCurrent(input: OnlineMutationContext): boolean;
  invalidateSourceBindings(): void;
  sendLap(input: SendLapInput, context: OnlineUploadContext, mayStart: () => boolean): Promise<SendLapResult>;
  getUpload(uploadId: string, context: OnlineAccountContext): Promise<WorkerUpload>;
  removeLap(lapId: string, context: OnlineAccountContext): Promise<void>;
};

const error = (code: OnlineError["code"], retryable = false): OnlineError => ({ code, retryable, retryAfter: null });
const sameVersions = (a: PolicyVersions, b: PolicyVersions) => a.termsVersion === b.termsVersion && a.privacyVersion === b.privacyVersion;
const isAccountOwnershipRejection = (cause: unknown) => cause instanceof Error && "code" in cause && (cause.code === "account_unavailable" || cause.code === "account_conflict");
const isAccountConflict = (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "account_conflict";
const isUnreachable = (cause: unknown) => cause instanceof OnlineAdapterError && (cause.code === "offline" || cause.code === "service_unavailable");
const isBlocked = (cause: unknown) => cause instanceof OnlineAdapterError && cause.code === "account_unavailable";
/** A storage address can also answer 401; that says nothing about the driver's session. */
const isSessionOver = (cause: unknown) => cause instanceof OnlineAdapterError
  && (cause.code === "auth_failed" || (cause.code === "invalid_response" && cause.responseStatus === 401));
function commandError(cause: unknown): OnlineError {
  if (!(cause instanceof OnlineAdapterError)) return error("internal_error", true);
  return { code: cause.code === "invalid_response" ? "internal_error" : cause.code, retryable: cause.retryable, retryAfter: cause.retryAfter };
}
function signInRefusal({ code }: SignInError): OnlineError {
  if (code === "sign_ups_closed" || code === "auth_cancelled" || code === "too_many_requests") return error(code, true);
  if (code === "banned") return error(code);
  return error("auth_failed", true);
}
function signInError(cause: unknown): OnlineError {
  if (cause instanceof SignInError) return signInRefusal(cause);
  if (isAccountOwnershipRejection(cause)) return error("account_unavailable");
  if (isUnreachable(cause)) return error(commandError(cause).code, true);
  if (cause instanceof OnlineAdapterError && cause.code === "rate_limited") return error("too_many_requests", true);
  return error("auth_failed", true);
}

export function createRaceIqOnlineService(options: OnlineServiceOptions): RaceIqOnlineService {
  const { getSecret, setSecret } = options.keystore;
  const redirectUri = options.redirectUri ?? `http://127.0.0.1:${Number(process.env.SERVER_PORT) || 3117}/api/online/auth/callback`;
  if (!options.baseUrl && !options.api && !options.onlineDisabled) throw new TypeError("Online service URL is required");
  const api = options.onlineDisabled ? null : options.api ?? createWorkerApi({ baseUrl: options.baseUrl!, signInOrigin: options.signInOrigin, fetch: options.fetch });
  const auth = api && (options.auth ?? createDesktopAuth({ api, redirectUri }));
  const dashboardSignIn = api && createDashboardSignIn(api);

  const storage = options.storage ?? new OnlineStateStorage();
  const persisted = storage.load();
  persisted.accountEpoch = randomUUID();
  persisted.revision = 0;
  // The answer to a change that was on its way when RaceIQ stopped never comes.
  if (persisted.setupSharing.persistence === "pending") persisted.setupSharing.persistence = "failed";
  if (persisted.preferencePersistence === "pending") persisted.preferencePersistence = "failed";
  storage.save(persisted);

  let acceptingTransport = true;
  let signIn: PendingSignIn | null = null;
  /** Set only after the server confirmed the token, and then always belongs to `persisted.profile`. */
  let activeToken: string | null = null;
  let connection: OnlineState["connection"] = { status: "signed_out" };
  let invited: boolean | null = null;
  let accountBlocked = false;
  let identity: OnlineIdentity | null = null;
  let accountReadAt = 0;
  /** Also counts failed reads, unlike `accountReadAt`. */
  let accountCheckedAt = 0;
  let accountRead: Promise<void> | null = null;
  let policy: OnlinePolicy = { status: "unavailable", error: error("policy_unavailable", true) };
  let service: OnlineState["service"] = "unavailable";
  let policyReadAt = 0;
  let policyRead: Promise<void> | null = null;
  let preferenceIntent = 0;
  let setupIntent = 0;
  let optOutResend: Promise<void> = Promise.resolve();

  const save = () => { persisted.revision++; storage.save(persisted); notifyOnlineSync(); };
  const clearToken = async () => {
    await setSecret(ONLINE_SESSION_SECRET, "");
    if (await getSecret(ONLINE_SESSION_SECRET)) throw new Error("keystore_unavailable");
  };
  const readToken = async () => {
    try { return await getSecret(ONLINE_SESSION_SECRET) || null; } catch { return null; }
  };
  const endServerSession = async (token: string) => { if (api) await Effect.runPromise(api.signOut(token).pipe(Effect.ignore)); };
  const clearOldSession = async () => {
    if (persisted.oldSessionCleared) return;
    try {
      await setSecret(OLD_ONLINE_SESSION_SECRET, "");
      persisted.oldSessionCleared = true;
      storage.save(persisted);
    } catch { /* Tried again at the next read. The old token is never used either way. */ }
  };
  const dropSignIn = () => {
    if (!signIn) return;
    clearTimeout(signIn.timer);
    signIn.attempt.cancel();
    signIn = null;
  };
  const resetAccount = () => {
    identity = null;
    accountBlocked = false;
    persisted.profile = null; persisted.preferences = null; persisted.consent = null;
    persisted.preferencePersistence = "unconfirmed"; persisted.privacyBarrier = true;
    persisted.setupSharing = { enabled: false, persistence: "confirmed" };
    invited = null;
  };
  const blockAccount = () => {
    activeToken = null;
    accountBlocked = true;
    connection = { status: "error", error: error("account_unavailable") };
  };
  /** Forgets the account on this PC. Answers false when the PC refused to store that. */
  const endAccount = async (next: OnlineState["connection"] = { status: "signed_out" }): Promise<boolean> => {
    dropSignIn();
    persisted.explicitlySignedOut = true;
    persisted.accountEpoch = randomUUID();
    persisted.revision = 0;
    resetAccount();
    activeToken = null;
    connection = next;
    const epoch = persisted.accountEpoch;
    let cleared = true;
    try { storage.save(persisted); } catch { cleared = false; }
    try { await clearToken(); } catch { cleared = false; }
    if (!cleared && epoch === persisted.accountEpoch) {
      connection = { status: "error", error: error("internal_error", true) };
      try { save(); } catch { /* The account stays blocked in memory. */ }
    }
    return cleared;
  };

  const consentState = (): OnlineConsent => {
    if (!persisted.consent) return { status: "not_accepted" };
    const { acceptedAt, ...versions } = persisted.consent;
    return policy.status === "available" && !sameVersions(versions, policy.versions)
      ? { status: "required", previousVersions: versions }
      : { status: "accepted", versions, acceptedAt };
  };
  /** Turning sharing off counts with any versions, but sending the current ones would accept them for the driver. */
  const acceptedVersions = () => {
    const { termsVersion, privacyVersion } = persisted.consent ?? { termsVersion: "none", privacyVersion: "none" };
    return { termsVersion, privacyVersion };
  };
  const confirmVisibility = (visibility: OnlineVisibility) => {
    persisted.preferences = { visibility };
    persisted.preferencePersistence = "confirmed";
    persisted.privacyBarrier = visibility !== "public";
  };
  const isOptOutUnconfirmed = (choice: "laps" | "setups") =>
    persisted.unconfirmedOptOut !== null && persisted.unconfirmedOptOut.userId === persisted.profile?.userId && persisted.unconfirmedOptOut[choice];
  const rememberChoice = (choice: "laps" | "setups", isOptOut: boolean) => {
    const userId = persisted.profile?.userId;
    if (!userId) return;
    const known = persisted.unconfirmedOptOut?.userId === userId ? persisted.unconfirmedOptOut : { userId, laps: false, setups: false };
    const next = { ...known, [choice]: isOptOut };
    persisted.unconfirmedOptOut = next.laps || next.setups ? next : null;
  };
  const applyLapSharing = (isShared: boolean) => {
    if (isShared && isOptOutUnconfirmed("laps")) {
      persisted.preferences = { visibility: "private" };
      persisted.preferencePersistence = "failed";
      persisted.privacyBarrier = true;
      return;
    }
    confirmVisibility(isShared ? "public" : "private");
    rememberChoice("laps", false);
  };
  const applySetupSharing = (isShared: boolean) => {
    if (isShared && isOptOutUnconfirmed("setups")) {
      persisted.setupSharing = { enabled: false, persistence: "failed" };
      return;
    }
    persisted.setupSharing = { enabled: isShared, persistence: "confirmed" };
    rememberChoice("setups", false);
  };
  /** `readRevision` is the state the answer was asked for; choices made since then win over it. */
  const applyAccount = (me: WorkerProfile, readRevision = persisted.revision) => {
    const before = JSON.stringify([persisted, invited, identity]);
    const choicesUnchanged = readRevision === persisted.revision;
    const { userId, avatarUrl, email, signedInWith, nameChosen, nextNameChangeAt } = me;
    const displayName = choicesUnchanged || !persisted.profile ? me.displayName : persisted.profile.displayName;
    persisted.profile = { userId, displayName, avatarUrl };
    connection = { status: "connected", account: persisted.profile };
    invited = me.invited;
    accountBlocked = false;
    accountReadAt = accountCheckedAt = Date.now();
    if (choicesUnchanged) {
      identity = { email, signedInWithDiscord: signedInWith === "discord", nameChosen, nextNameChangeAt };
      persisted.consent = me.consent;
      const mayApplyLaps = persisted.preferencePersistence === "failed" ? isOptOutUnconfirmed("laps") : persisted.preferencePersistence !== "pending";
      if (mayApplyLaps && (me.consent || isOptOutUnconfirmed("laps"))) {
        applyLapSharing(me.sharing);
      }
      if (persisted.setupSharing.persistence !== "pending") applySetupSharing(me.shareSetups);
    }
    if (before !== JSON.stringify([persisted, invited, identity])) save();
  };
  const adoptAccount = (token: string, me: WorkerProfile) => {
    if (persisted.profile?.userId !== me.userId) resetAccount();
    persisted.explicitlySignedOut = false;
    persisted.preferencePersistence = "unconfirmed";
    persisted.setupSharing.persistence = "confirmed";
    activeToken = token;
    applyAccount(me);
    // The next account read also sends an opt-out the server never got.
    if (persisted.unconfirmedOptOut) accountCheckedAt = 0;
    save();
  };
  const withSession = async <T>(token: string, call: Effect.Effect<T, OnlineAdapterError>): Promise<T> => {
    try { return await Effect.runPromise(call); }
    catch (cause) {
      // A refusal can mean that what this PC knows is out of date, so the next state read asks again.
      accountCheckedAt = 0;
      if (cause instanceof OnlineAdapterError && cause.code === "consent_required") policyReadAt = 0;
      if (isSessionOver(cause) && activeToken === token) await endAccount();
      throw cause;
    }
  };

  const fetchProfile = async (request: Effect.Effect<WorkerProfile, OnlineAdapterError>, isCurrent: () => boolean): Promise<WorkerProfile | null> => {
    try { return await Effect.runPromise(request); }
    catch (cause) {
      if (!isCurrent()) return null;
      if (isSessionOver(cause)) await endAccount();
      else if (isBlocked(cause)) blockAccount();
      else if (isUnreachable(cause) && policy.status === "available") policyReadAt = 0;
      return null;
    }
  };
  /** Answers the released owner, or null when the owner still exists or could not be checked. */
  const releaseGoneOwner = async (userId: string, isCurrent: () => boolean): Promise<string | null> => {
    const ownerId = await options.getAccountOwner?.();
    if (!api || !options.onAccountDeleted || !ownerId || ownerId === userId) return null;
    const gone = await Effect.runPromise(api.goneAccounts([ownerId]).pipe(Effect.orElseSucceed((): string[] => [])));
    if (!gone.includes(ownerId) || !isCurrent()) return null;
    await options.onAccountDeleted(ownerId);
    return ownerId;
  };
  const claimOwner = async (userId: string, isCurrent: () => boolean) => {
    try { await options.onAccountConnected?.(userId, isCurrent); }
    catch (cause) {
      if (!isCurrent() || !isAccountConflict(cause) || !await releaseGoneOwner(userId, isCurrent)) throw cause;
      await options.onAccountConnected?.(userId, isCurrent);
    }
  };
  const claimAccount = async (token: string, userId: string, isCurrent: () => boolean): Promise<boolean> => {
    try {
      await claimOwner(userId, isCurrent);
      return true;
    } catch (cause) {
      if (isCurrent() && isAccountOwnershipRejection(cause)) {
        await endAccount({ status: "error", error: error("account_unavailable") });
        await endServerSession(token);
      }
      return false;
    }
  };
  const resendOptOut = async (choice: "laps" | "setups", server: WorkerApi, token: string) => {
    const { accountEpoch, revision } = persisted;
    const persistence = choice === "laps" ? persisted.preferencePersistence : persisted.setupSharing.persistence;
    if (!isOptOutUnconfirmed(choice) || persistence === "pending" || activeToken !== token) return;
    const request = choice === "laps"
      ? server.setSharing(token, { sharing: false, ...acceptedVersions() })
      : server.setSetupSharing(token, false);
    try {
      const me = await withSession(token, request);
      if (accountEpoch === persisted.accountEpoch && activeToken === token) applyAccount(me, revision);
    } catch (cause) {
      accountCheckedAt = Date.now();
      if (!(cause instanceof OnlineAdapterError)) throw cause;
    }
  };
  const readAccountOnce = async () => {
    await clearOldSession();
    const epoch = persisted.accountEpoch;
    const isCurrent = () => acceptingTransport && epoch === persisted.accountEpoch && !persisted.explicitlySignedOut && connection.status !== "signing_in";
    if (!auth || !isCurrent()) return;
    const token = activeToken ?? await readToken();
    if (!token || !isCurrent()) return;
    const revision = persisted.revision;
    accountCheckedAt = Date.now();
    const me = await fetchProfile(auth.refreshSession(token), isCurrent);
    if (!me || !isCurrent()) return;
    if (persisted.profile && persisted.profile.userId !== me.userId) { activeToken = null; return; }
    if (activeToken !== token) {
      if (!await claimAccount(token, me.userId, isCurrent) || !isCurrent()) return;
      activeToken = token;
    }
    applyAccount(me, revision);
    if (!api || !persisted.unconfirmedOptOut) return;
    const resend = resendOptOut("laps", api, token).then(() => resendOptOut("setups", api, token));
    optOutResend = resend.catch(() => undefined);
    await resend;
  };
  const readAccount = () => {
    accountRead ??= readAccountOnce()
      .catch((cause) => { console.error("[Online] Account state could not be stored:", cause); })
      .finally(() => { accountRead = null; });
    return accountRead;
  };
  const currentToken = async () => {
    if (!activeToken) await readAccount();
    return activeToken;
  };
  const readPolicyOnce = async (server: WorkerApi) => {
    try {
      const { termsUrl, privacyUrl, ...versions } = await Effect.runPromise(server.policy());
      const next: OnlinePolicy = { status: "available", versions, termsUrl, privacyUrl };
      const changed = JSON.stringify(policy) !== JSON.stringify(next);
      policy = next; service = "available";
      if (changed) save();
    } catch (cause) {
      const failure = cause instanceof OnlineAdapterError ? cause : null;
      policy = { status: "unavailable", error: { code: "policy_unavailable", retryable: failure?.retryable ?? true, retryAfter: failure?.retryAfter ?? null } };
      service = failure?.code === "offline" ? "offline" : "unavailable";
    } finally { policyReadAt = Date.now(); }
  };
  const readPolicy = async () => {
    const maxAge = policy.status === "available" ? POLICY_MAX_AGE_MS : POLICY_RETRY_MS;
    if (!api || !acceptingTransport || Date.now() - policyReadAt < maxAge) return;
    policyRead ??= readPolicyOnce(api).finally(() => { policyRead = null; });
    await policyRead;
  };
  const readSignedInPolicy = async () => {
    if (!api) return;
    if (activeToken || (!persisted.explicitlySignedOut && await readToken())) return readPolicy();
    // Nothing was asked, so there is no problem to report, and the next sign-in starts with a fresh policy.
    service = "available";
    policyReadAt = 0;
  };

  const connectedAccountId = () => activeToken && connection.status === "connected" ? connection.account.userId : null;
  const accountContext = (): OnlineAccountContext | null => {
    const accountId = connectedAccountId();
    if (!acceptingTransport || service !== "available" || policy.status !== "available" || persisted.explicitlySignedOut
      || !accountId || consentState().status !== "accepted") return null;
    return { accountId, accountEpoch: persisted.accountEpoch, revision: persisted.revision };
  };
  const uploadContext = (): OnlineUploadContext | null => {
    const sharing = persisted.preferencePersistence === "confirmed" && !persisted.privacyBarrier && persisted.preferences?.visibility === "public";
    return sharing && invited ? accountContext() : null;
  };
  const matches = (current: OnlineAccountContext | null, context: OnlineAccountContext) => current !== null
    && current.accountId === context.accountId && current.accountEpoch === context.accountEpoch && current.revision === context.revision;
  const isAccountContextCurrent = (context: OnlineAccountContext) => matches(accountContext(), context);
  const sharesSetups = () => persisted.setupSharing.enabled && persisted.setupSharing.persistence === "confirmed";
  const isUploadContextCurrent = (context: OnlineUploadContext) => matches(uploadContext(), context);

  const unknownUploadStatus: UploadStatus = { queued: null, inFlight: null, rejected: null, lastSyncedAt: null, lastError: error("service_unavailable", true) };
  const readUploadStatus = async (accountId: string | null): Promise<UploadStatus> => {
    if (!accountId) return { queued: 0, inFlight: 0, rejected: 0, lastSyncedAt: null, lastError: null };
    try { return await options.getUploadStatus?.(accountId) ?? unknownUploadStatus; } catch { return unknownUploadStatus; }
  };
  const accountSyncBlock = (accountId: string | null, consent: OnlineConsent, visibility: OnlineVisibility | undefined): OnlineSyncBlock | null => {
    if (service === "offline") return "offline";
    if (service === "unavailable") return "service_unavailable";
    if (connection.status !== "connected") return "signed_out";
    if (!accountId) return "account_unavailable";
    if (consent.status !== "accepted") return "consent_required";
    if (persisted.preferencePersistence !== "confirmed") return "preferences_unconfirmed";
    return visibility === "public" ? null : "private";
  };
  const snapshot = async (): Promise<OnlineState> => {
    const { accountEpoch, revision } = persisted;
    const accountId = connectedAccountId();
    const uploads = await readUploadStatus(accountId);
    if (persisted.accountEpoch !== accountEpoch || persisted.revision !== revision || connectedAccountId() !== accountId) return snapshot();
    const consent = consentState();
    const preferences = persisted.preferences && { visibility: persisted.privacyBarrier ? "private" as const : persisted.preferences.visibility };
    const statusUnavailable = uploads.queued === null || uploads.inFlight === null || uploads.rejected === null;
    const blockedBy = statusUnavailable ? "service_unavailable" : accountSyncBlock(accountId, consent, preferences?.visibility);
    return structuredClone({
      contractVersion: 1, revision, accountEpoch, service, connection, invited, accountBlocked,
      identity: connection.status === "connected" ? identity : null,
      policy, consent, preferences,
      persistedPreferences: persisted.preferences, preferencePersistence: persisted.preferencePersistence, setupSharing: persisted.setupSharing,
      uploadAllowed: uploadContext() !== null,
      sync: { status: blockedBy ? "blocked" : uploads.inFlight ? "running" : "idle", blockedBy, ...uploads },
      publicationWithdrawal: { status: "none", error: null },
    });
  };
  const refuse = async (reason: OnlineError): Promise<{ ok: false; error: OnlineError; state: OnlineState }> => ({ ok: false, error: reason, state: await snapshot() });
  const failure = (code: OnlineError["code"], retryable = false) => refuse(error(code, retryable));
  const succeed = async (): Promise<OnlineCommandResult> => ({ ok: true, state: await snapshot() });
  const stale = (input: OnlineMutationContext) => !acceptingTransport || input.accountEpoch !== persisted.accountEpoch || input.expectedRevision !== persisted.revision;
  /** Refusing a change of sharing for missing consent means the terms changed since we last read them. */
  const sharingError = (cause: unknown): OnlineError => {
    if (!(cause instanceof OnlineAdapterError) || cause.code !== "consent_required") return commandError(cause);
    return error("policy_changed");
  };

  /** Runs one change of the signed-in account and drops its answer when the account changed meanwhile. */
  const changeAccount = async <T>(
    input: OnlineMutationContext,
    request: (server: WorkerApi, token: string) => Effect.Effect<T, OnlineAdapterError>,
    apply: (answer: T) => void,
    errorOf = commandError,
  ): Promise<OnlineCommandResult> => {
    if (stale(input)) return failure("stale_state");
    if (connection.status !== "connected") return failure("not_connected");
    const epoch = persisted.accountEpoch;
    const token = await currentToken();
    if (epoch !== persisted.accountEpoch) return failure("stale_state");
    if (!api || !token) return failure("auth_failed", true);
    try {
      const answer = await withSession(token, request(api, token));
      if (epoch !== persisted.accountEpoch || activeToken !== token) return failure("stale_state");
      apply(answer);
      return succeed();
    } catch (cause) { return refuse(errorOf(cause)); }
  };
  /** A blocked driver has no confirmed token but may still download the data and delete the account. */
  const unconfirmedToken = async () => persisted.explicitlySignedOut || signIn ? null : activeToken ?? await readToken();

  /** Sends one sharing choice and drops its answer when a newer choice or another account replaced it. */
  const sendSharingChoice = async ({ isLatest, giveUp, request, onSaved, onRefused }: {
    isLatest: () => boolean;
    giveUp: (reason: OnlineError) => Promise<OnlineCommandResult>;
    request: (server: WorkerApi, token: string) => ReturnType<WorkerApi["setSharing"]>;
    onSaved: () => void;
    onRefused: (cause: unknown) => Promise<OnlineCommandResult>;
  }): Promise<OnlineCommandResult> => {
    const token = await currentToken();
    // A new choice must reach the server after an older opt-out that is still on its way.
    await optOutResend;
    if (!isLatest()) return failure("stale_state");
    if (!api || !token) return giveUp(error(service === "available" ? "auth_failed" : "service_unavailable", true));
    try {
      const me = await withSession(token, request(api, token));
      if (!isLatest() || activeToken !== token) return failure("stale_state");
      onSaved();
      applyAccount(me);
      return succeed();
    } catch (cause) { return onRefused(cause); }
  };

  const setSetupSharing = async (input: OnlineMutationContext, shareSetups: boolean): Promise<OnlineCommandResult> => {
    if (input.accountEpoch !== persisted.accountEpoch || (shareSetups && stale(input))) return failure("stale_state");
    const epoch = persisted.accountEpoch;
    const intent = ++setupIntent;
    const isLatest = () => epoch === persisted.accountEpoch && intent === setupIntent;
    const giveUp = (reason: OnlineError) => {
      persisted.setupSharing = { enabled: false, persistence: shareSetups ? "confirmed" : "failed" };
      try { save(); } catch { /* No setup is sent in memory either. */ }
      return refuse(reason);
    };
    persisted.setupSharing = { enabled: false, persistence: "pending" };
    rememberChoice("setups", !shareSetups);
    try { save(); } catch { return giveUp(error("preferences_failed")); }
    if (connection.status !== "connected") return giveUp(error("not_connected"));
    return sendSharingChoice({
      isLatest, giveUp,
      request: (server, token) => server.setSetupSharing(token, shareSetups),
      onSaved: () => { persisted.setupSharing.persistence = "confirmed"; },
      onRefused: (cause) => isLatest() ? giveUp({ ...commandError(cause), code: "preferences_failed" }) : failure("stale_state"),
    });
  };

  const failSignIn = async (cause: unknown, token: string | null, isCurrent: () => boolean): Promise<void> => {
    if (isCurrent()) activeToken = null;
    let cleared = true;
    try {
      if (token && await getSecret(ONLINE_SESSION_SECRET) === token) await clearToken();
    } catch { cleared = false; }
    if (token) await endServerSession(token);
    if (!isCurrent()) return;
    dropSignIn();
    connection = { status: "error", error: cleared ? signInError(cause) : error("internal_error", true) };
    try { save(); } catch { /* The account stays blocked in memory. */ }
  };
  const getAccountContext = async () => {
    await readSignedInPolicy();
    const maxAge = persisted.unconfirmedOptOut ? STATE_ACCOUNT_MAX_AGE_MS : ACCOUNT_MAX_AGE_MS;
    if (!activeToken || Date.now() - accountReadAt > maxAge) await readAccount();
    return accountContext();
  };

  return {
    async beginDashboardSignIn(input) {
      if (!acceptingTransport || !dashboardSignIn) throw new Error("service_unavailable");
      return dashboardSignIn.begin(input.callbackUrl);
    },
    async completeDashboardSignIn(input) {
      if (!acceptingTransport || !dashboardSignIn) throw new Error("service_unavailable");
      const completion = await Effect.runPromise(dashboardSignIn.complete(input.attemptId, input.callbackUrl));
      const released = await releaseGoneOwner(completion.userId, () => acceptingTransport);
      if (released && persisted.profile?.userId === released) await endAccount();
      return completion;
    },
    async consumeDashboardSignIn(input) {
      if (!acceptingTransport || !dashboardSignIn) throw new Error("service_unavailable");
      const { token, profile } = dashboardSignIn.consume(input.attemptId);
      const { userId } = profile;
      const belongsToOtherAccount = () => persisted.profile !== null && persisted.profile.userId !== userId;
      if (belongsToOtherAccount()) {
        await endServerSession(token);
        throw new Error("account_conflict");
      }
      if (activeToken) {
        await endServerSession(token);
        return { userId };
      }
      const previousToken = await getSecret(ONLINE_SESSION_SECRET);
      await setSecret(ONLINE_SESSION_SECRET, token);
      if (!acceptingTransport || belongsToOtherAccount()) {
        if (await getSecret(ONLINE_SESSION_SECRET) === token) await setSecret(ONLINE_SESSION_SECRET, previousToken);
        await endServerSession(token);
        throw new Error("stale_state");
      }
      dropSignIn();
      adoptAccount(token, profile);
      return { userId };
    },
    async cancelDashboardSignIn(input) { dashboardSignIn?.cancel(input.attemptId); },
    stopAdmission() { acceptingTransport = false; },
    isAccountContextCurrent,
    isUploadContextCurrent,
    isMutationContextCurrent: (input) => !stale(input),
    invalidateSourceBindings() { save(); },
    async invalidatePreparation(input) {
      if (stale(input)) return failure("stale_state");
      save();
      return succeed();
    },
    getAccountContext,
    async getUploadContext() {
      await getAccountContext();
      return uploadContext();
    },
    async getUploadStatus(accountId) {
      const context = await getAccountContext();
      if (!context || context.accountId !== accountId || !options.getUploadStatus) return null;
      const status = await options.getUploadStatus(accountId);
      return isAccountContextCurrent(context) ? status : null;
    },
    async sendLap(input, context, mayStart) {
      const isAuthorized = () => mayStart() && isUploadContextCurrent(context);
      const token = activeToken;
      if (!api || !token || !isAuthorized()) throw new OnlineAdapterError("not_connected", true);
      try {
        const setup = sharesSetups() ? input.setup : null;
        return await withSession(token, sendLap(api, token, { ...input, setup, isCurrent: async () => isAuthorized() && await input.isCurrent() && isAuthorized() }, context.accountId));
      } catch (cause) {
        // The driver can change sharing on the website, so a refusal means this PC's settings are old.
        if (cause instanceof OnlineAdapterError && ACCOUNT_REFUSALS.has(cause.code)) await readAccount();
        // Sharing that stopped halfway says nothing about the lap, so it must stay sendable.
        throw isAuthorized() ? cause : new OnlineAdapterError("not_connected", true);
      }
    },
    async getUpload(uploadId, context) {
      const token = activeToken;
      if (!api || !token || !isAccountContextCurrent(context)) throw new OnlineAdapterError("not_connected", true);
      const upload = await withSession(token, api.upload(token, uploadId));
      if (!isAccountContextCurrent(context)) throw new OnlineAdapterError("not_connected", true);
      return upload;
    },
    async removeLap(lapId, context) {
      const token = activeToken;
      if (!api || !token || !isAccountContextCurrent(context)) throw new OnlineAdapterError("not_connected", true);
      await withSession(token, api.removeLap(token, lapId));
    },
    async getState() {
      await readSignedInPolicy();
      // Pages ask every few seconds; the account itself need not be read that often.
      if (Date.now() - accountCheckedAt > STATE_ACCOUNT_MAX_AGE_MS) await readAccount();
      if (!persisted.explicitlySignedOut && persisted.profile && connection.status === "signed_out") {
        connection = { status: "connected", account: persisted.profile };
      }
      return snapshot();
    },
    async connect(input: ConnectInput): Promise<ConnectResult> {
      if (!auth) return failure("service_unavailable", true);
      if (stale(input)) return failure("stale_state");
      const attempt = auth.beginSignIn();
      const flowId = randomUUID();
      dropSignIn();
      accountBlocked = false;
      const timer = setTimeout(() => {
        if (signIn?.flowId !== flowId) return;
        dropSignIn();
        connection = { status: "error", error: error("auth_failed", true) };
        try { save(); } catch { /* The account stays blocked in memory. */ }
      }, SIGN_IN_TTL_MS);
      timer.unref?.();
      const started: PendingSignIn = { flowId, attempt, timer, completing: false };
      signIn = started;
      activeToken = null;
      persisted.accountEpoch = randomUUID(); persisted.revision = 0;
      connection = { status: "signing_in", flowId };
      try {
        storage.save(persisted);
        await clearToken();
      } catch {
        if (signIn !== started) return failure("stale_state");
        dropSignIn();
        connection = { status: "error", error: error("auth_failed", true) };
        return failure("auth_failed", true);
      }
      if (signIn !== started) return failure("stale_state");
      return { ok: true, state: await snapshot(), authorizationUrl: attempt.authorizationUrl, flowId };
    },
    async handleAuthCallback(url: string): Promise<boolean> {
      const pending = signIn;
      if (!auth || !pending || pending.completing || !pending.attempt.owns(url)) return false;
      pending.completing = true;
      const isCurrent = () => acceptingTransport && signIn === pending;
      let token: string | null = null;
      try {
        token = await Effect.runPromise(pending.attempt.complete(url));
        const me = await Effect.runPromise(auth.refreshSession(token)).catch((cause: unknown) => {
          if (isBlocked(cause)) return null;
          throw cause;
        });
        if (!isCurrent()) throw new SignInError("auth_cancelled");
        await setSecret(ONLINE_SESSION_SECRET, token);
        if (await getSecret(ONLINE_SESSION_SECRET) !== token) throw new Error("keystore_unavailable");
        if (me) await claimOwner(me.userId, isCurrent);
        if (!isCurrent()) throw new SignInError("auth_cancelled");
        if (!me) {
          dropSignIn();
          resetAccount();
          persisted.explicitlySignedOut = false;
          blockAccount();
          save();
          return false;
        }
        adoptAccount(token, me);
        dropSignIn();
        return true;
      } catch (cause) {
        await failSignIn(cause, token, isCurrent);
        return false;
      }
    },
    async cancelSignIn(input: CancelSignInInput) {
      if (stale(input)) return failure("stale_state");
      if (!signIn || signIn.flowId !== input.flowId) return failure("auth_cancelled");
      return await endAccount() ? succeed() : failure("internal_error", true);
    },
    async acceptConsent(input: ConsentInput) {
      await readPolicy();
      if (stale(input)) return failure("stale_state");
      if (policy.status !== "available") return failure("policy_unavailable", true);
      if (!sameVersions(input.acceptedPolicyVersions, policy.versions)) return failure("policy_changed");
      return changeAccount(input, (server, token) => server.setSharing(token, { sharing: false, ...input.acceptedPolicyVersions }), (me) => {
        preferenceIntent++;
        persisted.preferencePersistence = "unconfirmed";
        applyAccount(me);
      }, sharingError);
    },
    async setPreferences(input: PreferencesInput) {
      if ("shareSetups" in input.preferences) return setSetupSharing(input, input.preferences.shareSetups);
      if (input.accountEpoch !== persisted.accountEpoch) return failure("stale_state");
      const isPrivate = input.preferences.visibility === "private";
      const wasStale = stale(input);
      if (wasStale && !isPrivate) return failure("stale_state");
      // Stopping sharing counts at once on this PC, whatever the server answers.
      if (isPrivate) persisted.privacyBarrier = true;
      rememberChoice("laps", isPrivate);
      const intent = ++preferenceIntent;
      const epoch = persisted.accountEpoch;
      const isLatest = () => epoch === persisted.accountEpoch && intent === preferenceIntent;
      const giveUp = (reason: OnlineError) => {
        persisted.preferencePersistence = "failed";
        try { save(); } catch { /* The private choice already holds in memory. */ }
        return refuse(reason);
      };
      persisted.preferencePersistence = "pending";
      try { save(); } catch { return failure("preferences_failed"); }
      if (wasStale) return giveUp(error("stale_state"));
      const consent = consentState();
      if (connection.status !== "connected") return giveUp(error("not_connected"));
      if (!isPrivate && consent.status !== "accepted") return giveUp(error("not_connected"));
      if (!isPrivate && (service !== "available" || policy.status !== "available")) return giveUp(error("service_unavailable", true));
      const versions = acceptedVersions();
      return sendSharingChoice({
        isLatest, giveUp,
        request: (server, token) => server.setSharing(token, { sharing: !isPrivate, ...versions }),
        onSaved: () => { persisted.preferencePersistence = "unconfirmed"; },
        onRefused: async (cause) => {
          if (isSessionOver(cause)) return refuse(commandError(cause));
          if (!isLatest()) return failure("stale_state");
          const reason = sharingError(cause);
          return giveUp(reason.code === "policy_changed" ? reason : { ...reason, code: "preferences_failed" });
        },
      });
    },
    async setDisplayName(input: DisplayNameInput) {
      return changeAccount(input, (server, token) => server.setName(token, input.displayName), (me) => applyAccount(me));
    },
    async exportAccount(input: OnlineMutationContext): Promise<ExportAccountResult> {
      const isCurrent = () => acceptingTransport && input.accountEpoch === persisted.accountEpoch;
      if (!isCurrent()) return failure("stale_state");
      const token = await unconfirmedToken();
      if (!api || !token) return failure("not_connected");
      try {
        const data = await withSession(token, api.exportAccount(token));
        return isCurrent() ? { ok: true, data: JSON.stringify(data, null, 2) } : failure("stale_state");
      } catch (cause) { return refuse(commandError(cause)); }
    },
    async deleteAccount(input: OnlineMutationContext) {
      if (stale(input)) return failure("stale_state");
      const epoch = persisted.accountEpoch;
      const userId = persisted.profile?.userId;
      const token = await unconfirmedToken();
      if (!api || !token) return failure("not_connected");
      try { await withSession(token, api.deleteAccount(token)); }
      catch (cause) { return refuse(commandError(cause)); }
      if (persisted.unconfirmedOptOut?.userId === userId) persisted.unconfirmedOptOut = null;
      const cleared = epoch !== persisted.accountEpoch || await endAccount();
      if (userId) await options.onAccountDeleted?.(userId);
      return cleared ? succeed() : failure("internal_error", true);
    },
    async signOut(input: OnlineMutationContext) {
      if (input.accountEpoch !== persisted.accountEpoch) return failure("stale_state");
      const token = activeToken ?? await readToken();
      if (input.accountEpoch !== persisted.accountEpoch) return failure("stale_state");
      const cleared = await endAccount();
      if (token) await endServerSession(token);
      return cleared ? succeed() : failure("internal_error", true);
    },
  };
}
