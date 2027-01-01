import { expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { DriverAttributionStint } from "@raceiq/shared/driver-attribution";
import { db, readDb } from "@raceiq/db";
import { claimLocalAccountOwner, getLocalAccountOwner } from "@raceiq/db/local-account-queries";
import { deleteSession, insertSession } from "../../../db/session-queries";
import { insertLap, updateCapturedLap, updateLapValidity } from "../../../db/lap-mutation-queries";
import { experimentRuns, experiments, experimentVersions, laps, onlineFastestComboLaps, onlineFastestLapInitialization, sessions } from "@raceiq/db/schema";
import { initializeOnlineFastestLapWinners } from "@raceiq/db/online-fastest-lap-queries";
import {
  getAcceptedOnlineLap, getConfirmedLapSetup, getOnlineLapsToFollow, getOnlineLapUploadStatus, getOnlineUploadWinnerPage, readLapUploadItems, readOnlineLapUpload,
  refillOnlineWinners, reofferOnlineLap, retainOnlineLapRequest, setOnlineLapNextCheck, setOnlineLapRetryAfter, setOnlineLapServerState,
  settleOnlineLapUpload,
} from "@raceiq/db/online-upload-queries";
import { createOnlineUploadFollower, createOnlineUploadPass } from "@raceiq/online/server/coordinator";
import { createOnlineLocalPort } from "@raceiq/online/server/local";
import { sendLap } from "@raceiq/online/server/send-lap";
import { createOnlineUploadDispatcher } from "@raceiq/online/server/upload-dispatch";
import { createWorkerApi } from "@raceiq/online/server/worker-api";
import { getRecordingInstallationId } from "@raceiq/db/recording-origin";
import { eq, inArray, sql } from "drizzle-orm";
import { Effect } from "effect";

async function ensureOwner(): Promise<string> {
  const existing = await getLocalAccountOwner();
  if (existing) return existing;
  const id = `online-fixture-${crypto.randomUUID()}`;
  await claimLocalAccountOwner(id);
  return id;
}

function selfAttribution(sessionId: number, gameId: GameId, value: "Self" | "Other" = "Self") {
  const source = `${gameId}-fixture`;
  const clockDomain = `fixture-${sessionId}`;
  const bindingSnapshot = {
    id: `fixture-binding-${gameId}`, gameId, sourceKind: source,
    nativeIdentity: JSON.stringify({ schemaVersion: 1, actorId: "fixture-driver", bindingScope: "installation" }),
    confirmation: "user_confirmed" as const, revision: 1,
  };
  const actor = {
    gameId, source, actorId: "fixture-driver", bindingScope: "installation" as const,
    sessionId: String(sessionId), clockDomain, observedAtMs: 0,
  };
  const stint: DriverAttributionStint = {
    gameId, source, sessionId: String(sessionId), clockDomain, startMs: 0, endMs: 10_000,
    evidenceValidUntilMs: 10_000, actor, attribution: value, bindingRevision: 1, bindingSnapshot,
  };
  return { stints: [stint], attribution: value, source: { domain: clockDomain, startMs: 0, endMs: 10_000 } };
}


async function addLap(input: {
  gameId?: GameId;
  trackId?: string;
  carId?: string;
  time: number;
  origin?: "native_capture" | "imported" | "unknown";
  ownership?: "mine" | "others";
  attribution?: "Self" | "Other";
  provisional?: boolean;
  classification?: LapClassification;
}) {
  const gameId = input.gameId ?? "ac-evo" as GameId;
  const trackId = input.trackId ?? `track-${crypto.randomUUID()}`;
  const carId = input.carId ?? `car-${crypto.randomUUID()}`;
  const sourceOrigin = input.origin === "native_capture" ? { kind: "native_capture" as const }
    : input.origin === "imported" ? { kind: "portable_import" as const, originalActivityId: crypto.randomUUID() }
      : { kind: "unknown" as const };
  const sessionId = await insertSession(carId, trackId, gameId, undefined, undefined, input.ownership, sourceOrigin);
  try {
    const attribution = input.attribution ? selfAttribution(sessionId, gameId, input.attribution) : undefined;
    const lapId = await insertLap(sessionId, 1, input.provisional ? 0 : input.time, !input.provisional,
      null, 10, null, null, input.provisional ? "incomplete" : null,
      input.provisional ? null : [input.time / 3, input.time / 3, input.time / 3], input.classification, undefined, null, null, attribution);
    return { sessionId, lapId, gameId, trackId, carId, attribution };
  } catch (error) {
    await deleteSession(sessionId);
    throw error;
  }
}

test("native origin is installation-bound; imported and historical origin claims stay untrusted", async () => {
  await ensureOwner();
  const native = await insertSession("origin-car", "origin-track", "iracing" as GameId, undefined, undefined, undefined, { kind: "native_capture" });
  const imported = await insertSession("import-car", "import-track", "iracing" as GameId, undefined, undefined, "others", {
    kind: "portable_import", originalActivityId: crypto.randomUUID(),
  });
  const unknown = await insertSession("unknown-car", "unknown-track", "iracing" as GameId);
  try {
    const nativeRow = await db.select({ origin: sessions.recordingOrigin, installationId: sessions.recordingInstallationId,
      activityId: sessions.originalActivityId, nativeCapture: sessions.nativeCaptureOrigin }).from(sessions).where(eq(sessions.id, native)).get();
    expect(nativeRow).toMatchObject({ origin: "native_capture", installationId: getRecordingInstallationId(), nativeCapture: true });
    expect(nativeRow?.activityId).toMatch(/^[0-9a-f-]{36}$/i);
    const importedRow = await db.select({ origin: sessions.recordingOrigin, installationId: sessions.recordingInstallationId,
      nativeCapture: sessions.nativeCaptureOrigin }).from(sessions).where(eq(sessions.id, imported)).get();
    expect(importedRow).toEqual({ origin: "imported", installationId: null, nativeCapture: false });
    const unknownRow = await db.select({ origin: sessions.recordingOrigin, installationId: sessions.recordingInstallationId })
      .from(sessions).where(eq(sessions.id, unknown)).get();
    expect(unknownRow).toEqual({ origin: "unknown", installationId: null });
  } finally {
    await deleteSession(native);
    await deleteSession(imported);
    await deleteSession(unknown);
  }
});

test("out, in and pit laps never become the shared lap, even when classified later", async () => {
  await ensureOwner();
  const trackId = `flying-${crypto.randomUUID()}`;
  const carId = `flying-car-${crypto.randomUUID()}`;
  const created: number[] = [];
  const winners = async () => (await getOnlineUploadWinnerPage(null, 250)).items.filter((item) => item.trackId === trackId).map(({ lapId }) => lapId);
  try {
    for (const classification of ["out_lap", "in_lap", "pit_lap"] as const) {
      created.push((await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 60, classification })).sessionId);
    }
    expect(await winners()).toEqual([]);
    const flying = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 90, classification: "pace" });
    created.push(flying.sessionId);
    expect(await winners()).toEqual([flying.lapId]);
    await db.update(laps).set({ classification: "in_lap" }).where(eq(laps.id, flying.lapId));
    expect(await winners()).toEqual([]);
    await refillOnlineWinners();
    const next = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 91, classification: "pace" });
    created.push(next.sessionId);
    expect(await winners()).toEqual([next.lapId]);
  } finally {
    for (const sessionId of created) await deleteSession(sessionId);
  }
});

test("only locally recorded whole-lap Self winners are selected; strict faster updates preserve ties", async () => {
  const accountId = await ensureOwner();
  const trackId = `winner-${crypto.randomUUID()}`;
  const carId = `winner-car-${crypto.randomUUID()}`;
  const created: number[] = [];
  try {
    const fastest = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 90 });
    created.push(fastest.sessionId);
    const tie = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 90 });
    created.push(tie.sessionId);
    const slower = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 91 });
    created.push(slower.sessionId);
    const other = await addLap({ origin: "native_capture", attribution: "Other", trackId, carId, time: 80 });
    created.push(other.sessionId);
    const imported = await addLap({ origin: "imported", attribution: "Self", trackId, carId, time: 70 });
    created.push(imported.sessionId);
    const historical = await addLap({ origin: "unknown", attribution: "Self", trackId, carId, time: 60 });
    created.push(historical.sessionId);
    const foreign = await addLap({ origin: "native_capture", ownership: "others", attribution: "Self", trackId, carId, time: 50 });
    created.push(foreign.sessionId);

    const selected = await db.select({ lapId: onlineFastestComboLaps.lapId, lapTimeMs: onlineFastestComboLaps.lapTimeMs })
      .from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.gameId, "ac-evo")).all();
    const combo = selected.find((row) => row.lapId === fastest.lapId);
    expect(combo).toEqual({ lapId: fastest.lapId, lapTimeMs: 90_000 });
    expect(selected.some((row) => [tie.lapId, slower.lapId, other.lapId, imported.lapId, historical.lapId, foreign.lapId].includes(row.lapId!))).toBe(false);

    const page = await getOnlineUploadWinnerPage(null, 250);
    expect(page.items).toContainEqual({ lapId: fastest.lapId, gameId: "ac-evo", trackId, carId, lapTimeMs: 90_000 });
    expect(page.items.some((item) => [tie.lapId, slower.lapId, other.lapId, imported.lapId, historical.lapId, foreign.lapId].includes(item.lapId))).toBe(false);
    expect((await readOnlineLapUpload(fastest.lapId))?.accountId).toBe(accountId);

    const isDue = async (recordedBefore: Date) => (await getOnlineUploadWinnerPage(null, 250, recordedBefore)).items.some((item) => item.lapId === fastest.lapId);
    const setAt = new Date("2026-05-01T12:00:00Z");
    await db.update(laps).set({ createdAt: "2026-05-01 12:00:00" }).where(eq(laps.id, fastest.lapId));
    expect(await isDue(new Date(setAt.getTime() - 1000))).toBe(false);
    expect(await isDue(setAt)).toBe(true);

    const faster = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 89 });
    created.push(faster.sessionId);
    expect((await readOnlineLapUpload(faster.lapId))?.lapTimeMs).toBe(89_000);
    expect(await readOnlineLapUpload(fastest.lapId)).toBeNull();
  } finally {
    for (const sessionId of created) await deleteSession(sessionId);
  }
});

test("provisional completion finalizes attribution and winner atomically; invalidation and deletion clear selection", async () => {
  await ensureOwner();
  const created = await addLap({ origin: "native_capture", provisional: true, time: 92, attribution: "Self" });
  try {
    const before = await db.select({ evaluatedAt: laps.onlineEvaluatedAt, lapGuid: laps.lapGuid })
      .from(laps).where(eq(laps.id, created.lapId)).get();
    expect(before?.evaluatedAt).toBeNull();
    expect(before?.lapGuid).toMatch(/^[0-9a-f-]{36}$/i);
    await updateCapturedLap(created.lapId, created.sessionId, 1, 92, true, null, 11, null, null, null,
      [92 / 3, 92 / 3, 92 / 3], null, undefined, null, null, created.attribution);
    const after = await db.select({ evaluatedAt: laps.onlineEvaluatedAt, attribution: laps.driverAttribution })
      .from(laps).where(eq(laps.id, created.lapId)).get();
    expect(after?.evaluatedAt).toBeTruthy();
    expect(after?.attribution).toBe("Self");
    expect(await readOnlineLapUpload(created.lapId)).toBeTruthy();

    await updateLapValidity(created.lapId, false, "fixture-invalid");
    expect(await readOnlineLapUpload(created.lapId)).toBeNull();
    const winner = await db.select({ lapId: onlineFastestComboLaps.lapId }).from(onlineFastestComboLaps)
      .where(eq(onlineFastestComboLaps.gameId, created.gameId)).all();
    expect(winner.some((row) => row.lapId === created.lapId)).toBe(false);
  } finally {
    await deleteSession(created.sessionId);
  }
});

test("bounded winner initialization resumes from durable cursor and request CAS settles once", async () => {
  const accountId = await ensureOwner();
  const created = await addLap({ origin: "native_capture", attribution: "Self", time: 88 });
  const previous = await readDb.select().from(onlineFastestLapInitialization).where(eq(onlineFastestLapInitialization.id, 1)).get();
  try {
    await db.delete(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, created.lapId)).run();
    await db.update(laps).set({ onlineEvaluatedAt: null }).where(eq(laps.id, created.lapId)).run();
    await db.update(onlineFastestLapInitialization).set({ lastCheckedLapId: created.lapId - 1, complete: false })
      .where(eq(onlineFastestLapInitialization.id, 1)).run();
    expect(await initializeOnlineFastestLapWinners(1)).toEqual({ processed: 1, complete: false });
    const cursor = await db.select().from(onlineFastestLapInitialization).where(eq(onlineFastestLapInitialization.id, 1)).get();
    expect(cursor).toMatchObject({ lastCheckedLapId: created.lapId, complete: false });
    expect(await initializeOnlineFastestLapWinners(1)).toEqual({ processed: 0, complete: true });
    expect((await readOnlineLapUpload(created.lapId))?.lapId).toBe(created.lapId);

    const request = {
      accountId, idempotencyKey: `key-${crypto.randomUUID()}`, payloadFingerprint: `fingerprint-${crypto.randomUUID()}`,
    };
    expect(await retainOnlineLapRequest(created.lapId, request, null)).toBe(true);
    expect(await retainOnlineLapRequest(created.lapId, { ...request, idempotencyKey: "late" }, null)).toBe(false);
    expect(await setOnlineLapRetryAfter(created.lapId, request.idempotencyKey, "2026-10-23T00:01:00.000Z")).toBe(true);
    const sent = { result: "success" as const, remoteJobId: "remote-job-1", server: { status: "waiting" as const, reason: null, rank: null }, nextCheckAt: null };
    expect(await settleOnlineLapUpload(created.lapId, accountId, request.idempotencyKey, sent)).toBe(true);
    expect(await settleOnlineLapUpload(created.lapId, accountId, request.idempotencyKey, sent)).toBe(false);
    const upload = await readOnlineLapUpload(created.lapId);
    expect(upload).toMatchObject({ result: "success", remoteJobId: "remote-job-1", uploadedAt: expect.any(String) });
    expect((await getOnlineUploadWinnerPage(null, 250)).items).not.toContainEqual(expect.objectContaining({ lapId: created.lapId }));
    expect((await getOnlineLapUploadStatus(accountId)).lastSyncedAt).toBe(upload!.uploadedAt);
  } finally {
    await deleteSession(created.sessionId);
    if (previous) await db.update(onlineFastestLapInitialization).set({
      lastCheckedLapId: previous.lastCheckedLapId, complete: previous.complete,
    }).where(eq(onlineFastestLapInitialization.id, 1)).run();
  }
});
interface ServerUpload { id: string; status: string; reason: string | null; rank: number | null }

/** The leaderboard server's HTTP side: repeated keys answer with the upload they made before. */
function leaderboardServer() {
  const uploads = new Map<string, ServerUpload>();
  const requests: string[] = [];
  let failFile = false;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const { pathname } = new URL(request.url);
    requests.push(`${request.method} ${pathname}`);
    if (request.method === "PUT") return new Response(null, { status: failFile ? 503 : 200 });
    if (pathname === "/v1/uploads") {
      const { idempotencyKey } = await request.json() as { idempotencyKey: string };
      const upload = uploads.get(idempotencyKey) ?? { id: crypto.randomUUID(), status: "reserved", reason: null, rank: null };
      uploads.set(idempotencyKey, upload);
      return Response.json(upload.status !== "reserved" ? upload
        : { id: upload.id, status: "reserved", uploadUrl: new URL(`/files/${upload.id}`, request.url).href, headers: {}, expiresAt: "2099-01-01T00:00:00Z" });
    }
    const upload = [...uploads.values()].find(({ id }) => pathname.includes(id));
    if (!upload) return Response.json({ error: "not_found", message: "There is no such lap." }, { status: 404 });
    if (request.method === "DELETE") {
      uploads.delete([...uploads].find(([, value]) => value === upload)![0]);
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith("/complete")) upload.status = "waiting";
    return Response.json(upload);
  } });
  return {
    uploads, requests, api: createWorkerApi({ baseUrl: server.url.href }),
    failFiles(value: boolean) { failFile = value; },
    only() { return [...uploads.values()][0]!; },
    stop: () => server.stop(true),
  };
}

/** Everything a restart rebuilds; what survives is in the database. */
function uploadRuntime(server: ReturnType<typeof leaderboardServer>, accountId: string, now: () => number = Date.now) {
  const context = { accountId, accountEpoch: "epoch", revision: 1 };
  const dispatch = createOnlineUploadDispatcher({
    getContext: async () => context,
    isAuthorized: () => true,
    sendLap: (input) => Effect.runPromise(sendLap(server.api, "token", input, accountId)),
    async prepareRecording(lapId) {
      const lap = (await readOnlineLapUpload(lapId))!;
      return { gameId: "ac-evo", trackId: lap.trackId, carId: lap.carId, lapId, lapTimeMs: lap.lapTimeMs, ownerUserId: accountId, lapGuid: lap.lapGuid,
        originalActivityId: lap.originalActivityId, sourceRevision: "revision", sourceKind: "native_capture", recording: new Uint8Array([1]), fingerprint: "fingerprint", setup: null, isSourceCurrent: async () => true };
    },
  }, { readOnlineLapUpload, retainOnlineLapRequest, settleOnlineLapUpload, setOnlineLapRetryAfter }, now);
  const follow = createOnlineUploadFollower({
    getAccountContext: async () => context,
    isAccountContextCurrent: () => true,
    getUpload: (id) => Effect.runPromise(server.api.upload("token", id)),
    getOnlineLapsToFollow, setOnlineLapServerState, setOnlineLapNextCheck, reofferOnlineLap,
  }, now);
  return { dispatch, follow };
}
const evoTrack = () => JSON.stringify([`Track ${crypto.randomUUID()}`, "GP"]);
const historyOf = async (accountId: string, lapId: number) => (await readLapUploadItems(accountId, "history", null, 101)).find((item) => item.lapId === lapId);

test("an interrupted upload resumes with its key after a restart and its result is followed after another", async () => {
  const accountId = await ensureOwner();
  const lap = await addLap({ origin: "native_capture", attribution: "Self", trackId: evoTrack(), time: 89 });
  const server = leaderboardServer();
  try {
    server.failFiles(true);
    expect((await uploadRuntime(server, accountId).dispatch(lap.lapId)).status).toBe("retry");
    server.failFiles(false);
    expect((await uploadRuntime(server, accountId).dispatch(lap.lapId)).status).toBe("success");
    expect(server.uploads.size).toBe(1);
    expect(await historyOf(accountId, lap.lapId)).toMatchObject({ delivery: "accepted", validation: "pending", publication: "not_requested", rank: null });

    const asked = () => server.requests.filter((request) => request.startsWith("GET")).length;
    await uploadRuntime(server, accountId).follow();
    expect(asked()).toBe(0);
    Object.assign(server.only(), { status: "checking" });
    await uploadRuntime(server, accountId, () => Date.now() + 2 * 60_000).follow();
    await uploadRuntime(server, accountId, () => Date.now() + 2 * 60_000).follow();
    expect(asked()).toBe(1);
    Object.assign(server.only(), { status: "accepted", rank: 3 });
    await uploadRuntime(server, accountId, () => Date.now() + 2 * 60 * 60_000).follow();
    expect(await historyOf(accountId, lap.lapId)).toMatchObject({ validation: "validated", publication: "public", rank: 3 });
    await uploadRuntime(server, accountId, () => Date.now() + 9 * 60 * 60_000).follow();
    expect(asked()).toBe(2);
  } finally {
    server.stop();
    await deleteSession(lap.sessionId);
  }
});

test("a refused lap shows its reason and counts as rejected", async () => {
  const accountId = await ensureOwner();
  const lap = await addLap({ origin: "native_capture", attribution: "Self", trackId: evoTrack(), time: 89 });
  const server = leaderboardServer();
  try {
    const rejectedBefore = (await getOnlineLapUploadStatus(accountId)).rejected;
    await uploadRuntime(server, accountId).dispatch(lap.lapId);
    Object.assign(server.only(), { status: "refused", reason: "lap_invalid" });
    await uploadRuntime(server, accountId, () => Date.now() + 2 * 60_000).follow();
    expect(await historyOf(accountId, lap.lapId)).toMatchObject({ delivery: "accepted", validation: "rejected", refusalReason: "lap_invalid" });
    expect((await getOnlineLapUploadStatus(accountId)).rejected).toBe(rejectedBefore + 1);
  } finally {
    server.stop();
    await deleteSession(lap.sessionId);
  }
});

test("an upload that expired after sending goes back to the queue and gets a new key", async () => {
  const accountId = await ensureOwner();
  const lap = await addLap({ origin: "native_capture", attribution: "Self", trackId: evoTrack(), time: 89 });
  const server = leaderboardServer();
  try {
    await uploadRuntime(server, accountId).dispatch(lap.lapId);
    Object.assign(server.only(), { status: "expired" });
    await uploadRuntime(server, accountId, () => Date.now() + 2 * 60_000).follow();
    expect(await readOnlineLapUpload(lap.lapId)).toMatchObject({ result: null, idempotencyKey: null });
    expect((await uploadRuntime(server, accountId).dispatch(lap.lapId)).status).toBe("success");
    expect(server.uploads.size).toBe(2);
  } finally {
    server.stop();
    await deleteSession(lap.sessionId);
  }
});

test("a lap that is gone from the server is shown as withdrawn and never sent again", async () => {
  const accountId = await ensureOwner();
  const lap = await addLap({ origin: "native_capture", attribution: "Self", trackId: evoTrack(), time: 89 });
  const server = leaderboardServer();
  try {
    await uploadRuntime(server, accountId).dispatch(lap.lapId);
    server.uploads.clear();
    await uploadRuntime(server, accountId, () => Date.now() + 2 * 60_000).follow();
    expect(await historyOf(accountId, lap.lapId)).toMatchObject({ delivery: "withdrawn", publication: "withdrawn" });
    const sent = server.requests.length;
    expect((await uploadRuntime(server, accountId).dispatch(lap.lapId)).status).toBe("skipped");
    expect(server.requests).toHaveLength(sent);
    expect(await db.select({ id: laps.id }).from(laps).where(eq(laps.id, lap.lapId)).get()).toEqual({ id: lap.lapId });
  } finally {
    server.stop();
    await deleteSession(lap.sessionId);
  }
});

test("a driver takes an accepted lap down once; a lap still being checked cannot be taken down", async () => {
  const accountId = await ensureOwner();
  const lap = await addLap({ origin: "native_capture", attribution: "Self", trackId: evoTrack(), time: 89 });
  const server = leaderboardServer();
  const account = { accountId, accountEpoch: "epoch", revision: 1 };
  const service = {
    getState: async () => ({}),
    isMutationContextCurrent: () => true,
    getAccountContext: async () => account,
    removeLap: (lapId: string) => Effect.runPromise(server.api.removeLap("token", lapId)),
  } as unknown as Parameters<typeof createOnlineLocalPort>[0];
  const local = createOnlineLocalPort(service, {} as Parameters<typeof createOnlineLocalPort>[1], { getAcceptedOnlineLap, setOnlineLapServerState } as Parameters<typeof createOnlineLocalPort>[2]);
  try {
    await uploadRuntime(server, accountId).dispatch(lap.lapId);
    const remoteJobId = server.only().id;
    const input = { accountEpoch: "epoch", expectedRevision: 1, remoteJobId };
    expect(await local.removeSharedLap(input)).toMatchObject({ ok: false, error: { code: "not_found" } });
    await setOnlineLapServerState(lap.lapId, remoteJobId, { status: "accepted", reason: null, rank: 1 }, null);
    expect(await local.removeSharedLap(input)).toMatchObject({ ok: true });
    expect(server.uploads.size).toBe(0);
    expect(await historyOf(accountId, lap.lapId)).toMatchObject({ delivery: "withdrawn", publication: "withdrawn", rank: null });
    expect((await uploadRuntime(server, accountId).dispatch(lap.lapId)).status).toBe("skipped");
  } finally {
    server.stop();
    await deleteSession(lap.sessionId);
  }
});

test("an accepted lap the server removes later leaves the board here too, and a held lap can be taken down", async () => {
  const accountId = await ensureOwner();
  const lap = await addLap({ origin: "native_capture", attribution: "Self", trackId: evoTrack(), time: 89 });
  const server = leaderboardServer();
  const asked = () => server.requests.filter((request) => request.startsWith("GET")).length;
  const followAfter = (hours: number) => uploadRuntime(server, accountId, () => Date.now() + hours * 60 * 60_000).follow();
  try {
    await uploadRuntime(server, accountId).dispatch(lap.lapId);
    Object.assign(server.only(), { status: "accepted", rank: 1 });
    await followAfter(1);
    await followAfter(20);
    expect(asked()).toBe(1);
    Object.assign(server.only(), { status: "held", rank: null });
    await followAfter(26);
    expect(await getAcceptedOnlineLap(accountId, server.only().id)).not.toBeNull();
    server.uploads.clear();
    await followAfter(60);
    expect(await historyOf(accountId, lap.lapId)).toMatchObject({ delivery: "withdrawn", publication: "withdrawn" });
  } finally {
    server.stop();
    await deleteSession(lap.sessionId);
  }
});

test("after a lap ends with mode_not_allowed the next best lap is offered", async () => {
  const accountId = await ensureOwner();
  const trackId = evoTrack();
  const carId = `next-car-${crypto.randomUUID()}`;
  const slower = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 90 });
  const best = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 89 });
  const winners = async () => (await getOnlineUploadWinnerPage(null, 250)).items.filter((item) => item.trackId === trackId).map(({ lapId }) => lapId);
  try {
    expect(await winners()).toEqual([best.lapId]);
    await retainOnlineLapRequest(best.lapId, { accountId, idempotencyKey: "key", payloadFingerprint: "fingerprint" }, null);
    expect(await settleOnlineLapUpload(best.lapId, accountId, "key", { result: "mode_not_allowed" })).toBe(true);
    await refillOnlineWinners();
    expect(await winners()).toEqual([slower.lapId]);
  } finally {
    await deleteSession(slower.sessionId);
    await deleteSession(best.sessionId);
  }
});

test("a setup goes with a lap only when the driver confirmed it and its bytes are intact", async () => {
  const lap = await addLap({ origin: "native_capture", attribution: "Self", trackId: evoTrack(), time: 89 });
  const setupContent = Buffer.from([0, 1, 2, 255]);
  const setupSha256 = new Bun.CryptoHasher("sha256").update(setupContent).digest("hex");
  const experiment = await db.insert(experiments).values({ gameId: "ac-evo", name: "Setup" }).returning({ id: experiments.id }).get();
  try {
    const version = await db.insert(experimentVersions).values({ experimentId: experiment.id, version: 1, label: "v1", setupContent, setupSha256 }).returning({ id: experimentVersions.id }).get();
    const run = await db.insert(experimentRuns).values({ experimentId: experiment.id, versionId: version.id, state: "ended", targetLaps: 1, startedAt: "2026-01-01" }).returning({ id: experimentRuns.id }).get();
    expect(await getConfirmedLapSetup(lap.lapId)).toBeNull();
    await db.update(laps).set({ experimentRunId: run.id, experimentVersionId: version.id }).where(eq(laps.id, lap.lapId));
    expect(await getConfirmedLapSetup(lap.lapId)).toBeNull();
    await db.update(experimentRuns).set({ setupConfirmedAt: "2026-01-01" }).where(eq(experimentRuns.id, run.id));
    const setup = await getConfirmedLapSetup(lap.lapId);
    expect(Buffer.from(setup!.content)).toEqual(setupContent);
    expect(setup!.sha256).toBe(setupSha256);
    await db.update(experimentVersions).set({ setupSha256: "0".repeat(64) }).where(eq(experimentVersions.id, version.id));
    expect(await getConfirmedLapSetup(lap.lapId)).toBeNull();
  } finally {
    await deleteSession(lap.sessionId);
    await db.delete(experiments).where(eq(experiments.id, experiment.id));
  }
});

test("a pass sends only laps that waited six hours and leaves other games alone", async () => {
  const accountId = await ensureOwner();
  const old = await addLap({ origin: "native_capture", attribution: "Self", trackId: evoTrack(), time: 89 });
  const fresh = await addLap({ origin: "native_capture", attribution: "Self", trackId: evoTrack(), time: 89 });
  const otherGame = await addLap({ gameId: "acc", origin: "native_capture", attribution: "Self", time: 89 });
  const attempted: number[] = [];
  const recorded = (hours: number) => new Date(Date.now() - hours * 60 * 60_000).toISOString().slice(0, 19).replace("T", " ");
  try {
    await db.update(laps).set({ createdAt: recorded(7) }).where(inArray(laps.id, [old.lapId, otherGame.lapId]));
    await db.update(laps).set({ createdAt: recorded(5) }).where(eq(laps.id, fresh.lapId));
    await createOnlineUploadPass({
      refillOnlineWinners, getOnlineUploadWinnerPage, isUploadContextCurrent: () => true,
      dispatch: async (lapId) => { attempted.push(lapId); return { status: "skipped", error: null }; },
    })({ accountId, accountEpoch: "epoch", revision: 1 });
    expect(attempted).toContain(old.lapId);
    expect(attempted).not.toContain(fresh.lapId);
    expect(attempted).not.toContain(otherGame.lapId);
  } finally {
    for (const { sessionId } of [old, fresh, otherGame]) await deleteSession(sessionId);
  }
});

test("a withdrawn winner is replaced by the best stored lap, not by the next slower capture", async () => {
  await ensureOwner();
  const trackId = `null-winner-${crypto.randomUUID()}`;
  const carId = `null-winner-car-${crypto.randomUUID()}`;
  const created: number[] = [];
  try {
    const old = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 80 });
    created.push(old.sessionId);
    await db.update(onlineFastestComboLaps).set({ lapId: null }).where(eq(onlineFastestComboLaps.lapId, old.lapId)).run();
    const slower = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 90 });
    created.push(slower.sessionId);
    await refillOnlineWinners();
    expect(await db.select({ lapId: onlineFastestComboLaps.lapId, lapTimeMs: onlineFastestComboLaps.lapTimeMs })
      .from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.carId, carId)).get())
      .toEqual({ lapId: old.lapId, lapTimeMs: 80_000 });
  } finally {
    for (const sessionId of created) await deleteSession(sessionId);
  }
});

test("finalized completion is idempotent and rejects changed source window", async () => {
  await ensureOwner();
  const created = await addLap({ origin: "native_capture", provisional: true, time: 92, attribution: "Self" });
  const complete = (frames: number, time: number, domain: string) => updateCapturedLap(
    created.lapId, created.sessionId, 1, time, true, null, frames, null, null, null,
    [time / 3, time / 3, time / 3], null, undefined, null, null,
    { ...created.attribution!, source: { domain, startMs: 0, endMs: 10_000 } },
  );
  try {
    await complete(11, 92, created.attribution!.source.domain);
    const before = await db.select({ evaluatedAt: laps.onlineEvaluatedAt }).from(laps).where(eq(laps.id, created.lapId)).get();
    const winnerBefore = await db.select().from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, created.lapId)).get();
    await complete(11, 92, created.attribution!.source.domain);
    expect(await db.select({ evaluatedAt: laps.onlineEvaluatedAt }).from(laps).where(eq(laps.id, created.lapId)).get()).toEqual(before);
    expect(await db.select().from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, created.lapId)).get()).toEqual(winnerBefore);
    await expect(complete(12, 92, created.attribution!.source.domain)).rejects.toThrow("Finalized lap source window changed");
    expect(await db.select({ evaluatedAt: laps.onlineEvaluatedAt }).from(laps).where(eq(laps.id, created.lapId)).get()).toEqual(before);
    expect(await db.select().from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, created.lapId)).get()).toEqual(winnerBefore);
  } finally {
    await deleteSession(created.sessionId);
  }
});

test("initialization processes below-cursor provisional rows once and leaves state unchanged on rollback", async () => {
  await ensureOwner();
  const created = await addLap({ origin: "native_capture", provisional: true, time: 92, attribution: "Self" });
  const previous = await readDb.select().from(onlineFastestLapInitialization).where(eq(onlineFastestLapInitialization.id, 1)).get();
  try {
    await db.update(onlineFastestLapInitialization).set({ lastCheckedLapId: created.lapId, complete: false })
      .where(eq(onlineFastestLapInitialization.id, 1)).run();
    const complete = () => updateCapturedLap(created.lapId, created.sessionId, 1, 92, true, null, 11, null, null, null,
      [92 / 3, 92 / 3, 92 / 3], null, undefined, null, null, created.attribution);
    await complete();
    const evaluatedAt = (await db.select({ evaluatedAt: laps.onlineEvaluatedAt }).from(laps).where(eq(laps.id, created.lapId)).get())?.evaluatedAt;
    await complete();
    expect((await db.select({ evaluatedAt: laps.onlineEvaluatedAt }).from(laps).where(eq(laps.id, created.lapId)).get())?.evaluatedAt).toBe(evaluatedAt);
    expect(evaluatedAt).toBeTruthy();
    expect(await initializeOnlineFastestLapWinners(1)).toEqual({ processed: 0, complete: true });
    expect((await readOnlineLapUpload(created.lapId))?.lapId).toBe(created.lapId);
    await db.update(onlineFastestLapInitialization).set({ lastCheckedLapId: 0, complete: false })
      .where(eq(onlineFastestLapInitialization.id, 1)).run();
    const stateBefore = await db.select().from(onlineFastestLapInitialization).where(eq(onlineFastestLapInitialization.id, 1)).get();
    const markerBefore = await db.select({ evaluatedAt: laps.onlineEvaluatedAt }).from(laps).where(eq(laps.id, created.lapId)).get();
    const winnerBefore = await db.select().from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, created.lapId)).get();
    await expect(db.transaction(async (tx) => {
      await tx.update(onlineFastestLapInitialization).set({ lastCheckedLapId: created.lapId, complete: true })
        .where(eq(onlineFastestLapInitialization.id, 1)).run();
      await tx.update(laps).set({ onlineEvaluatedAt: null }).where(eq(laps.id, created.lapId)).run();
      await tx.delete(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, created.lapId)).run();
      throw new Error("rollback fixture");
    })).rejects.toThrow("rollback fixture");
    expect(await db.select().from(onlineFastestLapInitialization).where(eq(onlineFastestLapInitialization.id, 1)).get()).toEqual(stateBefore);
    expect(await db.select({ evaluatedAt: laps.onlineEvaluatedAt }).from(laps).where(eq(laps.id, created.lapId)).get()).toEqual(markerBefore);
    expect(await db.select().from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, created.lapId)).get()).toEqual(winnerBefore);
  } finally {
    await deleteSession(created.sessionId);
    if (previous) await db.update(onlineFastestLapInitialization).set({
      lastCheckedLapId: previous.lastCheckedLapId, complete: previous.complete,
    }).where(eq(onlineFastestLapInitialization.id, 1)).run();
  }
});

test("malformed persisted stints are evaluated as Unknown during initialization", async () => {
  await ensureOwner();
  const created = await addLap({ origin: "native_capture", attribution: "Self", time: 88 });
  const previous = await readDb.select().from(onlineFastestLapInitialization).where(eq(onlineFastestLapInitialization.id, 1)).get();
  try {
    for (const stints of ["null", "{}", "{"]) {
      await db.delete(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, created.lapId)).run();
      await db.update(laps).set({ onlineEvaluatedAt: null, driverAttributionStints: sql`${stints}` })
        .where(eq(laps.id, created.lapId)).run();
      await db.update(onlineFastestLapInitialization).set({ lastCheckedLapId: created.lapId - 1, complete: false })
        .where(eq(onlineFastestLapInitialization.id, 1)).run();
      expect(await initializeOnlineFastestLapWinners(1)).toEqual({ processed: 1, complete: false });
      expect(await readOnlineLapUpload(created.lapId)).toBeNull();
    }
  } finally {
    await deleteSession(created.sessionId);
    if (previous) await db.update(onlineFastestLapInitialization).set({
      lastCheckedLapId: previous.lastCheckedLapId, complete: previous.complete,
    }).where(eq(onlineFastestLapInitialization.id, 1)).run();
  }
});

test("live winners beyond initialization cursor do not skip older rows; completed initialization stays complete", async () => {
  await ensureOwner();
  const trackId = `cursor-live-${crypto.randomUUID()}`;
  const carId = `cursor-live-car-${crypto.randomUUID()}`;
  const old = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 91 });
  const previous = await readDb.select().from(onlineFastestLapInitialization).where(eq(onlineFastestLapInitialization.id, 1)).get();
  let laterSessionId: number | undefined;
  try {
    await db.delete(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, old.lapId)).run();
    await db.update(laps).set({ onlineEvaluatedAt: null }).where(eq(laps.id, old.lapId)).run();
    await db.update(onlineFastestLapInitialization).set({ lastCheckedLapId: old.lapId - 1, complete: false })
      .where(eq(onlineFastestLapInitialization.id, 1)).run();
    const later = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 90 });
    laterSessionId = later.sessionId;
    const liveEvaluatedAt = (await db.select({ evaluatedAt: laps.onlineEvaluatedAt }).from(laps).where(eq(laps.id, later.lapId)).get())?.evaluatedAt;
    const liveWinner = await db.select().from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, later.lapId)).get();
    expect((await readOnlineLapUpload(later.lapId))?.lapId).toBe(later.lapId);
    expect(await initializeOnlineFastestLapWinners(1)).toEqual({ processed: 1, complete: false });
    expect((await readOnlineLapUpload(later.lapId))?.lapId).toBe(later.lapId);
    expect(await initializeOnlineFastestLapWinners(1)).toEqual({ processed: 1, complete: false });
    expect((await db.select({ evaluatedAt: laps.onlineEvaluatedAt }).from(laps).where(eq(laps.id, later.lapId)).get())?.evaluatedAt)
      .toBe(liveEvaluatedAt);
    expect(await db.select().from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.lapId, later.lapId)).get()).toEqual(liveWinner);
    expect(await initializeOnlineFastestLapWinners(1)).toEqual({ processed: 0, complete: true });
    expect(await initializeOnlineFastestLapWinners(1)).toEqual({ processed: 0, complete: true });
  } finally {
    await deleteSession(old.sessionId);
    if (laterSessionId !== undefined) await deleteSession(laterSessionId);
    if (previous) await db.update(onlineFastestLapInitialization).set({
      lastCheckedLapId: previous.lastCheckedLapId, complete: previous.complete,
    }).where(eq(onlineFastestLapInitialization.id, 1)).run();
  }
});

test("deleting winner does not select slower eligible lap as fallback", async () => {
  await ensureOwner();
  const trackId = `delete-winner-${crypto.randomUUID()}`;
  const carId = `delete-winner-car-${crypto.randomUUID()}`;
  const created: number[] = [];
  try {
    const fast = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 89 });
    created.push(fast.sessionId);
    const slow = await addLap({ origin: "native_capture", attribution: "Self", trackId, carId, time: 90 });
    created.push(slow.sessionId);
    await deleteSession(fast.sessionId);
    created.splice(created.indexOf(fast.sessionId), 1);
    expect(await readOnlineLapUpload(slow.lapId)).toBeNull();
    const winners = await db.select({ lapId: onlineFastestComboLaps.lapId })
      .from(onlineFastestComboLaps).where(eq(onlineFastestComboLaps.gameId, slow.gameId)).all();
    expect(winners.some((row) => row.lapId === slow.lapId)).toBe(false);
  } finally {
    for (const sessionId of created) await deleteSession(sessionId);
  }
});
