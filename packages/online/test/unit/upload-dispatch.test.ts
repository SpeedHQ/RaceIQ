import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { APP_VERSION } from "@raceiq/shared/platform/runtime/app-version";
import { OnlineAdapterError } from "../../server/adapter-error";
import { MAX_ONLINE_UPLOAD_BYTES } from "../../server/payload";
import { sendLap } from "../../server/send-lap";
import { createOnlineUploadDispatcher, type OnlineUploadRow, type OnlineUploadStorage } from "../../server/upload-dispatch";
import { createWorkerApi } from "../../server/worker-api";

const row: OnlineUploadRow = {
  lapId: 1, gameId: "ac-evo", trackId: JSON.stringify(["Spa", "GP"]), carId: "Mazda MX-5", lapTimeMs: 90_000, accountId: "owner",
  originalActivityId: "activity", lapGuid: "guid", result: null, requestAccountId: null, idempotencyKey: null, payloadFingerprint: null, retryAfter: null,
};
const waiting = (id: string) => Response.json({ id, status: "waiting", reason: null, rank: null });
const refusal = (status: number, error: string) => Response.json({ error, message: error }, { status });

function harness(options: { recording?: Uint8Array<ArrayBuffer>; gameId?: string; trackId?: string; failure?: string } = {}) {
  const state = { row: { ...row, gameId: options.gameId ?? row.gameId, trackId: options.trackId ?? row.trackId } as OnlineUploadRow | null, now: Date.parse("2026-10-01T00:00:00Z"), revision: 1, fingerprint: "fp", prepared: 0, isSharing: true };
  const requests: { method: string; path: string; authorization: string | null; body: Record<string, unknown> | null }[] = [];
  let onRequest = (_key: string): Response => Response.json({ id: "upload-1", status: "reserved", uploadUrl: "https://storage.test/file?signature=1", headers: {}, expiresAt: "2026-10-01T00:10:00Z" });
  let onFile = (): Response => new Response(null);
  const fetcher = (async (address: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(address));
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    requests.push({ method: init?.method ?? "GET", path: url.host + url.pathname, authorization: headers.get("Authorization"), body });
    if (url.host === "storage.test") return onFile();
    return url.pathname.endsWith("/complete") ? waiting("upload-1") : onRequest(body.idempotencyKey);
  }) as typeof fetch;
  const api = createWorkerApi({ baseUrl: "https://leaderboard.test", fetch: fetcher });
  const storage: OnlineUploadStorage = {
    readOnlineLapUpload: async () => state.row,
    async retainOnlineLapRequest(_lapId, request, replacedKey) {
      if (!state.row || state.row.idempotencyKey !== replacedKey) return false;
      state.row = { ...state.row, requestAccountId: request.accountId, idempotencyKey: request.idempotencyKey, payloadFingerprint: request.payloadFingerprint, retryAfter: null };
      return true;
    },
    async settleOnlineLapUpload(_lapId, _accountId, key, outcome) {
      if (!state.row || state.row.idempotencyKey !== key) return false;
      state.row = { ...state.row, result: outcome.result };
      return true;
    },
    async setOnlineLapRetryAfter(_lapId, _key, retryAfter) {
      if (state.row) state.row = { ...state.row, retryAfter };
      return true;
    },
  };
  const dispatch = createOnlineUploadDispatcher({
    getContext: async () => ({ accountId: "owner", accountEpoch: "epoch", revision: state.revision }),
    isAuthorized: () => state.isSharing,
    async prepareRecording() {
      state.prepared++;
      if (options.failure) throw Object.assign(new Error(options.failure), { code: options.failure });
      return { gameId: options.gameId === "f1-2025" ? "f1-2025" : "ac-evo", trackId: options.trackId ?? row.trackId, carId: row.carId, lapId: 1, lapTimeMs: 90_000, ownerUserId: "owner", lapGuid: "guid", originalActivityId: "activity",
        sourceRevision: "revision", sourceKind: "native_capture", recording: options.recording ?? new Uint8Array([1, 2]), fingerprint: state.fingerprint, setup: null, isSourceCurrent: async () => true };
    },
    sendLap: (input) => Effect.runPromise(sendLap(api, "session-token", input, "owner")).catch((cause) => {
      throw state.isSharing ? cause : new OnlineAdapterError("not_connected", true);
    }),
  }, storage, () => state.now);
  return {
    dispatch, state, requests,
    answer(next: typeof onRequest) { onRequest = next; },
    storageAnswer(next: typeof onFile) { onFile = next; },
    keys: () => requests.filter(({ body }) => body).map(({ body }) => String(body!.idempotencyKey)),
  };
}

describe("online upload dispatcher", () => {
  test("sends the lap and keeps the session token away from file storage", async () => {
    const h = harness();
    expect(await h.dispatch(1)).toEqual({ status: "success", error: null });
    expect(h.state.row?.result).toBe("success");
    expect(h.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "POST leaderboard.test/v1/uploads", "PUT storage.test/file", "POST leaderboard.test/v1/uploads/upload-1/complete",
    ]);
    expect(h.requests[0]!.body).toMatchObject({ gameId: "ac-evo", carId: "Mazda MX-5", trackId: "Spa", layoutId: "GP", lapTimeMs: 90_000, bytes: 2 });
    expect(h.requests.map(({ authorization }) => authorization)).toEqual(["Bearer session-token", null, "Bearer session-token"]);
    expect((await h.dispatch(1)).status).toBe("skipped");
    expect(h.requests).toHaveLength(3);
  });

  test("a lap slower than the driver's best on the board is final", async () => {
    const h = harness();
    h.answer(() => Response.json({ status: "not_ranked", timeToBeatMs: 89_000 }));
    expect(await h.dispatch(1)).toEqual({ status: "not_ranked", error: null });
    expect(h.state.row?.result).toBe("not_ranked");
    expect((await h.dispatch(1)).status).toBe("skipped");
    expect(h.requests).toHaveLength(1);
  });

  test("an upload interrupted after the link resumes with the same key", async () => {
    const h = harness();
    h.storageAnswer(() => { throw new TypeError("connection lost"); });
    expect(await h.dispatch(1)).toMatchObject({ status: "retry", error: { code: "offline" } });
    expect(await h.dispatch(1)).toEqual({ status: "paused", error: null });
    h.state.now += 5 * 60_000;
    h.storageAnswer(() => new Response(null));
    expect((await h.dispatch(1)).status).toBe("success");
    const [first, second] = h.keys();
    expect(second).toBe(first!);
  });

  test("sharing switched off while a lap is sent cancels the upload without a wait, and it resumes later", async () => {
    const h = harness();
    h.storageAnswer(() => { h.state.isSharing = false; throw new TypeError("connection lost"); });
    expect(await h.dispatch(1)).toEqual({ status: "skipped", error: null });
    expect(h.state.row).toMatchObject({ result: null, retryAfter: null });
    h.state.isSharing = true;
    h.storageAnswer(() => new Response(null));
    expect((await h.dispatch(1)).status).toBe("success");
    expect(new Set(h.keys()).size).toBe(1);
  });

  test("a recording that changed since the first try gets a new key", async () => {
    const h = harness();
    h.storageAnswer(() => { throw new TypeError("connection lost"); });
    await h.dispatch(1);
    h.state.now += 5 * 60_000;
    h.state.fingerprint = "changed";
    h.storageAnswer(() => new Response(null));
    expect((await h.dispatch(1)).status).toBe("success");
    expect(new Set(h.keys()).size).toBe(2);
  });

  test("an F1 lap is sent with its track number and no layout", async () => {
    const h = harness({ gameId: "f1-2025", trackId: "32" });
    expect((await h.dispatch(1)).status).toBe("success");
    expect(h.requests[0]!.body).toMatchObject({ gameId: "f1-2025", trackId: "32", layoutId: "", appVersion: APP_VERSION });
  });

  test("a lap from a mode that does not count is never tried again", async () => {
    const failure = "mode_not_allowed";
    const h = harness({ failure });
    expect(await h.dispatch(1)).toMatchObject({ status: "rejected", error: { code: failure } });
    expect(h.state.row?.result).toBe(failure);
    expect(h.requests).toEqual([]);
  });

  test("a lap waits while the server has its game closed, and is sent once it opens again", async () => {
    const h = harness();
    h.answer(() => Response.json({ error: "unsupported_game" }, { status: 400 }));
    expect(await h.dispatch(1)).toMatchObject({ status: "retry", error: { code: "unsupported_game" } });
    expect(h.state.row?.result).toBeNull();
    h.state.now += 6 * 60 * 60_000;
    expect((await h.dispatch(1)).status).toBe("skipped");
    expect(h.requests).toHaveLength(1);
    h.state.now += 2 * 60 * 60_000;
    h.answer(() => waiting("upload-1"));
    expect((await h.dispatch(1)).status).toBe("success");
  });

  test("an expired upload is sent again at once with a new key", async () => {
    const h = harness();
    let expiredKey: string | null = null;
    h.answer((key) => {
      expiredKey ??= key;
      return key === expiredKey ? Response.json({ id: "old", status: "expired", reason: null, rank: null }) : waiting("upload-2");
    });
    expect((await h.dispatch(1)).status).toBe("success");
    expect(new Set(h.keys()).size).toBe(2);
    expect(h.state.row?.idempotencyKey).toBe(h.keys()[1]!);
  });

  test("a pause at the server keeps the lap and is not asked again until it is due", async () => {
    const h = harness();
    h.answer(() => refusal(503, "uploads_paused"));
    expect(await h.dispatch(1)).toMatchObject({ status: "retry", error: { code: "uploads_paused", retryAfter: "2026-10-01T00:30:00.000Z" } });
    h.state.now += 29 * 60_000;
    expect((await h.dispatch(1)).status).toBe("paused");
    expect(h.state.prepared).toBe(1);
    h.answer(() => waiting("upload-1"));
    h.state.now += 60_000;
    expect((await h.dispatch(1)).status).toBe("success");
  });

  test.each([[401, "sign_in_required", "auth_failed"], [403, "consent_required", "consent_required"]] as const)("%d %s waits for the driver and keeps the lap", async (status, code, expected) => {
    const h = harness();
    h.answer(() => refusal(status, code));
    expect(await h.dispatch(1)).toMatchObject({ status: "retry", error: { code: expected, retryAfter: null } });
    h.state.now += 7 * 24 * 60 * 60_000;
    expect((await h.dispatch(1)).status).toBe("paused");
    expect(h.state.row?.result).toBeNull();
    h.state.revision++;
    h.answer(() => waiting("upload-1"));
    expect((await h.dispatch(1)).status).toBe("success");
  });

  test("a recording over 20 MB is never sent", async () => {
    const h = harness({ recording: new Uint8Array(MAX_ONLINE_UPLOAD_BYTES + 1) });
    expect(await h.dispatch(1)).toMatchObject({ status: "rejected", error: { code: "recording_too_large" } });
    expect(h.state.row?.result).toBe("recording_too_large");
    expect(h.requests).toEqual([]);
  });

  test("a lap beaten or deleted after the link is given is not sent", async () => {
    const h = harness();
    h.answer(() => {
      h.state.row = null;
      return Response.json({ id: "upload-1", status: "reserved", uploadUrl: "https://storage.test/file", headers: {}, expiresAt: "2026-10-01T00:10:00Z" });
    });
    expect(await h.dispatch(1)).toEqual({ status: "skipped", error: null });
    expect(h.requests).toHaveLength(1);
  });

  test("other games are never prepared or sent", async () => {
    const h = harness({ gameId: "acc" });
    expect(await h.dispatch(1)).toEqual({ status: "skipped", error: null });
    expect(h.state.prepared).toBe(0);
    expect(h.requests).toEqual([]);
  });
});
