import { describe, expect, it } from "bun:test";
import type { OnlineCommandResult, OnlineState } from "@raceiq/online/contracts";
import { clearOnlineStateCache, readOnlineStateCache, writeOnlineStateCache } from "@raceiq/online/ui"
import { isCurrentOnlineGeneration, isOnlineState, isOnlineStateRevisionCurrent, isChannelUrl, isSignInUrl, OnlineTransportFailure, receiveOnlineResponse } from "@raceiq/online/ui"

const onlineState = (accountEpoch = "epoch-a", revision = 1): OnlineState => ({
  contractVersion: 1, revision, accountEpoch, service: "available",
  connection: { status: "signed_out" }, invited: null, accountBlocked: false, identity: null,
  policy: { status: "available", versions: { termsVersion: "terms-1", privacyVersion: "privacy-1" }, termsUrl: "https://raceiq.example/terms", privacyUrl: "https://raceiq.example/privacy" },
  consent: { status: "not_accepted" }, preferences: null, persistedPreferences: null,
  preferencePersistence: "unconfirmed", uploadAllowed: false,
  sync: { status: "idle", blockedBy: null, queued: 0, inFlight: 0, rejected: 0, lastSyncedAt: null, lastError: null },
  publicationWithdrawal: { status: "none", error: null },
});
const failure = (state: OnlineState): OnlineCommandResult => ({ ok: false, state, error: { code: "stale_state", retryable: true, retryAfter: null } });

describe("RaceIQ Online DTO and response validation", () => {
  it("accepts unknown upload aggregates and rejects invalid counts", () => {
    const state = onlineState();
    const unavailable = { ...state, service: "unavailable" as const, sync: { status: "blocked" as const, blockedBy: "service_unavailable" as const, queued: null, inFlight: null, rejected: null, lastSyncedAt: null, lastError: { code: "service_unavailable" as const, retryable: true, retryAfter: null } } };
    expect(isOnlineState(unavailable)).toBe(true);
    for (const field of ["queued", "inFlight", "rejected"] as const) {
      for (const value of [-1, 0.5, Number.NaN, "1"]) {
        expect(isOnlineState({ ...state, sync: { ...state.sync, [field]: value } })).toBe(false);
      }
    }
  });
  it("validates full state fields and rejects malformed nested values", () => {
    const state = onlineState();
    expect(isOnlineState(state)).toBe(true);
    expect(isOnlineState({ ...state, sync: { ...state.sync, queued: -1 } })).toBe(false);
    expect(isOnlineState({ ...state, consent: { status: "accepted", versions: { termsVersion: "t", privacyVersion: "p" }, acceptedAt: "yesterday" } })).toBe(false);
    expect(isOnlineState({ ...state, preferencePersistence: "unknown" })).toBe(false);
    expect(isOnlineState({ ...state, invited: "yes" })).toBe(false);
    expect(isOnlineState({ ...state, preferences: { visibility: "public" } })).toBe(true);
    expect(isOnlineState({ ...state, preferences: { visibility: "public", setupUploads: true } })).toBe(false);
  });

  it.each([
    ["https://online.example/v1/auth/start?ticket=1", true],
    ["http://127.0.0.1:4100/v1/auth/start?ticket=1", true],
    ["https://online.example/v1/other", false],
    ["https://other.example/v1/auth/start", false],
    ["http://online.example/v1/auth/start", false],
    ["https://driver:secret@online.example/v1/auth/start", false],
    ["javascript:alert(1)", false],
  ])("sign-in may open %s: %p", (url, isAllowed) => {
    expect(isSignInUrl(new URL(url), "https://online.example")).toBe(isAllowed);
  });

  it.each([
    ["https://accounts.google.com/o/oauth2", "youtube", true],
    ["https://id.twitch.tv/oauth2", "twitch", true],
    ["https://id.kick.com/oauth", "kick", true],
    ["http://127.0.0.1:4100/channel-sign-in", "twitch", true],
    ["https://id.twitch.tv/oauth2", "kick", false],
    ["https://discord.com/oauth2", "youtube", false],
    ["http://id.twitch.tv/oauth2", "twitch", false],
    ["https://user:secret@id.twitch.tv/oauth2", "twitch", false],
    ["javascript:alert(1)", "twitch", false],
  ] as const)("connecting may open %s for %s: %p", (url, platform, isAllowed) => {
    expect(isChannelUrl(new URL(url), platform)).toBe(isAllowed);
  });

  it("rejects channels with an address that is not HTTPS", () => {
    const withChannel = (url: string) => ({ ...onlineState(), identity: {
      email: null, signedInWithDiscord: true, nameChosen: false, nextNameChangeAt: null, connectable: ["twitch"], channelConnection: { status: "idle" },
      channels: { youtube: null, kick: null, twitch: { id: "1", name: "Channel", url } },
    } });
    expect(isOnlineState(withChannel("https://twitch.tv/channel"))).toBe(true);
    expect(isOnlineState(withChannel("javascript:alert(1)"))).toBe(false);
  });

  it("accepts optional provider names and rejects invalid account fields", () => {
    const state = onlineState();
    const connected = (account: Record<string, unknown>) => ({ ...state, connection: { status: "connected", account } });
    const account = { userId: "user", displayName: "Leaderboard", avatarUrl: null };
    expect(isOnlineState(connected(account))).toBe(true);
    expect(isOnlineState(connected({ ...account, discordUsername: null }))).toBe(true);
    expect(isOnlineState(connected({ ...account, discordUsername: "DiscordUser" }))).toBe(true);
    expect(isOnlineState(connected({ ...account, discordUsername: "" }))).toBe(false);
    expect(isOnlineState(connected({ ...account, discordUsername: 42 }))).toBe(false);
    expect(isOnlineState(connected({ ...account, unexpected: true }))).toBe(false);
  });

  it("preserves actionable ownership and attribution holds instead of hiding the entire Online state", () => {
    const state = onlineState();
    for (const code of ["capture_active", "driver_identity_required", "mixed_driver_lap", "activity_identity_ambiguous", "activity_revision_conflict", "activity_owner_conflict", "lap_owner_conflict", "lap_identity_conflict"]) {
      expect(isOnlineState({ ...state, sync: { ...state.sync, status: "blocked", blockedBy: "account_unavailable", lastError: { code, retryable: false, retryAfter: null } } })).toBe(true);
    }
  });

  it("accepts documented failure responses but rejects success bodies on failure status", async () => {
    const failureResult = failure(onlineState());
    await expect(receiveOnlineResponse(new Response(JSON.stringify(failureResult), { status: 409 }), (value): value is OnlineCommandResult => typeof value === "object" && value !== null && "ok" in value && "state" in value && isOnlineState(value.state), [200, 409])).resolves.toEqual(failureResult);
    await expect(receiveOnlineResponse(new Response(JSON.stringify({ ok: true, state: onlineState() }), { status: 503 }), (value): value is OnlineCommandResult => typeof value === "object" && value !== null && "ok" in value && "state" in value && isOnlineState(value.state), [200, 503])).rejects.toBeInstanceOf(OnlineTransportFailure);
    await expect(receiveOnlineResponse(new Response("{}", { status: 418 }), isOnlineState, [200])).rejects.toMatchObject({ kind: "transport", code: "invalid_response", retryable: false });
  });
  it("accepts only validated display snapshots and never persists unknown fields", () => {
    const values = new Map<string, string>();
    const original = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => { values.delete(key); },
    } });
    try {
      const state = onlineState();
      writeOnlineStateCache(state);
      expect(readOnlineStateCache()).toEqual(state);
      const identity = { email: "driver@example.com", signedInWithDiscord: true, nameChosen: false, nextNameChangeAt: null, channels: { youtube: null, twitch: null, kick: null }, connectable: [], channelConnection: { status: "idle" as const } };
      writeOnlineStateCache({ ...state, identity });
      expect([...values.values()].join()).not.toContain("driver@example.com");
      expect(readOnlineStateCache()).toEqual({ ...state, identity: { ...identity, email: null } });
      values.set("raceiq-online-state-v1", JSON.stringify({ ...state, secret: "token" }));
      expect(readOnlineStateCache()).toBeUndefined();
      expect(values.has("raceiq-online-state-v1")).toBe(false);
      values.set("raceiq-online-state-v1", "{broken");
      expect(readOnlineStateCache()).toBeUndefined();
      expect(values.has("raceiq-online-state-v1")).toBe(false);
      writeOnlineStateCache(state);
      clearOnlineStateCache();
      expect(readOnlineStateCache()).toBeUndefined();
    } finally {
      if (original === undefined) Reflect.deleteProperty(globalThis, "localStorage");
      else Object.defineProperty(globalThis, "localStorage", { configurable: true, value: original });
    }
  });
  it("rejects late generations and older revisions without ordering opaque epochs", () => {
    const first = onlineState("epoch-a", 8);
    expect(isCurrentOnlineGeneration(4, 4)).toBe(true);
    expect(isCurrentOnlineGeneration(4, 5)).toBe(false);
    expect(isOnlineStateRevisionCurrent(first, onlineState("epoch-a", 7))).toBe(false);
    expect(isOnlineStateRevisionCurrent(first, onlineState("epoch-z", 0))).toBe(true);
  });
});
