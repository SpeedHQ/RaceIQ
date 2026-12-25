import { saveCompareAnalysis } from "@raceiq/db/analysis-queries";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";

import { db } from "@raceiq/db";
import { lapAnalyses } from "@raceiq/db/schema";

import { analyseSemanticIds } from "@raceiq/shared/games/metric-contracts";
import { getGame } from "@raceiq/shared/games/registry";
import { semanticReplayIds } from "@raceiq/lap-replay/server";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { decodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { EncodedAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";

import { deleteSession, insertSession, updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { cacheDelete, cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { createAnalysisRoutes } from "../../../src/routes/laps/analysis-routes";
import { beginRequestAuthorization } from "../../../src/runtime/http-access";
import { createCodexLapAnalysisAdapter } from "../../../src/ai/codex/lap-analysis";
import { lapRoutes } from "../../../src/routes/laps/index";
import { initServerGameAdapters } from "../../../src/games/init";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";

initGameAdapters();
initServerGameAdapters();

// Raw files here never exist, but session deletes write LMU opponent-index state beside them, so the folder must be writable.
const VIRTUAL_RAW_DIR = join(tmpdir(), `raceiq-lap-analysis-route-${process.pid}`);
beforeAll(() => runWorkerJobsInline(lapWorkerJobs));
afterAll(() => {
  runWorkerJobsInline(null);
  rmSync(VIRTUAL_RAW_DIR, { recursive: true, force: true });
});

test("semantic replay requests F1 Analyse dependencies", () => {
  const ids = semanticReplayIds("f1-2025");
  expect(ids).toEqual([...analyseSemanticIds(getGame("f1-2025")), "motion.position-y", "timing.last-lap"]);
  expect(ids).toContain("timing.current-lap");
  expect(ids).toContain("timing.lap-fraction");
  expect(ids).toContain("tire.temperature.surface.representative");
  expect(ids).toContain("tire.temperature.surface.inner");
  expect(ids).toContain("tire.temperature.surface.middle");
  expect(ids).toContain("tire.temperature.surface.outer");
  expect(ids).toContain("tire.temperature.core");
  expect(ids).not.toContain("tires.wheel-in-puddle-depth");
});

describe("GET /api/laps/:id/semantic-telemetry", () => {
  test("returns full F1 Analyse replay with adapter channels", async () => {
    const sessionId = await insertSession("0", "0", "f1-2025");
    await updateSessionRawFile(sessionId, join(VIRTUAL_RAW_DIR, "f1-replay.bin"), "test");
    const lapId = await insertLap(sessionId, 1, 80.9, true, 12, 2, null, null, null, null, null);
    cacheSet(lapId, [
      packet("f1-2025", { TimestampMS: 1_000, Speed: 10 }),
      packet("f1-2025", { TimestampMS: 1_017, Speed: 20 }),
    ]);
    try {
      const response = await lapRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, {
        headers: { "X-Game-Id": "f1-2025" },
      });

      expect(response.status).toBe(200);
      const body = await response.json() as {
        lapId: number;
        requestedSemanticIds: readonly string[];
        envelopes: { sequence: number; values: { semanticId: string }[] }[];
        parseError: string | null;
      };
      expect(body.lapId).toBe(lapId);
      expect(body.parseError).toBeNull();
      expect(body.requestedSemanticIds).toEqual([...analyseSemanticIds(getGame("f1-2025")), "motion.position-y", "timing.last-lap"]);
      expect(body.envelopes).toHaveLength(2);
      expect(body.envelopes.map((envelope) => envelope.sequence)).toEqual([0, 1]);
      expect(body.envelopes[0]?.values).toEqual(
        expect.arrayContaining([expect.objectContaining({ semanticId: "motion.speed", value: 10 })]),
      );
      expect(body.envelopes[1]?.values).toEqual(
        expect.arrayContaining([expect.objectContaining({ semanticId: "motion.speed", value: 20 })]),
      );
    } finally {
      cacheDelete(lapId);
      await deleteSession(sessionId);
    }
  });
});

describe("GET /api/laps/:id/semantic-telemetry?view=track-map", () => {
  test("returns compact iRacing GPS and progress samples", async () => {
    const sessionId = await insertSession("0", "0", "iracing");
    await updateSessionRawFile(sessionId, join(VIRTUAL_RAW_DIR, "iracing-replay.bin"), "test");
    const lapId = await insertLap(sessionId, 1, 80.9, true, 12, 2, null, null, null, null, null);
    cacheSet(lapId, [0.25, 0.75].map((lapDistancePct, index) => packet("iracing", {
      iracing: { lapDistancePct, sessionTick: index + 1 } as TelemetryPacket["iracing"],
      CurrentRaceTime: index,
      TimestampMS: index * 1_000,
    })));
    try {
      const response = await lapRoutes.request(`/api/laps/${lapId}/semantic-telemetry?view=track-map`, {
        headers: { "X-Game-Id": "iracing" },
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      const body = JSON.parse(text) as {
        lapId: number;
        trackOrigin: { latitude: number; longitude: number } | null;
        samples: { latitude: number | null; longitude: number | null; fraction: number | null }[];
        envelopes?: unknown;
        requestedSemanticIds?: unknown;
      };
      expect(body.lapId).toBe(lapId);
      expect(body.trackOrigin).toBeNull();
      expect(body.samples.map((sample) => sample.fraction)).toEqual([0.25, 0.75]);
      expect(body.samples.every((sample) => sample.latitude === null && sample.longitude === null)).toBe(true);
      expect(body).not.toHaveProperty("envelopes");
      expect(body).not.toHaveProperty("requestedSemanticIds");
      expect(text.length).toBeLessThan(2_000);
    } finally {
      cacheDelete(lapId);
      await deleteSession(sessionId);
    }
  });
});

describe("GET /api/laps/review", () => {
  test("returns only top valid metadata laps for a track/car", async () => {
    const sessionId = await insertSession("10", "20", "acc");
    await updateSessionRawFile(sessionId, "review-capture.bin", "test");
    const noCaptureSession = await insertSession("10", "20", "acc");
    await insertLap(noCaptureSession, 1, 55, true, null, 0, null, null, null, null, null);
    const lapIds = await Promise.all([61, 59, 62, 58, 60, 57].map((time, index) => insertLap(sessionId, index + 1, time, true, null, 0, null, null, null, null, null)));
    try {
      const response = await lapRoutes.request("/api/laps/review?gameId=acc&trackId=20&carId=10");
      expect(response.status).toBe(200);
      const body = await response.json() as { id: number; lapTime: number }[];
      expect(body).toHaveLength(5);
      expect(body.map((lap) => lap.lapTime)).toEqual([57, 58, 59, 60, 61]);
      expect(body.map((lap) => lap.id)).toEqual([lapIds[5], lapIds[3], lapIds[1], lapIds[4], lapIds[0]]);
    } finally {
      await deleteSession(noCaptureSession);
      await deleteSession(sessionId);
    }
  });
});

describe("GET /api/laps/compare-line-spread", () => {
  test("returns null for zero-filled position telemetry across compatible sessions", async () => {
    const sessionA = await insertSession("10", "20", "acc");
    const sessionB = await insertSession("10", "20", "acc");
    const lapA = await insertLap(sessionA, 1, 61, true, null, 0, null, null, null, null, null);
    const lapB = await insertLap(sessionB, 1, 62, true, null, 0, null, null, null, null, null);
    const missingPositionTelemetry = () => Array.from({ length: 30 }, (_, index) => packet("acc", {
      DistanceTraveled: index,
      CurrentLap: index,
      TimestampMS: index * 1_000,
      PositionX: 0,
      PositionZ: 0,
    }));
    cacheSet(lapA, missingPositionTelemetry());
    cacheSet(lapB, missingPositionTelemetry());
    try {
      const response = await lapRoutes.request(`/api/laps/compare-line-spread?gameId=acc&lapIds=${lapA},${lapB}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toBeNull();
    } finally {
      cacheDelete(lapA);
      cacheDelete(lapB);
      await deleteSession(sessionA);
      await deleteSession(sessionB);
    }
  });

  test("rejects malformed, missing, and incompatible lap pairs", async () => {
    expect((await lapRoutes.request("/api/laps/compare-line-spread?gameId=acc&lapIds=1,1")).status).toBe(400);
    expect((await lapRoutes.request("/api/laps/compare-line-spread?gameId=acc&lapIds=1")).status).toBe(400);
    expect((await lapRoutes.request("/api/laps/compare-line-spread?gameId=acc&lapIds=999999,999998")).status).toBe(400);

    const sessionA = await insertSession("10", "20", "acc");
    const sessionB = await insertSession("10", "21", "acc");
    const lapA = await insertLap(sessionA, 1, 61, true, null, 0, null, null, null, null, null);
    const lapB = await insertLap(sessionB, 1, 62, true, null, 0, null, null, null, null, null);
    try {
      expect((await lapRoutes.request(`/api/laps/compare-line-spread?gameId=acc&lapIds=${lapA},${lapB}`)).status).toBe(400);
      expect((await lapRoutes.request(`/api/laps/compare-line-spread?gameId=f1-2025&lapIds=${lapA},${lapB}`)).status).toBe(400);
    } finally {
      await deleteSession(sessionA);
      await deleteSession(sessionB);
    }
  });
});

describe("POST /api/laps/aligned-telemetry", () => {
  test("preserves requested order, wheel wear, sectors, and base cache identity", async () => {
    const sessionId = await insertSession("10", "20", "acc");
    await updateSessionRawFile(sessionId, join(VIRTUAL_RAW_DIR, "alignment-capture.bin"), "test");
    const lapA = await insertLap(sessionId, 1, 61, true, 12, 3, null, null, null, [20, 21, 20], null);
    const lapB = await insertLap(sessionId, 2, 60, true, 1_012, 3, null, null, null, [19, 21, 20], null);
    const telemetry = (offset: number) => [0, 1, 2].map((distance, index) => packet("acc", {
      DistanceTraveled: distance,
      CurrentLap: index,
      TimestampMS: index * 1_000,
      PositionX: distance,
      PositionZ: distance,
      TireWearFL: offset + index / 10,
      TireWearFR: offset + index / 10 + 0.01,
      TireWearRL: offset + index / 10 + 0.02,
      TireWearRR: offset + index / 10 + 0.03,
    }));
    cacheSet(lapA, telemetry(0));
    cacheSet(lapB, telemetry(0.1));
    const request = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [lapB, lapA], step: 1 }) };
    try {
      const response = await lapRoutes.request("/api/laps/aligned-telemetry", request);
      expect(response.status).toBe(200);
      expect(response.headers.get("X-RaceIQ-Cache")).toBe("MISS");
      const set = decodeAlignedLapSet((await response.json()) as EncodedAlignedLapSet);
      expect(set.laps.map((lap) => lap.lapId)).toEqual([lapB, lapA]);
      expect(set.laps[0]!.sectorTimes).toEqual([19, 21, 20]);
      expect(set.laps[0]!.tireWear).not.toBeNull();
      expect(set.laps[0]!.tireWear!.RR.length).toBe(set.distanceMeters.length);

      const repeated = await lapRoutes.request("/api/laps/aligned-telemetry", request);
      expect(repeated.status).toBe(200);
      expect(repeated.headers.get("X-RaceIQ-Cache")).toBe("HIT");
    } finally {
      cacheDelete(lapA);
      cacheDelete(lapB);
      await deleteSession(sessionId);
    }
  });
});

  test("rejects malformed and missing alignment requests and returns empty spread", async () => {
    const malformed = await lapRoutes.request("/api/laps/aligned-telemetry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [], step: 1 }),
    });
    expect(malformed.status).toBe(400);

    const missing = await lapRoutes.request("/api/laps/aligned-telemetry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [999999], step: 1 }),
    });
    expect(missing.status).toBe(404);

  });

describe("POST /api/laps/:id/analyse", () => {
  test("the mounted lap router resolves Codex availability as an analysis route", async () => {
    const response = await lapRoutes.request("/api/laps/1/analyse/codex-availability");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ available: false });
  });

  test("requires a local opt-in, streams Codex evidence, and preserves the cached report on failed regeneration", async () => {
    const session = await insertSession("10", "20", "fm-2023");
    const lap = await insertLap(session, 1, 61, true, null, 0, null, null, null, null, null);
    const originalSettings = loadSettings();
    const cli = join(import.meta.dir, "../ai/providers/fixtures/codex-runtime-peer.ts");
    let scenario: string | null = "grounded-lap";
    let selections = 0;
    const routes = createAnalysisRoutes(() => {
      selections++;
      return scenario == null ? null : createCodexLapAnalysisAdapter([process.execPath, cli, scenario]);
    });
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0, fetch(request, listener) {
        beginRequestAuthorization(request, listener);
        return routes.fetch(request);
      },
    });
    const origin = server.url.origin;
    const path = origin + "/api/laps/" + lap + "/analyse";
    const post = (query: string, headers: Record<string, string> = {}) => fetch(path + query, { method: "POST", headers });
    try {
      saveSettings({ ...originalSettings, aiProvider: "", aiModel: "" });
      cacheSet(lap, [packet("fm-2023", { DistanceTraveled: 987654321, CurrentLap: 0, TimestampMS: 1000 })]);
      expect(await (await fetch(path + "/codex-availability")).json()).toEqual({ available: true });
      expect((await post("?provider=codex")).status).toBe(403);
      expect((await post("?provider=codex", { Origin: "https://example.invalid" })).status).toBe(403);
      expect((await post("?provider=codex", { Origin: origin, "x-forwarded-host": "example.invalid" })).status).toBe(403);
      expect(await (await post("?provider=codex&cacheOnly=true")).json()).toMatchObject({ cached: false });
      expect(selections).toBe(0);
      expect((await post("")).status).toBe(400);
      expect(selections).toBe(0);
      const codex = await post("?provider=codex", { Origin: origin });
      expect(codex.headers.get("content-type")).toContain("application/x-ndjson");
      expect(await codex.text()).toContain("Recorded 61 seconds with Codex");
      const saved = await (await post("?cacheOnly=true")).json() as { analysis: string };
      expect(saved).toMatchObject({ cached: true, usage: { model: "codex-cli:gpt-6-luna" } });
      expect(JSON.parse(saved.analysis).verdict).toBe("Recorded 61 seconds with Codex");
      expect(selections).toBe(1);
      scenario = "api-key";
      const signedOut = await (await post("?provider=codex", { Origin: origin })).text();
      expect(signedOut).toContain("codex login");
      expect(signedOut).not.toContain('"type":"result"');
      scenario = null;
      const unavailable = await post("?provider=codex", { Origin: origin });
      expect(unavailable.status).toBe(400);
      expect(await unavailable.text()).toContain("Install Codex CLI");
      expect(await (await post("?cacheOnly=true")).json()).toEqual(saved);
    } finally {
      server.stop(true);
      saveSettings(originalSettings);
      cacheDelete(lap);
      await deleteSession(session);
    }
  });
  test.each(["f1-2025", "fm-2023"] as const)("sends evidence without source rows and reuses the generated %s report", async game => {
    const session = await insertSession("10", "20", game);
    const id = await insertLap(session, 1, 61, true, null, 0, null, null, null, null, null);
    const original = loadSettings();
    const requests: string[] = [];
    const report = { verdict: "Recorded 61 seconds [lap]", pace: [], handling: [], corners: [], technique: [], setup: [] };
    const upstream = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        requests.push(await request.text());
        return Response.json({ id: "fixture", object: "chat.completion", created: 1, model: "fixture", choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(report) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
      },
    });
    try {
      saveSettings({ ...original, aiProvider: "openai-compatible", aiModel: "fixture", localEndpoint: `${upstream.url}v1` });
      cacheSet(id, [packet(game, { DistanceTraveled: 987654321, CurrentLap: 0, TimestampMS: 1000 })]);
      const generate = () => lapRoutes.request(`/api/laps/${id}/analyse`, { method: "POST" });
      const first = await (await generate()).text();
      expect(first).toContain("Recorded 61 seconds");
      expect(first).not.toContain("[lap]");
      expect(requests.some(text => text.includes("detectorStatus"))).toBe(true);
      for (const request of requests) expect(request).not.toMatch(/987654321|DistanceTraveled|TimestampMS|get_corner_metrics/);
      const count = requests.length;
      expect(await (await generate()).text()).toContain("Recorded 61 seconds");
      expect(requests).toHaveLength(count);
    } finally {
      upstream.stop(true);
      saveSettings(original);
      cacheDelete(id);
      await deleteSession(session);
    }
  });
  test("serves an outdated saved report to cache-only reads until a successful regeneration replaces it", async () => {
    const session = await insertSession("10", "20", "fm-2023");
    const id = await insertLap(session, 1, 61, true, null, 0, null, null, null, null, null);
    const original = loadSettings();
    let requests = 0;
    let failUpstream = false;
    let verdict = "Recorded 61 seconds originally [lap]";
    const upstream = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        await request.text();
        requests++;
        if (failUpstream) return Response.json({ error: { message: "fixture upstream rejected" } }, { status: 400 });
        const report = { verdict, pace: [], handling: [], corners: [], technique: [], setup: [] };
        return Response.json({ id: "fixture", object: "chat.completion", created: 1, model: "fixture", choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(report) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
      },
    });
    const post = (query = "") => lapRoutes.request(`/api/laps/${id}/analyse${query}`, { method: "POST" });
    const readCacheOnly = async () => (await post("?cacheOnly=true")).json() as Promise<{ analysis: string | null; cached: boolean; outdated?: boolean; usage?: { model: string } }>;
    const rewriteStored = async (rewrite: (report: Record<string, unknown>) => Record<string, unknown>) => {
      const row = await db.select({ analysis: lapAnalyses.analysis }).from(lapAnalyses).where(eq(lapAnalyses.lapId, id)).get();
      await db.update(lapAnalyses).set({ analysis: JSON.stringify(rewrite(JSON.parse(row!.analysis))) }).where(eq(lapAnalyses.lapId, id));
    };
    try {
      saveSettings({ ...original, aiProvider: "openai-compatible", aiModel: "fixture", localEndpoint: `${upstream.url}v1` });
      cacheSet(id, [packet("fm-2023", { DistanceTraveled: 100, CurrentLap: 0, TimestampMS: 1000 })]);
      expect(await (await post()).text()).toContain("Recorded 61 seconds originally");
      const generated = requests;
      expect(generated).toBeGreaterThan(0);

      await rewriteStored(report => ({ ...report, evidenceVersion: "0:older" }));
      const outdated = await readCacheOnly();
      expect(outdated).toMatchObject({ cached: true, outdated: true, usage: { model: "fixture" } });
      expect(JSON.parse(outdated.analysis!)).toMatchObject({ verdict: "Recorded 61 seconds originally", evidenceVersion: "0:older" });

      await rewriteStored(({ evidenceVersion: _version, ...report }) => report);
      expect(await readCacheOnly()).toMatchObject({ cached: true, outdated: true });
      expect(requests).toBe(generated);

      failUpstream = true;
      const failed = await (await post("?regenerate=true")).text();
      expect(failed).toContain("\"type\":\"error\"");
      const retained = await readCacheOnly();
      expect(retained).toMatchObject({ cached: true, outdated: true });
      expect(JSON.parse(retained.analysis!).verdict).toBe("Recorded 61 seconds originally");

      failUpstream = false;
      verdict = "Recorded 61 seconds again [lap]";
      const beforeReplace = requests;
      const replaced = await (await post()).text();
      expect(replaced).toContain("Recorded 61 seconds again");
      expect(replaced).not.toContain("outdated");
      expect(requests).toBe(beforeReplace + generated);
      const current = await readCacheOnly();
      expect(current.cached).toBe(true);
      expect(current).not.toHaveProperty("outdated");
      expect(JSON.parse(current.analysis!).verdict).toBe("Recorded 61 seconds again");

      const afterReplace = requests;
      expect(await (await post()).json()).not.toHaveProperty("outdated");
      expect(requests).toBe(afterReplace);

      await db.update(lapAnalyses).set({ analysis: "{not json" }).where(eq(lapAnalyses.lapId, id));
      expect(await readCacheOnly()).toMatchObject({ analysis: null, cached: false });
      expect(requests).toBe(afterReplace);
    } finally {
      upstream.stop(true);
      saveSettings(original);
      cacheDelete(id);
      await deleteSession(session);
    }
  });
  test("keeps missing-lap HTTP error before regenerate stream", async () => {
    const response = await lapRoutes.request(
      "/api/laps/999999/analyse?regenerate=true",
      { method: "POST" },
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Lap not found" });
  });
});

test.each(["acc", "ac-evo", "fm-2023", "f1-2025", "iracing", "lmu", "ams2"] as const)("%s alignment preserves completed references, valid selection and partial tails", async (gameId) => {
  const sessionId = await insertSession("10", "20", gameId);
  await updateSessionRawFile(sessionId, join(VIRTUAL_RAW_DIR, "alignment-capture.bin"), "test");
  const completed = await insertLap(sessionId, 1, 90, false, 12, 101, null, null, "track limits", null, null);
  const tail = await insertLap(sessionId, 2, 20, false, 1_012, 10, null, null, "incomplete", null, null);
  const valid = await insertLap(sessionId, 3, 89, true, 2_012, 101, null, null, null, null, null);
  const telemetry = Array.from({ length: 101 }, (_, index) => packet(gameId, {
    DistanceTraveled: index * 20, CurrentLap: index * 0.9, TimestampMS: index * 900,
    PositionX: 300 * Math.cos(index / 100 * 2 * Math.PI),
    PositionZ: 200 * Math.sin(index / 100 * 2 * Math.PI),
  }));
  cacheSet(completed, telemetry);
  cacheSet(valid, telemetry);
  cacheSet(tail, telemetry.slice(0, 10));
  const cachedIds = [completed, valid, tail];
  const request = async (ids: number[]) => {
    const response = await lapRoutes.request("/api/laps/aligned-telemetry", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, step: 1 }),
    });
    expect(response.status).toBe(200);
    const set = decodeAlignedLapSet(await response.json() as EncodedAlignedLapSet);
    expect(set.laps.map(lap => lap.lapId)).toEqual(ids);
    return set;
  };
  try {
    for (const ids of [[tail, completed], [completed, tail]]) {
      const set = await request(ids);
      expect(set.referenceLapId).toBe(completed);
      expect(set.nominalSpanMeters).toBe(2000);
    }
    const withValid = await request([tail, completed, valid]);
    expect(withValid.referenceLapId).toBe(valid);
    expect(withValid.nominalSpanMeters).toBe(2000);
    const tailOnly = await request([tail]);
    expect(tailOnly.referenceLapId).toBe(tail);
    expect(tailOnly.nominalSpanMeters).toBe(180);

    if (gameId === "ams2") {
      // PR #510's public metadata contract: retained invalid inlap/cooldown,
      // with zero indicating unavailable duration. No #510 implementation is used.
      const unavailable = await insertLap(sessionId, 4, 0, false, 3_012, 10, null, null, "incomplete", null, "in_lap");
      cacheSet(unavailable, telemetry.slice(0, 10).map(p => ({ ...p, CurrentLap: 66.82 })));
      cachedIds.push(unavailable);
      const mixed = await request([unavailable, completed]);
      expect(mixed.referenceLapId).toBe(completed);
      expect(mixed.nominalSpanMeters).toBe(2000);
      const alone = await request([unavailable]);
      expect(alone.referenceLapId).toBe(unavailable);
      expect(alone.nominalSpanMeters).toBe(180);
      expect(alone.laps[0]!.lapTime).toBe(0);
      expect(alone.laps[0]!.isValid).toBe(false);
      expect(alone.laps[0]!.positionX.length).toBeGreaterThan(1);
    }
  } finally {
    for (const id of cachedIds) cacheDelete(id);
    await deleteSession(sessionId);
  }
});

test("reversing the lap order cannot return or delete the forward comparison", async () => {
  const session = await insertSession("10", "20", "acc");
  try {
    const a = await insertLap(session, 1, 62, true, null, 0, null, null, null, null, null);
    const b = await insertLap(session, 2, 60, true, null, 0, null, null, null, null, null);
    const usage = { inputTokens: 0, outputTokens: 0, durationMs: 1, costUsd: 0, model: "fixture" };
    const url = (x: number, y: number) => `/api/laps/${x}/compare/${y}/inputs-analyse`;
    const cached = async (x: number, y: number) => (await lapRoutes.request(`${url(x, y)}?cacheOnly=true`, { method: "POST" })).json();
    await saveCompareAnalysis(a, b, "B faster", usage);
    expect(await cached(b, a)).toEqual({ analysis: null, cached: false });
    await saveCompareAnalysis(b, a, "A faster", usage);
    expect(await cached(b, a)).toMatchObject({ cached: true, analysis: "A faster" });
    expect((await lapRoutes.request(url(b, a), { method: "DELETE" })).ok).toBe(true);
    expect(await cached(a, b)).toMatchObject({ cached: true, analysis: "B faster" });
  } finally {
    await deleteSession(session);
  }
});
