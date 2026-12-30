import type { ChannelPlatform, DriverBindingInput, DriverBindingsSnapshot, OnlineChannel, OnlineIdentity, OnlineState, OnlineCommandResult, RaceIqOnlinePort, OnlineError, OnlinePreferences, RemoveSharedLapInput, UploadItem, UploadPage } from "@raceiq/online/contracts";
import type { OnlineUiHost } from "@raceiq/online/contracts/ui-host";
import { onlineUiHost } from "../features/online-host";

// Presentation fixtures only. Never imported by production components or adapters.
export const fixturePolicy = { termsVersion: "preview-terms-1", privacyVersion: "preview-privacy-1" };
export const signedOutFixture: OnlineState = {
  contractVersion: 1, revision: 1, accountEpoch: "preview-signed-out", service: "available",
  connection: { status: "signed_out" }, invited: null, accountBlocked: false, identity: null,
  policy: { status: "available", versions: fixturePolicy, termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy" },
  consent: { status: "not_accepted" }, preferences: null, persistedPreferences: null,
  preferencePersistence: "unconfirmed", uploadAllowed: false,
  sync: { status: "blocked", blockedBy: "signed_out", queued: 0, inFlight: 0, rejected: 0, lastSyncedAt: null, lastError: null },
  publicationWithdrawal: { status: "none", error: null },
};
export const publicFixture: OnlineState = {
  ...signedOutFixture, accountEpoch: "preview-account", connection: { status: "connected", account: { userId: "public-preview-driver", displayName: "Preview Driver", avatarUrl: "https://cdn.discordapp.com/embed/avatars/0.png" } }, invited: true,
  identity: {
    email: "driver@example.com", signedInWithDiscord: true, nameChosen: false, nextNameChangeAt: null, channels: { youtube: null, twitch: null, kick: null },
    connectable: ["youtube", "twitch", "kick"], channelConnection: { status: "idle" },
  },
  consent: { status: "accepted", versions: fixturePolicy, acceptedAt: "2026-10-12T12:00:00Z" },
  preferences: { visibility: "public" }, persistedPreferences: { visibility: "public" },
  preferencePersistence: "confirmed", uploadAllowed: true,
  sync: { ...signedOutFixture.sync, status: "idle", blockedBy: null },
};
export const privateFixture: OnlineState = {
  ...publicFixture, preferences: { visibility: "private" }, persistedPreferences: { visibility: "private" },
  uploadAllowed: false, sync: { ...publicFixture.sync, status: "blocked", blockedBy: "private" },
};
export const preferencesFailedFixture: OnlineState = {
  ...privateFixture, persistedPreferences: publicFixture.persistedPreferences, preferencePersistence: "failed",
  sync: { ...privateFixture.sync, lastError: { code: "preferences_failed", retryable: true, retryAfter: null } },
  publicationWithdrawal: { status: "unavailable", error: null },
};
export const consentRequiredFixture: OnlineState = {
  ...publicFixture, consent: { status: "required", previousVersions: fixturePolicy }, uploadAllowed: false,
  policy: { status: "available", versions: { termsVersion: "preview-terms-2", privacyVersion: "preview-privacy-2" }, termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy" },
  sync: { ...publicFixture.sync, status: "blocked", blockedBy: "consent_required" },
};
export const unavailableFixture: OnlineState = {
  ...signedOutFixture, service: "unavailable", policy: { status: "unavailable", error: { code: "policy_unavailable", retryable: true, retryAfter: null } },
  sync: { ...signedOutFixture.sync, blockedBy: "service_unavailable" },
};
export const connectedServiceUnavailableFixture: OnlineState = {
  ...publicFixture, service: "unavailable",
  sync: { ...publicFixture.sync, status: "blocked", blockedBy: "service_unavailable" },
};
export const connectedConsentRequiredUnavailableFixture: OnlineState = {
  ...consentRequiredFixture, service: "unavailable",
  policy: { status: "unavailable", error: { code: "policy_unavailable", retryable: true, retryAfter: null } },
  sync: { ...consentRequiredFixture.sync, status: "blocked", blockedBy: "service_unavailable" },
};
export const sharedLapFixture: UploadItem = {
  id: "lap:1", kind: "lap", gameId: "ac-evo", lapId: 1, lapGuid: "019b0000-0000-7000-8000-000000000001", trackId: "Spa-Francorchamps", carId: "bmw_m4_gt3",
  delivery: "accepted", admittedAt: "2026-10-12T12:00:00Z", updatedAt: "2026-10-12T12:10:00Z", settledAt: "2026-10-12T12:10:00Z", attemptCount: 1,
  nextAttemptAt: null, acceptedAt: "2026-10-12T12:10:00Z", remoteJobId: "preview-upload", validation: "validated", publication: "private", error: null, refusalReason: null, rank: null,
};
function createOnlineFixturePort(initial: OnlineState, options: { transportFailure?: boolean; commandFailure?: OnlineError; laps?: UploadItem[]; pending?: boolean; stateDelayMs?: number; onCall?: (method: keyof RaceIqOnlinePort | "removeSharedLap", input?: unknown) => void } = {}): RaceIqOnlinePort {
  let state = structuredClone(initial);
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 150));
  function advance(update: Partial<OnlineState>): OnlineState {
    state = { ...state, ...update, revision: state.revision + 1 };
    return structuredClone(state);
  }
  function result(update: Partial<OnlineState>): OnlineCommandResult {
    if (options.commandFailure) return { ok: false, error: options.commandFailure, state: structuredClone(state) };
    return { ok: true, state: advance(update) };
  }
  function confirmedPreferences(preferences: OnlinePreferences): Partial<OnlineState> {
    return { preferences, persistedPreferences: preferences, preferencePersistence: "confirmed", uploadAllowed: preferences.visibility === "public" && state.connection.status === "connected" && state.consent.status === "accepted" };
  }
  function identityWith(change: Partial<OnlineIdentity>): Partial<OnlineState> {
    return state.identity ? { identity: { ...state.identity, ...change } } : {};
  }
  function channelsWith(platform: ChannelPlatform, channel: OnlineChannel | null) {
    return state.identity ? { channels: { ...state.identity.channels, [platform]: channel } } : {};
  }
  return {
    async getState() {
      options.onCall?.("getState");
      if (options.pending) return new Promise<OnlineState>(() => {});
      const response = structuredClone(state);
      await new Promise<void>((resolve) => setTimeout(resolve, options.stateDelayMs ?? 150));
      if (options.transportFailure) throw { kind: "transport", code: "backend_unreachable", retryable: true };
      return response;
    },
    async connect(input) {
      options.onCall?.("connect", input);
      await wait();
      if (options.commandFailure) return { ok: false, error: options.commandFailure, state: structuredClone(state) };
      const authorizationUrl = new URL("/v1/auth/start", "https://online.getraceiq.com");
      return { ok: true, state: advance({ accountEpoch: "preview-flow", connection: { status: "signing_in", flowId: "preview-flow-id" }, uploadAllowed: false, preferences: null, persistedPreferences: null, preferencePersistence: "unconfirmed" }), authorizationUrl: authorizationUrl.href, flowId: "preview-flow-id" };
    },
    async cancelSignIn(input) { options.onCall?.("cancelSignIn", input); await wait(); return result({ ...signedOutFixture, accountEpoch: "preview-cancelled" }); },
    async acceptConsent(input) { options.onCall?.("acceptConsent", input); await wait(); return result({ consent: { status: "accepted", versions: input.acceptedPolicyVersions, acceptedAt: "2026-10-12T12:00:00Z" }, ...confirmedPreferences({ visibility: "private" }) }); },
    async setPreferences(input) { options.onCall?.("setPreferences", input); await wait(); return result(confirmedPreferences(input.preferences)); },
    async setDisplayName(input) {
      options.onCall?.("setDisplayName", input);
      await wait();
      const { connection } = state;
      if (connection.status !== "connected") return result({});
      return result({ connection: { ...connection, account: { ...connection.account, displayName: input.displayName ?? "Preview Driver" } }, ...identityWith({ nameChosen: input.displayName !== null, nextNameChangeAt: "2099-03-05T12:00:00Z" }) });
    },
    async connectChannel(input) {
      options.onCall?.("connectChannel", input);
      await wait();
      return { ok: false, error: options.commandFailure ?? { code: "channel_failed", retryable: true, retryAfter: null }, state: structuredClone(state) };
    },
    async cancelChannel(input) { options.onCall?.("cancelChannel", input); await wait(); return result(identityWith({ channelConnection: { status: "idle" } })); },
    async disconnectChannel(input) { options.onCall?.("disconnectChannel", input); await wait(); return result(identityWith(channelsWith(input.platform, null))); },
    async exportAccount(input) {
      options.onCall?.("exportAccount", input);
      await wait();
      return options.commandFailure ? { ok: false, error: options.commandFailure, state: structuredClone(state) } : { ok: true, data: "{}" };
    },
    async deleteAccount(input) { options.onCall?.("deleteAccount", input); await wait(); return result({ ...signedOutFixture, accountEpoch: "preview-deleted" }); },
    async signOut(input) { options.onCall?.("signOut", input); await wait(); return result({ ...signedOutFixture, accountEpoch: "preview-sign-out" }); },
  };
}
export function createOnlineFixtureHost(initial: OnlineState, options: Parameters<typeof createOnlineFixturePort>[1] = {}): OnlineUiHost {
  const port = createOnlineFixturePort(initial, options);
  let laps = options.laps ?? [];
  return {
    ...onlineUiHost,
    port,
    cacheOnlineState: false,
    async getUploads(view, _cursor, context) { return { schemaVersion: 2, accountEpoch: context.accountEpoch, items: view === "history" ? structuredClone(laps) : [], nextCursor: null, observedAt: "2026-10-12T12:00:00Z", stale: false } satisfies UploadPage; },
    async getDriverBindings() { return { bindings: [], candidates: [], revision: 0 } satisfies DriverBindingsSnapshot; },
    async confirmDriverBinding(_input: DriverBindingInput): Promise<OnlineCommandResult> { return { ok: false, error: { code: "service_unavailable", retryable: true, retryAfter: null }, state: structuredClone(initial) }; },
    async removeSharedLap(input: RemoveSharedLapInput): Promise<OnlineCommandResult> {
      options.onCall?.("removeSharedLap", input);
      const state = await port.getState();
      if (options.commandFailure) return { ok: false, error: options.commandFailure, state };
      laps = laps.filter(({ remoteJobId }) => remoteJobId !== input.remoteJobId);
      return { ok: true, state };
    },
  };
}
