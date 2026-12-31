import { expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { DashboardCaptureObservation } from "@raceiq/backend-core/session-capture/dashboard-observation";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

function observe(times: number[]) {
  const observation = new DashboardCaptureObservation("fm-2023", null);
  for (const time of times) observation.observe({ gameId: "fm-2023" } as TelemetryPacket, time);
  return observation.toFacts();
}

test("capture revision is deterministic and follows packet count and duration", () => {
  const facts = observe([1_000, 2_000, 3_500]);

  expect(facts.duration).toMatchObject({ status: "available", elapsedSeconds: 2.5 });
  expect(observe([1_000, 2_000, 3_500]).captureRevision).toBe(facts.captureRevision);
  expect(observe([1_000, 3_500]).captureRevision).not.toBe(facts.captureRevision);
  expect(observe([1_000, 2_000, 4_500]).captureRevision).not.toBe(facts.captureRevision);
});

test("a capture without packets or timing still has a revision", () => {
  const facts = observe([]);

  expect(facts.duration).toMatchObject({ status: "unavailable", elapsedSeconds: null });
  expect(facts.captureRevision.trim()).not.toBe("");
});
