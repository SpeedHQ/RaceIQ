import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "libsql";
import type { OnlineCommandResult, OnlineErrorCode, OnlineMutationContext, OnlineState, OnlineVisibility } from "../../../contracts/index";
import type { SendLapInput } from "../../../server/send-lap";
import { createRaceIqOnlineService, type OnlineServiceOptions, type RaceIqOnlineService } from "../../../server/service";
import { OnlineStateStorage } from "../../../server/state-storage";
import { OLD_ONLINE_SESSION_SECRET, ONLINE_SESSION_SECRET } from "../../../server/worker-protocol";
import { type FakeOnlineControl, startFakeOnlineServer } from "../../../dev-server/fake-online-server";

const cleanups: (() => Promise<void> | void)[] = [];
const originalNow = Date.now;
let skippedMs = 0;
const skip = (ms: number) => { skippedMs += ms; Date.now = () => originalNow() + skippedMs; };
afterEach(() => { Date.now = originalNow; skippedMs = 0; });
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const context = ({ accountEpoch, revision }: OnlineState): OnlineMutationContext => ({ accountEpoch, expectedRevision: revision });
const uploadStatus = { queued: 0, inFlight: 0, rejected: 0, lastSyncedAt: null, lastError: null };


async function setup() {
  const server = await startFakeOnlineServer();
  const directory = mkdtempSync(join(tmpdir(), "raceiq-online-service-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }), () => server.close());
  const secrets = new Map<string, string>();
  const sent: { url: string; authorization: string | null }[] = [];
  const holds = new Map<string, { reached: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> }>();
  /** Keeps the next answer to `name` back until released, so a test can act while it is on its way. */
  const hold = (name: string) => {
    const gate = { reached: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    holds.set(name, gate);
    cleanups.push(() => gate.release.resolve());
    return { reached: gate.reached.promise, release: () => gate.release.resolve() };
  };
  const transport = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    sent.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    const name = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
    const gate = holds.get(name);
    holds.delete(name);
    const response = await fetch(input, init);
    if (gate) { gate.reached.resolve(); await gate.release.promise; }
    return response;
  }, { preconnect: fetch.preconnect });
  const start = (options: Partial<OnlineServiceOptions> = {}) => createRaceIqOnlineService({
    storage: new OnlineStateStorage(directory),
    keystore: {
      async getSecret(key) { return secrets.get(key) ?? ""; },
      async setSecret(key, value) { secrets.set(key, value); },
    },
    getUploadStatus: async () => uploadStatus,
    redirectUri: "http://127.0.0.1:3117/api/online/auth/callback",
    baseUrl: server.origin,
    fetch: transport,
    ...options,
  });
  return { server, directory, secrets, sent, hold, start };
}

/** Who this PC belongs to, with the rules of the real database. */
function pcOwnedBy(owner: string | null) {
  const pc = { owner };
  return { pc, options: {
    getAccountOwner: async () => pc.owner,
    onAccountConnected: async (userId) => {
      if (pc.owner && pc.owner !== userId) throw Object.assign(new Error("other owner"), { code: "account_conflict" });
      pc.owner = userId;
    },
    onAccountDeleted: async (userId) => { if (pc.owner === userId) pc.owner = null; },
  } satisfies Partial<OnlineServiceOptions> };
}
async function deleteElsewhere(server: { origin: string }, token: string) {
  expect((await fetch(`${server.origin}/v1/me`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } })).status).toBe(202);
}

async function answerOf(authorizationUrl: string): Promise<string> {
  const response = await fetch(authorizationUrl, { redirect: "manual" });
  expect(response.status).toBe(302);
  return response.headers.get("location")!;
}
async function connect(service: RaceIqOnlineService) {
  const started = await service.connect(context(await service.getState()));
  if (!started.ok) throw new Error(started.error.code);
  return started;
}
async function signIn(service: RaceIqOnlineService): Promise<OnlineState> {
  expect(await service.handleAuthCallback(await answerOf((await connect(service)).authorizationUrl))).toBe(true);
  return service.getState();
}
const share = async (service: RaceIqOnlineService, visibility: OnlineVisibility = "public") =>
  service.setPreferences({ ...context(await service.getState()), preferences: { visibility } });
function errorCode(result: OnlineCommandResult | { ok: true }) {
  return result.ok ? null : result.error.code;
}
const lap = (input: Partial<SendLapInput> = {}): SendLapInput => ({
  idempotencyKey: "lap-1", gameId: "ac-evo", carId: "car", trackId: "track", layoutId: "GP", lapTimeMs: 140_000,
  recording: new Uint8Array([1, 2, 3]), setup: null, isCurrent: async () => true, ...input,
});

describe("signing in", () => {
  test("ends connected with the terms accepted at sign-in, sharing off, and the token only in the keystore", async () => {
    const { start, secrets } = await setup();
    const owners: string[] = [];
    const service = start({ onAccountConnected: async (userId) => { owners.push(userId); } });
    const started = await connect(service);
    expect(started.state.connection).toEqual({ status: "signing_in", flowId: started.flowId });
    expect(await service.handleAuthCallback(await answerOf(started.authorizationUrl))).toBe(true);
    const state = await service.getState();
    expect(state).toMatchObject({
      service: "available", invited: true, uploadAllowed: false,
      connection: { status: "connected", account: { userId: "e2e-online-user", displayName: "Online E2E Driver" } },
      consent: { status: "accepted" }, preferences: { visibility: "private" }, sync: { status: "blocked", blockedBy: "private" },
    });
    expect(owners).toEqual(["e2e-online-user"]);
    const token = secrets.get(ONLINE_SESSION_SECRET)!;
    expect(token).toBeTruthy();
    expect(JSON.stringify([started, state])).not.toContain(token);
  });

  test("ignores an answer with another state and still accepts the real one, once", async () => {
    const { start } = await setup();
    const service = start();
    const callback = await answerOf((await connect(service)).authorizationUrl);
    const forged = new URL(callback);
    forged.searchParams.set("state", "x".repeat(43));
    expect(await service.handleAuthCallback(forged.href)).toBe(false);
    expect((await service.getState()).connection.status).toBe("signing_in");
    expect(await service.handleAuthCallback(callback)).toBe(true);
    expect(await service.handleAuthCallback(callback)).toBe(false);
    expect((await service.getState()).connection.status).toBe("connected");
  });

  test("a code taken from another attempt gives no session", async () => {
    const { start, secrets } = await setup();
    const service = start();
    const stolen = new URL(await answerOf((await connect(service)).authorizationUrl)).searchParams.get("code")!;
    const own = new URL(await answerOf((await connect(service)).authorizationUrl));
    own.searchParams.set("code", stolen);
    expect(await service.handleAuthCallback(own.href)).toBe(false);
    expect((await service.getState()).connection).toMatchObject({ status: "error", error: { code: "auth_failed" } });
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBeFalsy();
  });

  test.each([
    [{ cancelSignIn: true }, "auth_cancelled"],
    [{ signUpsOpen: false }, "sign_ups_closed"],
    [{ signInRefusal: "banned" }, "banned"],
    [{ signInRefusal: "too_many_requests" }, "too_many_requests"],
  ] as const)("says why it did not work: %p", async (switches, code) => {
    const { server, start, secrets } = await setup();
    const service = start();
    const started = await connect(service);
    server.control(switches);
    expect(await service.handleAuthCallback(await answerOf(started.authorizationUrl))).toBe(false);
    expect((await service.getState()).connection).toMatchObject({ status: "error", error: { code } });
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBeFalsy();
    server.control({ cancelSignIn: false, signUpsOpen: true, signInRefusal: null });
    expect((await signIn(service)).connection.status).toBe("connected");
  });

  test("a second sign-in replaces the first one that was still open", async () => {
    const { start } = await setup();
    const service = start();
    const first = await connect(service);
    const second = await connect(service);
    expect(await service.handleAuthCallback(await answerOf(first.authorizationUrl))).toBe(false);
    expect((await service.getState()).connection).toEqual({ status: "signing_in", flowId: second.flowId });
    expect(await service.handleAuthCallback(await answerOf(second.authorizationUrl))).toBe(true);
  });

  test.each(["POST /v1/auth/token", "GET /v1/me"])("signing out while %s is on its way leaves no session behind", async (name) => {
    const { start, hold, secrets, server } = await setup();
    const owners: string[] = [];
    const service = start({ onAccountConnected: async (userId) => { owners.push(userId); } });
    const callback = await answerOf((await connect(service)).authorizationUrl);
    const gate = hold(name);
    const completing = service.handleAuthCallback(callback);
    await gate.reached;
    expect((await service.signOut(context(await service.getState()))).ok).toBe(true);
    gate.release();
    expect(await completing).toBe(false);
    expect((await service.getState()).connection.status).toBe("signed_out");
    expect(owners).toEqual([]);
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBeFalsy();
    expect(server.requests["POST /v1/auth/sign-out"]).toBe(1);
  });

  test("refuses an account that does not own this PC's data", async () => {
    const { start, secrets, server } = await setup();
    const service = start({ onAccountConnected: async () => { throw Object.assign(new Error("other owner"), { code: "account_unavailable" }); } });
    expect(await service.handleAuthCallback(await answerOf((await connect(service)).authorizationUrl))).toBe(false);
    expect((await service.getState()).connection).toMatchObject({ status: "error", error: { code: "account_unavailable" } });
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBeFalsy();
    expect(server.requests["POST /v1/auth/sign-out"]).toBe(1);
  });
});

describe("a PC that belongs to another account", () => {
  test("accepts a new account once the server confirms that the owner is gone", async () => {
    const { start, server, secrets } = await setup();
    const { pc, options } = pcOwnedBy(null);
    const service = start(options);
    await signIn(service);
    await deleteElsewhere(server, secrets.get(ONLINE_SESSION_SECRET)!);
    server.control({ userId: "new-user" });
    expect((await signIn(service)).connection).toMatchObject({ status: "connected", account: { userId: "new-user" } });
    expect(pc.owner).toBe("new-user");
  });

  test("a restart with the new account's session also releases the gone owner", async () => {
    const { start, server } = await setup();
    await signIn(start());
    const { pc, options } = pcOwnedBy("gone-user");
    expect((await start(options).getState()).connection).toMatchObject({ status: "connected", account: { userId: "e2e-online-user" } });
    expect(pc.owner).toBe("e2e-online-user");
    expect(server.requests["POST /v1/accounts/gone"]).toBe(1);
  });

  test.each([["still exists", false], ["cannot be checked", true]] as const)("stays closed to others while the owner %s", async (_, accountCheckFails) => {
    const { start, server, secrets } = await setup();
    const { pc, options } = pcOwnedBy(null);
    const service = start(options);
    await signIn(service);
    if (accountCheckFails) await deleteElsewhere(server, secrets.get(ONLINE_SESSION_SECRET)!);
    server.control({ userId: "new-user", accountCheckFails });
    expect(await service.handleAuthCallback(await answerOf((await connect(service)).authorizationUrl))).toBe(false);
    expect((await service.getState()).connection).toMatchObject({ status: "error", error: { code: "account_unavailable" } });
    expect(pc.owner).toBe("e2e-online-user");
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBeFalsy();
    expect(server.requests["POST /v1/accounts/gone"]).toBe(1);
  });
});

describe("keeping the session", () => {
  test("a restart reconnects with the stored token and asks for the account at most every 30 seconds", async () => {
    const { start, server } = await setup();
    await signIn(start());
    const restarted = start();
    const before = server.requests["GET /v1/me"]!;
    expect((await restarted.getState()).connection.status).toBe("connected");
    expect(server.requests["GET /v1/me"]).toBe(before + 1);
    for (let read = 0; read < 3; read++) await restarted.getState();
    expect(server.requests["GET /v1/me"]).toBe(before + 1);
    skip(31_000);
    await restarted.getState();
    expect(server.requests["GET /v1/me"]).toBe(before + 2);
  });

  test("a failed account read also waits 30 seconds", async () => {
    const { start, sent, server } = await setup();
    await signIn(start());
    const restarted = start();
    server.control({ offline: true });
    const reads = () => sent.filter(({ url }) => url.endsWith("/v1/me")).length;
    const before = reads();
    for (let read = 0; read < 3; read++) await restarted.getState();
    expect(reads()).toBe(before + 1);
  });

  test("the policy is only read with a sign-in, then once an hour, and sooner after a failure", async () => {
    const { start, server } = await setup();
    const service = start();
    expect(await service.getState()).toMatchObject({ service: "available", connection: { status: "signed_out" } });
    expect(await service.getUploadContext()).toBeNull();
    expect(server.requests["GET /v1/policy"]).toBeUndefined();
    await signIn(service);
    skip(31_000);
    await service.getState();
    expect(server.requests["GET /v1/policy"]).toBe(1);
    skip(60 * 60_000);
    server.control({ offline: true });
    expect(await service.getState()).toMatchObject({ service: "offline" });
    server.control({ offline: false });
    skip(31_000);
    expect(await service.getState()).toMatchObject({ service: "available", policy: { status: "available" } });
    expect(server.requests["GET /v1/policy"]).toBe(2);
  });

  test("a session the server ended signs out and removes the token", async () => {
    const { start, server, secrets } = await setup();
    const service = start();
    await signIn(service);
    server.control({ signedOut: true });
    skip(31_000);
    expect(await service.getState()).toMatchObject({ connection: { status: "signed_out" }, uploadAllowed: false, preferences: null });
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBe("");
  });

  test("being offline changes nothing about the account, also after a restart", async () => {
    const { start, server, secrets } = await setup();
    const service = start();
    await signIn(service);
    const token = secrets.get(ONLINE_SESSION_SECRET);
    server.control({ offline: true });
    skip(31_000);
    expect((await service.getState()).connection.status).toBe("connected");
    expect(await service.getState()).toMatchObject({ service: "offline", connection: { status: "connected" } });
    const restarted = start();
    expect(await restarted.getState()).toMatchObject({
      service: "offline", uploadAllowed: false, connection: { status: "connected", account: { userId: "e2e-online-user" } },
    });
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBe(token);
    server.control({ offline: false });
    expect(await start().getState()).toMatchObject({ service: "available", connection: { status: "connected" } });
  });

  test("a driver who is not invited stays connected but cannot upload", async () => {
    const { start, server } = await setup();
    server.control({ invited: false });
    const service = start();
    await signIn(service);
    expect((await share(service)).ok).toBe(true);
    expect(await service.getState()).toMatchObject({ invited: false, uploadAllowed: false, preferences: { visibility: "public" } });
    expect(await service.getUploadContext()).toBeNull();
    server.control({ invited: true });
    skip(31_000);
    expect(await service.getState()).toMatchObject({ invited: true, uploadAllowed: true });
  });

  test("an installation of the old server starts signed out and never sends its old token", async () => {
    const { start, directory, secrets, sent } = await setup();
    const db = new Database(join(directory, "raceiq-online-state.db"));
    db.exec("CREATE TABLE IF NOT EXISTS online_state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL)");
    db.prepare("INSERT OR REPLACE INTO online_state (id, payload) VALUES (1, ?)").run(JSON.stringify({
      accountEpoch: "old", revision: 4, profile: { userId: "old-user", displayName: "Old", avatarUrl: null, discordUsername: "old" },
      preferences: { visibility: "public", setupUploads: true }, persistedPreferences: { visibility: "public", setupUploads: true },
      preferencePersistence: "confirmed", consent: { termsVersion: "old", privacyVersion: "old", acceptedAt: "2025-01-01T00:00:00Z" },
      privacyBarrier: false, setupBarrier: false, explicitlySignedOut: false,
    }));
    db.close();
    secrets.set(OLD_ONLINE_SESSION_SECRET, "old-refresh-token");
    const service = start();
    expect(await service.getState()).toMatchObject({
      connection: { status: "signed_out" }, consent: { status: "not_accepted" }, preferences: null, persistedPreferences: null, uploadAllowed: false,
    });
    expect(secrets.get(OLD_ONLINE_SESSION_SECRET)).toBe("");
    expect(sent.every((request) => request.authorization === null)).toBe(true);
    expect((await signIn(service)).connection.status).toBe("connected");
  });
});

/** What the server itself holds, not what this PC believes. */
const onServer = async (server: Awaited<ReturnType<typeof startFakeOnlineServer>>, service: RaceIqOnlineService) => {
  await service.getState();
  return server.driverOf("e2e-online-user");
};

describe("terms and sharing", () => {
  test("new terms stop uploads until they are accepted, and accepting never turns sharing on", async () => {
    const { start, server } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    expect((await service.getState()).uploadAllowed).toBe(true);
    server.control({ policyVersion: "2027-01" });
    expect(errorCode(await share(service))).toBe("policy_changed");
    const state = await service.getState();
    expect(state).toMatchObject({ consent: { status: "required", previousVersions: { termsVersion: "2026-01" } }, uploadAllowed: false });
    expect(errorCode(await service.acceptConsent({ ...context(state), acceptedPolicyVersions: { termsVersion: "2026-01", privacyVersion: "2026-01" } }))).toBe("policy_changed");
    const accepted = await service.acceptConsent({ ...context(state), acceptedPolicyVersions: { termsVersion: "2027-01", privacyVersion: "2027-01" } });
    expect(accepted).toMatchObject({ ok: true, state: { consent: { status: "accepted" }, preferences: { visibility: "private" }, uploadAllowed: false } });
    expect(await share(service)).toMatchObject({ ok: true, state: { uploadAllowed: true } });
  });

  test("turning sharing off without a connection holds on this PC and reaches the server later by itself", async () => {
    const { start, server } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    const uploads = (await service.getUploadContext())!;
    expect(service.isUploadContextCurrent(uploads)).toBe(true);
    server.control({ offline: true });
    expect(errorCode(await share(service, "private"))).toBe("preferences_failed");
    expect(service.isUploadContextCurrent(uploads)).toBe(false);
    skip(31_000);
    expect(await service.getState()).toMatchObject({ uploadAllowed: false, preferences: { visibility: "private" }, preferencePersistence: "failed" });
    server.control({ offline: false });
    skip(31_000);
    expect(await service.getState()).toMatchObject({ uploadAllowed: false, preferences: { visibility: "private" }, preferencePersistence: "confirmed" });
    expect(await onServer(server, service)).toMatchObject({ sharing: false });
  });

  test("turning sharing off with changed terms reaches the server and accepts no terms for the driver", async () => {
    const { start, server } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    server.control({ policyVersion: "2027-01" });
    expect(errorCode(await share(service))).toBe("policy_changed");
    expect((await service.getState()).consent.status).toBe("required");
    expect(await share(service, "private")).toMatchObject({ ok: true, state: { consent: { status: "required" }, preferences: { visibility: "private" }, preferencePersistence: "confirmed" } });
    expect(await onServer(server, service)).toMatchObject({ sharing: false, consent: { termsVersion: "2026-01" } });
    expect(await share(service)).toMatchObject({ ok: false, state: { uploadAllowed: false } });
    expect(await onServer(server, service)).toMatchObject({ sharing: false, consent: { termsVersion: "2026-01" } });
  });

  test("turning sharing off without a connection is sent later even when the terms changed meanwhile", async () => {
    const { start, server } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    server.control({ offline: true });
    await share(service, "private");
    server.control({ offline: false, policyVersion: "2027-01" });
    const restarted = start();
    expect(await restarted.getState()).toMatchObject({ consent: { status: "required" }, preferences: { visibility: "private" }, preferencePersistence: "confirmed" });
    expect(await onServer(server, restarted)).toMatchObject({ sharing: false, consent: { termsVersion: "2026-01" } });
  });

  test("turning sharing off works for a driver who never accepted terms, and accepts none", async () => {
    const { start, server } = await setup();
    const service = start();
    const driver = (await signIn(service)).connection;
    expect(driver.status).toBe("connected");
    server.driverOf("e2e-online-user").consent = null;
    server.driverOf("e2e-online-user").sharing = true;
    skip(31_000);
    expect((await service.getState()).consent.status).toBe("not_accepted");
    expect(await share(service, "private")).toMatchObject({ ok: true, state: { preferences: { visibility: "private" }, preferencePersistence: "confirmed" } });
    expect(await onServer(server, service)).toMatchObject({ sharing: false, consent: null });
  });

  test("an account answer from before a sharing choice does not undo that choice", async () => {
    const { start, hold } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    const state = await service.getState();
    skip(31_000);
    const gate = hold("GET /v1/me");
    const reading = service.getState();
    await gate.reached;
    expect((await service.setPreferences({ ...context(state), preferences: { visibility: "private" } })).ok).toBe(true);
    gate.release();
    expect(await reading).toMatchObject({ uploadAllowed: false, preferences: { visibility: "private" } });
  });
});

const shareSetups = async (service: RaceIqOnlineService, isOn: boolean) =>
  service.setPreferences({ ...context(await service.getState()), preferences: { shareSetups: isOn } });

describe("a choice to stop sharing that the server never got", () => {
  const stopped = { uploadAllowed: false, preferences: { visibility: "private" }, preferencePersistence: "confirmed", setupSharing: { enabled: false, persistence: "confirmed" } };
  const stopOffline = async () => {
    const online = await setup();
    const service = online.start();
    await signIn(service);
    expect(errorCode(await share(service))).toBeNull();
    expect(errorCode(await shareSetups(service, true))).toBeNull();
    online.server.control({ offline: true });
    expect(errorCode(await share(service, "private"))).toBe("preferences_failed");
    expect(errorCode(await shareSetups(service, false))).toBe("preferences_failed");
    return { ...online, service };
  };

  test("is sent for laps and setups after a restart without another click", async () => {
    const { server, start } = await stopOffline();
    const restarted = start();
    expect(await restarted.getState()).toMatchObject({ uploadAllowed: false, preferences: { visibility: "private" }, preferencePersistence: "failed", setupSharing: { enabled: false, persistence: "failed" } });
    server.control({ offline: false });
    skip(31_000);
    await restarted.getUploadContext();
    expect(await onServer(server, restarted)).toMatchObject({ sharing: false, shareSetups: false });
    expect(await restarted.getState()).toMatchObject(stopped);
  });

  test("is sent after signing out and in again", async () => {
    const { server, service } = await stopOffline();
    await service.signOut(context(await service.getState()));
    server.control({ offline: false });
    expect(await signIn(service)).toMatchObject(stopped);
    expect(await onServer(server, service)).toMatchObject({ sharing: false, shareSetups: false });
  });

  test("can be made right after a restart without a connection", async () => {
    const { server, start } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    server.control({ offline: true });
    const restarted = start();
    expect(await share(restarted, "private")).toMatchObject({ ok: false, error: { code: "service_unavailable" }, state: { preferences: { visibility: "private" } } });
    server.control({ offline: false });
    skip(31_000);
    expect(await restarted.getState()).toMatchObject({ preferences: { visibility: "private" }, preferencePersistence: "confirmed" });
    expect(await onServer(server, restarted)).toMatchObject({ sharing: false });
  });

  test("does not overtake turning sharing on while it is being sent", async () => {
    const { server, service, hold } = await stopOffline();
    server.control({ offline: false });
    skip(31_000);
    const gate = hold("PUT /v1/me/sharing");
    const reading = service.getState();
    await gate.reached;
    const sharing = share(service);
    gate.release();
    await reading;
    expect(errorCode(await sharing)).toBeNull();
    expect(await onServer(server, service)).toMatchObject({ sharing: true });
    expect(await service.getState()).toMatchObject({ preferences: { visibility: "public" } });
  });

  test("a choice to turn sharing on is never sent again by itself", async () => {
    const { server, start } = await setup();
    const service = start();
    await signIn(service);
    server.control({ offline: true });
    await share(service);
    await shareSetups(service, true);
    server.control({ offline: false });
    for (const running of [service, start()]) {
      skip(31_000);
      expect(await running.getState()).toMatchObject({ uploadAllowed: false, setupSharing: { enabled: false } });
      expect(await onServer(server, running)).toMatchObject({ sharing: false, shareSetups: false });
    }
  });

  test("turning sharing on again afterwards replaces it", async () => {
    const { server, start } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    server.control({ offline: true });
    await share(service, "private");
    server.control({ offline: false });
    expect(errorCode(await share(service))).toBeNull();
    await service.signOut(context(await service.getState()));
    expect(await signIn(service)).toMatchObject({ uploadAllowed: true, preferences: { visibility: "public" } });
  });
});

describe("sharing setups", () => {
  const content = new TextEncoder().encode("exact setup bytes \u00e9\n");
  const sha256 = new Bun.CryptoHasher("sha256").update(content).digest("hex");

  test("is off at first, is separate from lap sharing, and decides whether a setup is sent", async () => {
    const { server, start } = await setup();
    const service = start();
    expect((await signIn(service)).setupSharing).toEqual({ enabled: false, persistence: "confirmed" });
    await share(service);
    await service.sendLap(lap({ setup: { content, sha256 } }), (await service.getUploadContext())!, () => true);
    expect(server.uploadRequests.at(-1)).not.toHaveProperty("setup");

    expect(await shareSetups(service, true)).toMatchObject({ ok: true, state: { uploadAllowed: true, setupSharing: { enabled: true, persistence: "confirmed" } } });
    const uploads = (await service.getUploadContext())!;
    await service.sendLap(lap({ idempotencyKey: "lap-2", setup: { content, sha256 } }), uploads, () => true);
    const sent = server.uploadRequests.at(-1)!.setup!;
    expect(Buffer.from(sent.content, "base64").equals(content)).toBe(true);
    expect(sent.sha256).toBe(sha256);
    await service.sendLap(lap({ idempotencyKey: "lap-3" }), uploads, () => true);
    expect(server.uploadRequests.at(-1)).not.toHaveProperty("setup");
  });

  test("a choice to turn it on that fails stays off", async () => {
    const { server, start } = await setup();
    const service = start();
    await signIn(service);
    server.control({ offline: true });
    expect(await shareSetups(service, true)).toMatchObject({ ok: false, state: { setupSharing: { enabled: false, persistence: "confirmed" } } });
  });
});

describe("leaving", () => {
  test("signing out ends the session here and on the server", async () => {
    const { start, server, secrets } = await setup();
    const service = start();
    const state = await signIn(service);
    const { connection, accountEpoch } = await service.signOut(context(state)).then((result) => result.state);
    expect(connection.status).toBe("signed_out");
    expect(accountEpoch).not.toBe(state.accountEpoch);
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBe("");
    expect(server.requests["POST /v1/auth/sign-out"]).toBe(1);
  });

  test("signing out works offline", async () => {
    const { start, server, secrets } = await setup();
    const service = start();
    const state = await signIn(service);
    server.control({ offline: true });
    expect(await service.signOut(context(state))).toMatchObject({ ok: true, state: { connection: { status: "signed_out" } } });
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBe("");
    expect((await start().getState()).connection.status).toBe("signed_out");
  });

  test("deleting the account signs out only once the server agreed", async () => {
    const { start, server, secrets } = await setup();
    const service = start();
    const state = await signIn(service);
    server.control({ offline: true });
    expect(errorCode(await service.deleteAccount(context(state)))).toBe("offline");
    expect((await service.getState()).connection.status).toBe("connected");
    server.control({ offline: false });
    expect(await service.deleteAccount(context(await service.getState()))).toMatchObject({ ok: true, state: { connection: { status: "signed_out" }, preferences: null } });
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBe("");
    expect(errorCode(await service.deleteAccount(context(await service.getState())))).toBe("not_connected");
  });

  test("a blocked driver can still delete the account", async () => {
    const { start, server } = await setup();
    const service = start();
    await signIn(service);
    server.control({ accountBlocked: true });
    skip(31_000);
    const state = await service.getState();
    expect(state).toMatchObject({ connection: { status: "error", error: { code: "account_unavailable" } }, uploadAllowed: false });
    expect((await service.deleteAccount(context(state))).ok).toBe(true);
  });
});

describe("laps", () => {
  test("a shared lap is sent, read back and removed, with the token kept from the storage address", async () => {
    const { start, sent } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    const uploads = (await service.getUploadContext())!;
    const result = await service.sendLap(lap(), uploads, () => true);
    if (result.status !== "sent") throw new Error("Expected the lap to be sent");
    expect(result.upload.status).toBe("waiting");
    expect(sent.filter((request) => request.url.includes("/storage/")).map((request) => request.authorization)).toEqual([null]);
    expect((await service.getUpload(result.upload.id, uploads)).status).toBe("waiting");
    await service.removeLap("lap", uploads);
  });

  test("nothing is sent without permission, and sharing stopped halfway keeps the lap sendable", async () => {
    const { start, server, hold } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    const uploads = (await service.getUploadContext())!;
    await expect(service.sendLap(lap(), uploads, () => false)).rejects.toMatchObject({ code: "not_connected", retryable: true });
    expect(server.requests["POST /v1/uploads"]).toBeUndefined();
    const gate = hold("POST /v1/uploads");
    const sending = service.sendLap(lap(), uploads, () => true).then(() => null, (error: unknown) => error);
    await gate.reached;
    expect((await share(service, "private")).ok).toBe(true);
    gate.release();
    expect(await sending).toMatchObject({ code: "not_connected", retryable: true });
    expect(Object.keys(server.requests).some((name) => name.startsWith("PUT /storage/"))).toBe(false);
    await expect(service.getUpload("any", uploads)).rejects.toMatchObject({ code: "not_connected" });
    await expect(service.removeLap("any", uploads)).rejects.toMatchObject({ code: "not_connected" });
  });

  test("sharing turned off on the website shows here as soon as a lap is refused", async () => {
    const { start, server } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    const uploads = (await service.getUploadContext())!;
    server.control({ sharingOff: true });
    await expect(service.sendLap(lap(), uploads, () => true)).rejects.toMatchObject({ code: "not_connected", retryable: true });
    expect(await service.getUploadContext()).toBeNull();
    expect(await service.getState()).toMatchObject({ preferences: { visibility: "private" }, uploadAllowed: false, sync: { blockedBy: "private" } });
  });

  test("an ended session found while sending signs out", async () => {
    const { start, server, secrets } = await setup();
    const service = start();
    await signIn(service);
    await share(service);
    const uploads = (await service.getUploadContext())!;
    server.control({ signedOut: true });
    await expect(service.sendLap(lap(), uploads, () => true)).rejects.toMatchObject({ code: "not_connected" });
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBe("");
  });
});

describe("the driver's data", () => {
  test("a blocked driver who signs in again can download and delete, and nothing else", async () => {
    const { server, start, secrets } = await setup();
    const deleted: string[] = [];
    const service = start({ onAccountDeleted: async (userId) => { deleted.push(userId); } });
    server.control({ accountBlocked: true });
    expect(await service.handleAuthCallback(await answerOf((await connect(service)).authorizationUrl))).toBe(false);
    const state = await service.getState();
    expect(state).toMatchObject({ accountBlocked: true, uploadAllowed: false, connection: { status: "error", error: { code: "account_unavailable" } } });
    const file = await service.exportAccount(context(state));
    expect(file.ok && JSON.parse(file.data)).toMatchObject({ account: { userId: "e2e-online-user" } });
    expect(errorCode(await service.setDisplayName({ ...context(state), displayName: "Ana" }))).toBe("not_connected");
    expect(await service.deleteAccount(context(await service.getState()))).toMatchObject({ ok: true, state: { accountBlocked: false, connection: { status: "signed_out" } } });
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBe("");
    expect(deleted).toEqual([]);
  });

  test("the file of a signed-in driver never holds the session token, and offline or signed out says so", async () => {
    const { server, start, secrets } = await setup();
    const deleted: string[] = [];
    const service = start({ onAccountDeleted: async (userId) => { deleted.push(userId); } });
    const state = await signIn(service);
    const file = await service.exportAccount(context(state));
    expect(file.ok && file.data).not.toContain(secrets.get(ONLINE_SESSION_SECRET)!);
    server.control({ offline: true });
    expect(await service.exportAccount(context(state))).toMatchObject({ ok: false, error: { code: "offline" } });
    server.control({ offline: false });
    expect((await service.deleteAccount(context(await service.getState()))).ok).toBe(true);
    expect(deleted).toEqual(["e2e-online-user"]);
    expect(await service.exportAccount(context(await service.getState()))).toMatchObject({ ok: false, error: { code: "not_connected" } });
  });
});

describe("the display name", () => {
  const rename = async (service: RaceIqOnlineService, displayName: string | null) => service.setDisplayName({ ...context(await service.getState()), displayName });

  test("a chosen name shows at once and null brings the first name back", async () => {
    const { start } = await setup();
    const service = start();
    expect((await signIn(service)).identity).toMatchObject({ email: "e2e@example.com", nameChosen: false, signedInWithDiscord: true, nextNameChangeAt: null });
    expect(await rename(service, "Ana")).toMatchObject({ ok: true, state: { connection: { account: { displayName: "Ana" } }, identity: { nameChosen: true } } });
    expect((await service.getState()).connection).toMatchObject({ account: { displayName: "Ana" } });
    expect(await rename(service, null)).toMatchObject({ ok: true, state: { connection: { account: { displayName: "Online E2E Driver" } }, identity: { nameChosen: false } } });
  });

  const refusedNames: [FakeOnlineControl, string, OnlineErrorCode][] = [
    [{ takenNames: ["Ana"] }, "Ana", "name_taken"],
    [{}, "https://ana.example", "name_not_allowed"],
    [{}, "A", "invalid_request"],
    [{ nextNameChangeAt: "2099-01-01T00:00:00.000Z" }, "Ana", "name_changed_recently"],
    [{ offline: true }, "Ana", "offline"],
  ];
  test.each(refusedNames)("a refused name changes nothing: %p %s", async (switches, name, code) => {
    const { server, start } = await setup();
    const service = start();
    const input = { ...context(await signIn(service)), displayName: name };
    server.control(switches);
    const result = await service.setDisplayName(input);
    expect(errorCode(result)).toBe(code);
    expect(result.state.connection).toMatchObject({ status: "connected", account: { displayName: "Online E2E Driver" } });
  });

  test("an answer that arrives after signing out is dropped", async () => {
    const { start, hold } = await setup();
    const service = start();
    const input = { ...context(await signIn(service)), displayName: "Ana" };
    const gate = hold("PUT /v1/me/name");
    const renaming = service.setDisplayName(input);
    await gate.reached;
    await service.signOut(context(await service.getState()));
    gate.release();
    expect(errorCode(await renaming)).toBe("stale_state");
    expect(await service.getState()).toMatchObject({ connection: { status: "signed_out" }, identity: null });
  });

  test("fields the server sends for the website only are ignored", async () => {
    const { start } = await setup();
    expect((await signIn(start())).identity).toEqual({ email: "e2e@example.com", signedInWithDiscord: true, nameChosen: false, nextNameChangeAt: null });
  });

  test("a server without names still signs in", async () => {
    const { server, start } = await setup();
    server.control({ olderServer: true });
    expect((await signIn(start())).identity).toEqual({
      email: null, signedInWithDiscord: true, nameChosen: false, nextNameChangeAt: null,
    });
  });
});

describe("dashboard sign-in", () => {
  const callbackUrl = "http://127.0.0.1:3117/api/auth/discord/callback?flow=flow-1";
  const finish = async (service: RaceIqOnlineService) => {
    const attempt = await service.beginDashboardSignIn({ callbackUrl });
    await service.completeDashboardSignIn({ attemptId: attempt.attemptId, callbackUrl: await answerOf(attempt.authorizationUrl) });
    return attempt;
  };

  test("connects RaceIQ when nobody was signed in, once", async () => {
    const { start, secrets } = await setup();
    const service = start();
    const { attemptId } = await finish(service);
    expect((await service.getState()).connection.status).toBe("signed_out");
    expect(await service.consumeDashboardSignIn({ attemptId })).toEqual({ userId: "e2e-online-user" });
    expect((await service.getState()).connection.status).toBe("connected");
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBeTruthy();
    await expect(service.consumeDashboardSignIn({ attemptId })).rejects.toThrow();
  });

  test("keeps the session RaceIQ already has and ends the extra one", async () => {
    const { start, secrets, server } = await setup();
    const service = start();
    await signIn(service);
    const token = secrets.get(ONLINE_SESSION_SECRET);
    await service.consumeDashboardSignIn(await finish(service));
    expect(secrets.get(ONLINE_SESSION_SECRET)).toBe(token);
    expect(server.requests["POST /v1/auth/sign-out"]).toBe(1);
  });

  test("refuses a different driver than the one signed in", async () => {
    const { start, server } = await setup();
    const service = start();
    await signIn(service);
    server.control({ userId: "someone-else" });
    const attempt = await finish(service);
    await expect(service.consumeDashboardSignIn(attempt)).rejects.toThrow("account_conflict");
    expect((await service.getState()).connection).toMatchObject({ account: { userId: "e2e-online-user" } });
  });

  test("replaces an account that was deleted elsewhere", async () => {
    const { start, server, secrets } = await setup();
    const { pc, options } = pcOwnedBy(null);
    const service = start(options);
    await signIn(service);
    await deleteElsewhere(server, secrets.get(ONLINE_SESSION_SECRET)!);
    server.control({ userId: "new-user" });
    const attempt = await finish(service);
    expect(pc.owner).toBeNull();
    expect((await service.getState()).connection.status).toBe("signed_out");
    expect(await service.consumeDashboardSignIn(attempt)).toEqual({ userId: "new-user" });
    expect((await service.getState()).connection).toMatchObject({ status: "connected", account: { userId: "new-user" } });
  });
});

test("a keystore that refuses to store the token ends in an error, not a half connected account", async () => {
  const { start } = await setup();
  const service = start({ keystore: { async getSecret() { return ""; }, async setSecret() {} } });
  expect(await service.handleAuthCallback(await answerOf((await connect(service)).authorizationUrl))).toBe(false);
  expect((await service.getState()).connection.status).toBe("error");
});

test("a disabled installation contacts nothing", async () => {
  const { start, sent } = await setup();
  const service = start({ onlineDisabled: true, baseUrl: undefined });
  const state = await service.getState();
  expect(state).toMatchObject({ service: "unavailable", connection: { status: "signed_out" }, uploadAllowed: false });
  expect(errorCode(await service.connect(context(state)))).toBe("service_unavailable");
  expect(sent).toEqual([]);
});
