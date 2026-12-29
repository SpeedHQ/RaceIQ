import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { lapWorkerJobs } from "../../server/lap-worker-jobs";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { testServerAdapters } from "../support/server-games";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getGame } from "@raceiq/shared/games/registry";
import { analyseSemanticIds } from "@raceiq/shared/games/metric-contracts";
import { deleteSession, insertSession, saveSessionSuspensionIdle } from "@raceiq/backend-core/db/session-queries";
import { cacheDelete, cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { replayRoutes, semanticReplayIds } from "../../server";
import type { SemanticLapTelemetry } from "@raceiq/lap-replay-contracts";
import { decodeSemanticLapTelemetry, SEMANTIC_REPLAY_MEDIA_TYPE } from "@raceiq/lap-replay-contracts";
import { prepareSpectateLap } from "../../ui/spectate-replay";
import type { KunosExtendedData } from "@raceiq/shared/telemetry/kunos";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { ROOT_DIR } from "@raceiq/runtime-config/paths";
import { deleteTune, insertTune } from "@raceiq/db/tune-queries";
import { createExperiment } from "@raceiq/db/experiment-queries";
import { createExperimentVersion } from "@raceiq/db/experiment-version-queries";
import { importLapsToExperiment } from "@raceiq/backend-core/db/experiment-lap-queries";
initGameAdapters();
testServerAdapters.forEach(registerServerGame);
beforeAll(() => runWorkerJobsInline(lapWorkerJobs));
afterAll(() => runWorkerJobsInline(null));
test("semantic replay requests F1 Analyse dependencies", () => {
  const ids = semanticReplayIds("f1-2025");
  expect(ids).toEqual(expect.arrayContaining(analyseSemanticIds(getGame("f1-2025"))));
  expect(ids).toContain("suspension.suspension-travel-m");
  expect(ids).toContain("motion.position-y");
  expect(ids).not.toContain("tires.wheel-in-puddle-depth");
});

describe("GET /api/laps/:id/semantic-telemetry", () => {
  test("replays a saved F1 flashback lap through the finish on the final driving line", async () => {
    const sessionId = await insertSession("0", "0", "f1-2025");
    const lapId = await insertLap(sessionId, 3, 71.598, false, null, 0, null, null, "rewind", null, null);
    cacheSet(lapId, [
      [0, 10],
      [15, 20],
      [18, 30],
      [25.860, 40],
      [15.656, 50],
      [18, 60],
      [71.598, 70],
    ].map(([time, speed]) => packet("f1-2025", {
      LapNumber: 3, CurrentLap: time, TimestampMS: Math.round(time * 1000), Speed: speed, PositionY: speed / 10 - 4,
    })));
    try {
      for (const accept of ["application/json", SEMANTIC_REPLAY_MEDIA_TYPE]) {
        const response = await replayRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, {
          headers: { "X-Game-Id": "f1-2025", Accept: accept },
        });
        expect(response.status).toBe(200);
        const body = decodeSemanticLapTelemetry(await response.json());
        const replay = prepareSpectateLap(body);
        expect(replay.duration).toBeCloseTo(71.598, 3);
        expect(replay.samples.map(({ values }) => values["motion.speed"])).toEqual([10, 20, 50, 60, 70]);
        expect(replay.samples.map(({ values }) => values["motion.position-y"])).toEqual([-3, -2, 1, 2, 3]);
      }
    } finally {
      cacheDelete(lapId);
      await deleteSession(sessionId);
    }
  });

  test("returns full F1 Analyse replay with adapter channels", async () => {
    const sessionId = await insertSession("0", "0", "f1-2025");
    const lapId = await insertLap(sessionId, 1, 80.9, true, null, 0, null, null, null, null, null);
    cacheSet(lapId, [
      packet("f1-2025", { TimestampMS: 1_000, Speed: 10 }),
      packet("f1-2025", { TimestampMS: 1_017, Speed: 20 }),
    ]);
    try {
      const response = await replayRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, {
        headers: { "X-Game-Id": "f1-2025" },
      });

      expect(response.status, await response.clone().text()).toBe(200);
      const body = await response.json() as {
        lapId: number;
        requestedSemanticIds: readonly string[];
        envelopes: { sequence: number; values: { semanticId: string }[] }[];
        parseError: string | null;
      };
      expect(body.lapId).toBe(lapId);
      expect(body.parseError).toBeNull();
      expect(body.requestedSemanticIds).toEqual(semanticReplayIds("f1-2025"));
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
  test("AC Evo replay carries bumpstops from the lap's linked setup, else its experiment version", async () => {
    const setupPath = join(ROOT_DIR, "packages/test-fixtures/artifacts/carsetup/Tourist.carsetup");
    const tuneId = await insertTune({ gameId: "ac-evo", name: "Tourist", author: "test", carId: "0", category: "custom", description: "",
      settings: JSON.stringify({ carSetupBase64: readFileSync(setupPath).toString("base64") }) });
    const forzaTuneId = await insertTune({ gameId: "fm-2023", name: "Other game", author: "test", carId: "0", category: "custom", description: "", settings: "{}" });
    const experimentId = await createExperiment({ gameId: "ac-evo", name: "Bumpstops" });
    const versionId = await createExperimentVersion({ experimentId, version: 1, label: "v1", setupPath });
    const sessionId = await insertSession("0", "0", "ac-evo");
    const tuned = await insertLap(sessionId, 1, 80.9, true, null, 0, null, tuneId, null, null, null);
    const versioned = await insertLap(sessionId, 2, 80.9, true, null, 0, null, forzaTuneId, null, null, null);
    await importLapsToExperiment(experimentId, [versioned], versionId);
    for (const lapId of [tuned, versioned]) cacheSet(lapId, [packet("ac-evo", { TimestampMS: 0 }), packet("ac-evo", { TimestampMS: 20 })]);
    try {
      const stops = async (lapId: number) => {
        const response = await replayRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, { headers: { "X-Game-Id": "ac-evo" } });
        expect(response.status).toBe(200);
        const { suspensionStops } = await response.json() as SemanticLapTelemetry;
        return suspensionStops && { source: suspensionStops.source, mm: suspensionStops.bumpstopM.map(value => Math.round(value * 1000)) };
      };
      // Tourist.carsetup: no front bumpstop range, 10 mm rear.
      expect(await stops(tuned)).toEqual({ source: "lap-setup", mm: [0, 0, 10, 10] });
      // Another game's tune is not an EVO setup; the version's file applies instead.
      expect(await stops(versioned)).toEqual({ source: "experiment-setup", mm: [0, 0, 10, 10] });
    } finally {
      for (const lapId of [tuned, versioned]) cacheDelete(lapId);
      await deleteSession(sessionId);
      await deleteTune(tuneId);
      await deleteTune(forzaTuneId);
    }
  });

  test("AC Evo replay carries the session's parked suspension height, else the lap's own, else null", async () => {
    const sessionId = await insertSession("0", "0", "ac-evo");
    const lap = (lapNumber: number) => insertLap(sessionId, lapNumber, 80.9, true, null, 0, null, null, null, null, null);
    const [parked, driven] = [await lap(1), await lap(2)];
    const packets = (Speed: number) => Array.from({ length: 120 }, (_, index) => packet("ac-evo", {
      TimestampMS: index * 20, CurrentLap: index * 0.02, Speed,
      SuspensionTravelMFL: -0.034, SuspensionTravelMFR: -0.039, SuspensionTravelMRL: -0.02, SuspensionTravelMRR: -0.016,
      NormSuspensionTravelFL: 0.16, NormSuspensionTravelFR: 0.11, NormSuspensionTravelRL: 0.3, NormSuspensionTravelRR: 0.34,
    }));
    cacheSet(parked, packets(0));
    cacheSet(driven, packets(40));
    const idle = async (lapId: number) => {
      const replies = await Promise.all(["application/json", SEMANTIC_REPLAY_MEDIA_TYPE].map(async (Accept) => {
        const response = await replayRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, { headers: { "X-Game-Id": "ac-evo", Accept } });
        expect(response.status).toBe(200);
        return (await response.json() as SemanticLapTelemetry).suspensionIdle;
      }));
      expect(replies[0]).toEqual(replies[1]);
      return replies[0];
    };
    try {
      expect(await idle(parked)).toEqual({ travelM: [-0.034, -0.039, -0.02, -0.016], norm: [0.16, 0.11, 0.3, 0.34] });
      expect(await idle(driven)).toBeNull();
      const stored = { travelM: [-0.01, -0.01, 0, 0.001], norm: [0.4, 0.4, 0.5, 0.51] } satisfies SuspensionIdle;
      await saveSessionSuspensionIdle(sessionId, stored);
      expect(await idle(parked)).toEqual(stored);
      expect(await idle(driven)).toEqual(stored);
    } finally {
      for (const lapId of [parked, driven]) cacheDelete(lapId);
      await deleteSession(sessionId);
    }
  });

  test.each([true, false])("preserves AC Evo native elevation and TC intervention=%s evidence", async (active) => {
    const sessionId = await insertSession("0", "0", "ac-evo");
    const lapId = await insertLap(sessionId, 1, 80.9, true, null, 0, null, null, null, null, null);
    cacheSet(lapId, Array.from({ length: 32 }, (_, index) => packet("ac-evo", {
      TimestampMS: index * 20,
      CurrentRaceTime: index * 0.02,
      PositionY: 145.5,
      acc: { tcIntervention: active && index < 4 ? 1 : 0, absIntervention: 0 } as KunosExtendedData,
    })));
    try {
      const response = await replayRoutes.request(`/api/laps/${lapId}/semantic-telemetry`, { headers: { "X-Game-Id": "ac-evo" } });
      expect(response.status).toBe(200);
      const body = await response.json() as SemanticLapTelemetry;
      expect(body.requestedSemanticIds).toContain("motion.position-y");
      expect(body.envelopes[0]?.values).toContainEqual(expect.objectContaining({
        semanticId: "motion.position-y", value: 145.5, unit: "m", state: "ok",
      }));
      const tc = body.insights.find((insight) => insight.id === "driving-traction-control-activation");
      if (active) {
        expect(tc?.evidenceSource).toBe("native");
        expect(tc?.label).toBe("Traction Control Activation");
        expect(tc?.detail).toContain("0.08s active");
      } else {
        expect(tc).toBeUndefined();
        expect(body.detectorCoverage.find((detector) => detector.id === "driving-traction-control-activation")?.status).toBe("checked");
      }
    } finally {
      cacheDelete(lapId);
      await deleteSession(sessionId);
    }
  });
});
