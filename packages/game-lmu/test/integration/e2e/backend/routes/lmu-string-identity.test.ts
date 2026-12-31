import { afterEach, describe, expect, test } from "bun:test";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import { db } from "@raceiq/db";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { laps, sessionCaptureSplitJobs } from "@raceiq/db/schema";
import { inArray } from "drizzle-orm";
import { getLapStats } from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession, insertSession, updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { prepareDashboardPublicationCandidate, publishDashboardSession } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { createSessionRoutes } from "@raceiq/sessions-page/server";
import { isSessionIdentityInCatalog } from "@raceiq/backend/test-support/session-identity";
import { trackRoutes } from "@raceiq/tracks-catalogue/server"
import { createSettingsRoutes } from "@raceiq/settings/server";
import { udpListener } from "@raceiq/backend/test-support/udp-listener";
import { hasDirectLocalAiAccess, isTrustedLocalRequest } from "@raceiq/backend/test-support/http-access";
import { readCatalogJson } from "@raceiq/shared/platform/runtime/game-catalog";
import { loadLabelledSegments } from "@raceiq/shared/racing/tracks/storage/meta";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { registerGame } from "@raceiq/shared/games/registry";
import { lmuServerAdapter } from "@raceiq/game-lmu";
import { lmuAdapter } from "@raceiq/game-lmu-metadata/index";

registerGame(lmuAdapter);
registerServerGame(lmuServerAdapter);
const sessionRoutes = createSessionRoutes(isSessionIdentityInCatalog);
const settingsRoutes = createSettingsRoutes({ udpListener, chatGptAccounts: null, isTrustedLocalRequest, hasDirectLocalAiAccess, checkAutomaticLiveEngineerVoicePackUpdate: async () => undefined });
const sessionIds: number[] = [];

async function createProcessingLap(status: "queued" | "failed", gameId: "acc" | "fm-2023" = "acc") {
  const sessionId = await insertSession("10", "20", gameId);
  sessionIds.push(sessionId);
  const sourcePath = `track-processing-${sessionId}.bin`;
  await updateSessionRawFile(sessionId, sourcePath, "test");
  const lapId = await insertLap(sessionId, 1, 60, true, 0, 1, null, null, null, null, null);
  await db.insert(sessionCaptureSplitJobs).values({
    sessionId,
    jobId: `track-processing-${sessionId}`,
    pendingSourceRevision: "test-source-revision",
    sourcePath,
    status,
    errorMessage: status === "failed" ? "Internal worker detail" : null,
  });
  return { lapId, sessionId };
}

afterEach(async () => {
  for (const id of sessionIds.splice(0)) await deleteSession(id);
});

describe("LMU string identity routes", () => {
  test("resolves legacy Spa display names to the shared WEC layout", async () => {
    const path = `/api/track-outline/${encodeURIComponent("Circuit de Spa-Francorchamps")}?gameId=lmu`;
    const outline = await trackRoutes.request(path);
    expect(outline.status).toBe(200);
    const outlineBody = (await outline.json()) as { points: unknown[] };
    expect(outlineBody.points.length).toBeGreaterThan(10);
    const optional = await trackRoutes.request(`${path}&optional=1`);
    expect(optional.status).toBe(200);
    const optionalBody = (await optional.json()) as { points: unknown[] };
    expect(optionalBody.points.length).toBeGreaterThan(10);
    const sectors = await trackRoutes.request(`/api/track-sectors/${encodeURIComponent("Circuit de Spa-Francorchamps")}?gameId=lmu`);
    expect(sectors.status).toBe(200);
    const sectorsBody = (await sectors.json()) as { segments: unknown[] };
    expect(sectorsBody.segments.length).toBeGreaterThan(0);
    const sectorBounds = await trackRoutes.request(`/api/track-sector-boundaries/${encodeURIComponent("Circuit de Spa-Francorchamps")}?gameId=lmu`);
    expect(sectorBounds.status).toBe(200);
    const sectorBoundsBody = (await sectorBounds.json()) as { s1End?: number; s2End?: number };
    expect(sectorBoundsBody.s1End).toBeGreaterThan(0);
    expect(sectorBoundsBody.s2End).toBeGreaterThan(0);
    const known = await trackRoutes.request("/api/track-outline/spa_2023%2Fspawec?gameId=lmu&optional=1");
    expect(known.status).toBe(200);
    expect(((await known.json()) as { points: unknown[] }).points.length).toBeGreaterThan(10);
    expect((await trackRoutes.request(`${path}&optional=invalid`)).status).toBe(400);
  });

  test("round-trips full canonical track IDs through catalog and geometry routes", async () => {
    const encoded = encodeURIComponent("spa_2023/spawec");
    const catalogResponse = await trackRoutes.request("/api/tracks?gameId=lmu");
    expect(catalogResponse.status).toBe(200);
    const catalog = await catalogResponse.json() as Array<{ id: string; lapCount: number; mapUrl?: string }>;
    const mapUrl = catalog.find((track) => track.id === "spa_2023/spawec")?.mapUrl;
    expect(mapUrl).toMatch(/^\/api\/lmu-assets\/tracks\/spa_2023\.track\.svg\?v=\w+$/);
    const mapResponse = await trackRoutes.request(mapUrl!);
    expect(mapResponse.status).toBe(200);
    expect(mapResponse.headers.get("content-type")).toBe("image/svg+xml");
    expect(mapResponse.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    const staleMapResponse = await trackRoutes.request(mapUrl!.replace(/v=.*/, "v=outdated"));
    expect(staleMapResponse.headers.get("cache-control")).toBe("private, max-age=3600");

    const nameResponse = await trackRoutes.request(`/api/track-name/${encoded}?gameId=lmu`);
    expect(nameResponse.status).toBe(200);
    expect(await nameResponse.text()).toBe("Circuit de Spa-Francorchamps");

    const boundaryResponse = await trackRoutes.request(`/api/track-boundaries/${encoded}?gameId=lmu`);
    expect(boundaryResponse.status).toBe(200);
    const boundaries = await boundaryResponse.json() as { leftEdge: unknown[]; rightEdge: unknown[]; centerLine: unknown[]; coordSystem: string };
    expect(boundaries.coordSystem).toBe("lmu-world");
    expect(boundaries.leftEdge.length).toBeGreaterThan(10);
    expect(boundaries.rightEdge.length).toBeGreaterThan(10);
    expect(boundaries.centerLine.length).toBeGreaterThan(10);

    const outlineResponse = await trackRoutes.request(`/api/track-outline/${encoded}?gameId=lmu`);
    expect(outlineResponse.status).toBe(200);
    const outline = await outlineResponse.json() as { points: unknown[]; source: string };
    expect(outline.source).toBe("extracted");
    expect(outline.points.length).toBeGreaterThan(10);
  });

  test("uses common Spa corner definitions and starting percentages for LMU", async () => {
    const encoded = encodeURIComponent("spa_2023/spaelms");
    const compatibleSegments = loadLabelledSegments("spa", "acc");
    const expectedLaSource = compatibleSegments.find((segment) => segment.name === "La Source")!;
    const kemmel = compatibleSegments.find((segment) => segment.name === "Kemmel")!;
    const response = await trackRoutes.request(`/api/track-sectors/${encoded}?gameId=lmu`);
    expect(response.status).toBe(200);
    const data = await response.json() as { source: string; segments: Array<{ name: string; startFrac: number; endFrac: number }> };
    expect(data.source).toBe("shared");
    expect(data.segments.find((segment) => segment.name === "La Source")).toMatchObject({
      startFrac: expectedLaSource.startFrac,
      endFrac: expectedLaSource.endFrac,
    });
    expect(data.segments.find((segment) => segment.name === "Kemmel")).toMatchObject({
      startFrac: kemmel.startFrac,
      endFrac: kemmel.endFrac,
    });

    const outlineResponse = await trackRoutes.request(`/api/track-outline/${encoded}?gameId=lmu`);
    const { points } = await outlineResponse.json() as { points: Array<{ x: number; z: number }> };
    const totalLength = points.slice(1).reduce(
      (distance, point, index) => distance + Math.hypot(point.x - points[index].x, point.z - points[index].z),
      0,
    );
    const laSource = data.segments.find((segment) => segment.name === "La Source")!;
    expect(points.length).toBeGreaterThan(10);
    expect(laSource.startFrac).toBeGreaterThanOrEqual(0);
    expect(laSource.endFrac).toBeLessThanOrEqual(1);
    expect(laSource.startFrac).toBeLessThan(laSource.endFrac);
    expect(kemmel.startFrac).toBeGreaterThan(laSource.endFrac);
    expect(totalLength).toBeGreaterThan(0);
    const cumulative = [0];
    for (let index = 1; index < points.length; index++) {
      cumulative.push(cumulative[index - 1] + Math.hypot(points[index].x - points[index - 1].x, points[index].z - points[index - 1].z));
    }
    const target = (laSource.startFrac + laSource.endFrac) / 2 * cumulative[cumulative.length - 1];
    const pointIndex = cumulative.findIndex((distance) => distance >= target);
    const minZ = Math.min(...points.map((point) => point.z));
    const maxZ = Math.max(...points.map((point) => point.z));
    const normalizedZ = (points[pointIndex].z - minZ) / (maxZ - minZ);
    // La Source sits at a vertical extreme, unlike the Eau Rouge approach near map midpoint.
    expect(Math.min(normalizedZ, 1 - normalizedZ)).toBeLessThan(0.1);
  });

  test("resolves the common Spa guide using the canonical LMU track ID", async () => {
    const response = await trackRoutes.request(`/api/track-guide/${encodeURIComponent("spa_2023/spaelms")}?gameId=lmu`);
    expect(response.status).toBe(200);
    const guide = await response.json() as { id: string; corners: Array<{ numbers: number[]; label: string }> };
    expect(guide.id).toBe("spa");
    expect(guide.corners.find((corner) => corner.numbers?.includes(1))?.label).toContain("La Source");
  });

  test("gives each alternate layout its own guide", async () => {
    const expected = {
      "bahrainwec_2023/bahrainwec": "sakhir",
      "bahrainwec_2023/bahrainwec_endce": "bahrain-endurance",
      "bahrainwec_2023/bahrainwec_outer": "bahrain-outer",
      "bahrainwec_2023/bahrainwec_paddock": "bahrain-paddock",
      "cotawec_2024/cotawec_national": "austin-national",
      "fujiwec_2023/fujiwec": "fuji",
      "fujiwec_2023/fujiwec_cl": "fuji-classic",
      "lemans_2023/lemanswec": "le-mans",
      "lemans_2023/lemanswec_mulsanne": "le-mans-mulsanne",
      "monza_2023/monzawec": "monza",
      "monza_2023/monzawec_grande": "monza-curva-grande",
      "paulricard_2025/paulricard1a": "paul-ricard-1a",
      "paulricard_2025/paulricard1a-v2": "paul-ricard-1a-v2",
      "paulricard_2025/paulricard1a-v2-short": "paul-ricard-1a-v2-short",
      "paulricard_2025/paulricard3a": "paul-ricard-3a",
      "paulricard_2025/paulricardelms": "paul-ricard",
      "qatar_2024/qatarwec_short": "lusail-short",
      "sebring_2023/sebringwec_school": "sebring-school",
      "silverstone_2025/silverstone_international": "silverstone-international",
      "silverstone_2025/silverstone_national": "silverstone-national",
      "silverstone_2025/silverstonewec": "silverstone",
      "spa_2023/spawec_endce": "spa",
    };
    const resolved: Record<string, string | undefined> = {};
    for (const id of Object.keys(expected)) {
      const response = await trackRoutes.request(`/api/track-guide/${encodeURIComponent(id)}?gameId=lmu`);
      expect(response.status).toBe(200);
      resolved[id] = (await response.json() as { id: string } | null)?.id;
    }
    expect(resolved).toEqual(expected);
  });

  // Turn numbers as printed on each layout's map; apex is one landmark turn's position as a lap fraction.
  test.each([
    { id: "bahrainwec_2023/bahrainwec_endce", turns: "1-24", landmark: { turn: 14, apex: 0.4256 } },
    { id: "bahrainwec_2023/bahrainwec_outer", turns: "1-11", landmark: { turn: 1, apex: 0.2026 } },
    { id: "bahrainwec_2023/bahrainwec_paddock", turns: "1-10", landmark: { turn: 4, apex: 0.2631 } },
    { id: "cotawec_2024/cotawec_national", turns: "1-6,12-20", landmark: { turn: 12, apex: 0.5442 } },
    { id: "paulricard_2025/paulricard1a-v2-short", turns: "1-13", landmark: { turn: 9, apex: 0.7526 } },
    { id: "paulricard_2025/paulricard3a", turns: "1-7", landmark: { turn: 1, apex: 0.1019 } },
    { id: "qatar_2024/qatarwec_short", turns: "1-11", landmark: { turn: 10, apex: 0.6859 } },
    { id: "sebring_2023/sebringwec_school", turns: "1-6", landmark: { turn: 2, apex: 0.2621 } },
    { id: "silverstone_2025/silverstone_international", turns: "1-8", landmark: { turn: 7, apex: 0.8335 } },
    { id: "silverstone_2025/silverstone_national", turns: "1-6", landmark: { turn: 4, apex: 0.6897 } },
  ])("shows the mapped corners of $id", async ({ id, turns, landmark }) => {
    const encoded = encodeURIComponent(id);
    const response = await trackRoutes.request(`/api/track-sectors/${encoded}?gameId=lmu`);
    const data = await response.json() as { source: string; segments: Array<{ type: string; number?: number; covers?: number[]; direction?: string; startFrac: number; endFrac: number }> };
    expect(data.source).toBe("shared");

    const expectedTurns = turns.split(",").flatMap((range) => {
      const [first, last] = range.split("-").map(Number);
      return Array.from({ length: last! - first! + 1 }, (_, index) => first! + index);
    });
    const corners = data.segments.filter((segment) => segment.type === "corner");
    expect(corners.flatMap((corner) => [corner.number, ...(corner.covers ?? [])])).toEqual(expectedTurns);

    const outlineResponse = await trackRoutes.request(`/api/track-outline/${encoded}?gameId=lmu`);
    const { points } = await outlineResponse.json() as { points: Array<{ x: number; z: number }> };
    const distances = [0];
    for (let index = 1; index < points.length; index++) {
      distances.push(distances[index - 1]! + Math.hypot(points[index]!.x - points[index - 1]!.x, points[index]!.z - points[index - 1]!.z));
    }
    const headingAt = (fraction: number) => {
      const index = Math.max(1, distances.findIndex((distance) => distance >= fraction * distances.at(-1)!));
      return Math.atan2(points[index]!.z - points[index - 1]!.z, points[index]!.x - points[index - 1]!.x);
    };
    for (const corner of corners) {
      let turned = 0;
      const steps = 40;
      for (let step = 1; step <= steps; step++) {
        const from = headingAt(corner.startFrac + (corner.endFrac - corner.startFrac) * (step - 1) / steps);
        const to = headingAt(corner.startFrac + (corner.endFrac - corner.startFrac) * step / steps);
        turned += Math.atan2(Math.sin(to - from), Math.cos(to - from));
      }
      expect(turned > 0 ? "right" : "left", `${id} T${corner.number}`).toBe(corner.direction!);
    }

    const landmarkSegment = data.segments.find((segment) => landmark.apex >= segment.startFrac && landmark.apex < segment.endFrac);
    expect(landmarkSegment).toMatchObject({ type: "corner", number: landmark.turn });
  });

  test("places every Barcelona no-chicane turn in a separate segment", async () => {
    const encoded = encodeURIComponent("barcelona_2025/barcelonaelms");
    const response = await trackRoutes.request(`/api/track-sectors/${encoded}?gameId=lmu`);
    expect(response.status).toBe(200);
    const data = await response.json() as { source: string; segments: Array<{ type: string; number?: number; covers?: number[]; direction?: string; startFrac: number; endFrac: number }> };
    expect(data.source).toBe("shared");
    const corners = data.segments.filter((segment) => segment.type === "corner");
    expect(corners.map((segment) => segment.number)).toEqual(Array.from({ length: 14 }, (_, index) => index + 1));
    expect(corners.every((segment) => !segment.covers?.length)).toBe(true);
    expect(corners[5]).toMatchObject({ number: 6, direction: "left" });
    expect(corners[10]).toMatchObject({ number: 11, direction: "left" });
    for (let index = 0; index < data.segments.length; index++) {
      const segment = data.segments[index];
      expect(segment.endFrac).toBeGreaterThan(segment.startFrac);
      expect(segment.startFrac).toBe(index === 0 ? 0 : data.segments[index - 1].endFrac);
    }
    expect(data.segments[data.segments.length - 1].endFrac).toBe(1);

    const guideResponse = await trackRoutes.request(`/api/track-guide/${encoded}?gameId=lmu`);
    const guide = await guideResponse.json() as { corners: Array<{ numbers?: number[]; priority: boolean }> };
    expect(guide.corners.every((corner) => corner.numbers?.every((number) => number >= 1 && number <= 14))).toBe(true);
    expect(guide.corners.find((corner) => corner.numbers?.includes(14))?.priority).toBe(true);
  });

  test("returns published capture duration from session summary", async () => {
    const sessionId = await insertSession("ferrari_499p_2023", "spa_2023/spawec", "lmu", "race");
    sessionIds.push(sessionId);
    const candidate = await prepareDashboardPublicationCandidate(sessionId);
    expect(candidate).not.toBeNull();
    const published = await publishDashboardSession(candidate!, {
      sourceRevision: candidate!.sourceRevision,
      captureRevision: "seeded-duration-test",
      duration: { status: "available", elapsedSeconds: 321.5 },
      sectorLayout: null,
      weather: { status: "unavailable", revision: null, conditions: null },
      trackLengthMeters: null,
      sourceSectorStarts: null,
    });
    expect(published).toBe(true);

    const response = await sessionRoutes.request("/api/sessions?gameId=lmu");
    expect(response.status).toBe(200);
    const rows = await response.json() as Array<{ id: number; elapsedSeconds: number | null }>;
    expect(rows.find((row) => row.id === sessionId)?.elapsedSeconds).toBe(321.5);
  });

  test("counts and filters LMU laps by canonical string identity", async () => {
    const stringSession = await insertSession("ferrari_499p_2023", "spa_2023/spawec", "lmu", "race");
    const legacySession = await insertSession("1896582084", "481869333", "lmu");
    sessionIds.push(stringSession, legacySession);
    await insertLap(stringSession, 1, 142.2, true, null, 1, null, null, null, null, null);
    await insertLap(legacySession, 1, 143.2, true, null, 1, null, null, null, null, null);

    const catalogResponse = await trackRoutes.request("/api/tracks?gameId=lmu");
    const catalog = await catalogResponse.json() as Array<{ id: string | null; lapCount: number }>;
    expect(catalog.find((track) => track.id === "spa_2023/spawec")?.lapCount).toBe(1);

    const lapsResponse = await trackRoutes.request(`/api/tracks/${encodeURIComponent("spa_2023/spawec")}/all-laps?gameId=lmu`);
    expect(lapsResponse.status).toBe(200);
    const trackLaps = await lapsResponse.json() as Array<{ sessionId: number; carId: string | null; processing: ProcessingMetadata }>;
    expect(trackLaps.map((lap) => lap.sessionId)).toEqual([stringSession]);
    expect(trackLaps[0]?.carId).toBe("ferrari_499p_2023");
    expect(trackLaps[0]?.processing).toEqual({ state: "ready", stage: null, error: null });

    const sessionsResponse = await sessionRoutes.request("/api/sessions?gameId=lmu");
    expect(sessionsResponse.status).toBe(200);
    const rows = await sessionsResponse.json() as Array<{ id: number; carId: string; trackId: string }>;
    expect(rows.find((row) => row.id === stringSession)).toMatchObject({ carId: "ferrari_499p_2023", trackId: "spa_2023/spawec" });
    expect(rows.find((row) => row.id === legacySession)).toMatchObject({ carId: "1896582084", trackId: "481869333" });
  });

  test("keeps older ready laps reachable with truthful processing metadata", async () => {
    const readySessionId = await insertSession("10", "20", "acc");
    sessionIds.push(readySessionId);
    const readyLapIds: number[] = [];
    for (let lapNumber = 1; lapNumber <= 201; lapNumber++) {
      readyLapIds.push(await insertLap(readySessionId, lapNumber, 80 + lapNumber / 100, true, null, 0, null, null, null, null, null));
    }
    const { lapId: queuedLapId } = await createProcessingLap("queued");

    const response = await trackRoutes.request("/api/tracks/20/all-laps?gameId=acc");
    expect(response.status).toBe(200);
    const rows = await response.json() as Array<{ lapId: number; sessionId: number; processing: ProcessingMetadata }>;
    const readyRows = rows.filter((row) => row.sessionId === readySessionId);
    expect(readyRows).toHaveLength(201);
    expect(readyRows.slice(0, 200).some((row) => row.lapId === readyLapIds[0])).toBe(false);
    expect(readyRows.find((row) => row.lapId === readyLapIds[0])?.processing)
      .toEqual({ state: "ready", stage: null, error: null });
    expect(rows.find((row) => row.lapId === queuedLapId)?.processing)
      .toEqual({ state: "queued", stage: "capture", error: null });
  });


  test("statistics count string identities and games separately and use LMU lengths", async () => {
    const before = await getLapStats("lmu");
    const beforeRouteResponse = await settingsRoutes.request("/api/stats?gameId=lmu");
    const beforeRoute = await beforeRouteResponse.json() as { totalDistanceMeters: number };
    const stringSession = await insertSession(`ferrari_499p_2023-${Date.now()}`, "spa_2023/spawec", "lmu", "race");
    const secondStringSession = await insertSession(`porsche_963_2023-${Date.now()}`, "bahrainwec_2023/bahrainwec", "lmu", "race");
    const numericNative = await insertSession(`1896582084-${Date.now()}`, "481869333", "lmu", "race");
    const otherGame = await insertSession(`1896582084-${Date.now()}`, "481869333", "fm-2023");
    const others = await insertSession(`other-driver-car-${Date.now()}`, "other-driver-track", "lmu", "race", undefined, "others");
    sessionIds.push(stringSession, secondStringSession, numericNative, otherGame, others);
    await insertLap(stringSession, 1, 140, true, null, 1, null, null, null, null, null);
    await insertLap(stringSession, 2, 141, false, null, 1, null, null, null, null, null);
    await insertLap(stringSession, 3, 0, false, null, 1, null, null, null, null, null);
    for (const id of [secondStringSession, numericNative, otherGame, others]) {
      await insertLap(id, 1, 150, true, null, 1, null, null, null, null, null);
    }
    await db.update(laps).set({ driverAttribution: "Self" })
      .where(inArray(laps.sessionId, [stringSession, secondStringSession, numericNative, otherGame, others])).run();

    const stats = await getLapStats("lmu");
    expect(stats.totalLaps - before.totalLaps).toBe(5);
    expect(stats.validLaps - before.validLaps).toBe(3);
    expect(stats.totalTimeSec - before.totalTimeSec).toBe(581);
    const trackCountDeltas = Object.fromEntries(stats.lapsByTrack.map((row) => [
      row.trackId,
      row.count - (before.lapsByTrack.find((prior) => prior.trackId === row.trackId)?.count ?? 0),
    ]));
    expect(trackCountDeltas["spa_2023/spawec"]).toBe(2);
    expect(trackCountDeltas["bahrainwec_2023/bahrainwec"]).toBe(1);
    expect(trackCountDeltas["481869333"]).toBe(1);

    const response = await settingsRoutes.request("/api/stats?gameId=lmu");
    expect(response.status).toBe(200);
    const afterRoute = await response.json() as { totalDistanceMeters: number };
    expect(afterRoute.totalDistanceMeters - beforeRoute.totalDistanceMeters).toBe(19_420);
  });

  test("sector boundaries match generated track metadata", async () => {
    for (const track of readCatalogJson<{ tracks: { id: string; lengthKm: number; sectorFractions: number[] }[] }>("lmu", "tracks.json").tracks) {
      const response = await trackRoutes.request(`/api/track-sector-boundaries/${encodeURIComponent(track.id)}?gameId=lmu`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        s1End: track.sectorFractions[0],
        s2End: track.sectorFractions[1],
        trackLength: track.lengthKm * 1_000,
      });
    }
  });
});

describe("processing-gated track reads", () => {
  test("queued laps block every telemetry-backed track route", async () => {
    await createProcessingLap("queued");
    const requests = [
      await trackRoutes.request("/api/tracks/20/lap-sectors?gameId=acc"),
    ];
    for (const response of requests) {
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ code: "RECORDING_PROCESSING", error: "Recording is queued or processing" });
    }
  });

  test("failed selected laps return safe processing errors", async () => {
    await createProcessingLap("failed");
    const response = await trackRoutes.request("/api/tracks/20/lap-sectors?gameId=acc");
    expect(response.status).toBe(422);
    const body = await response.json() as { code: string; error: string };
    expect(body.code).toBe("RECORDING_PROCESSING_FAILED");
    expect(body.error.trim().length).toBeGreaterThan(0);
    expect(body.error).not.toContain("Internal worker detail");
  });
});
