import { beforeEach, describe, expect, test } from "bun:test";
import { reconcileStaleRaceResults } from "../src/lib/race-result-reconcile";
import { telemetryStore } from "../src/stores/telemetry";

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

describe("reconcileStaleRaceResults", () => {
  beforeEach(() => {
    telemetryStore.actions.setStaleRaceResults({ sessionCount: 1, currentVersion: "race-result-v5" });
    telemetryStore.actions.setRaceResultReprocessProgress(null);
    telemetryStore.actions.setRaceResultReprocessError(null);
  });

  test("clears prompt from the POST response when no WebSocket progress message arrives", async () => {
    await reconcileStaleRaceResults(1, () => json({ reprocessed: 1, results: [{ status: "enriched" }] }));
    const state = telemetryStore.get();
    expect(state.raceResultReprocessProgress).toBeNull();
    expect(state.staleRaceResults).toBeNull();
    expect(state.raceResultReprocessError).toBeNull();
  });

  test("keeps prompt and reports error when a session failed", async () => {
    await reconcileStaleRaceResults(2, () => json({ reprocessed: 1, results: [{ status: "enriched" }, { status: "error" }] }));
    const state = telemetryStore.get();
    expect(state.raceResultReprocessProgress).toBeNull();
    expect(state.staleRaceResults).not.toBeNull();
    expect(state.raceResultReprocessError).not.toBeNull();
  });

  test("keeps prompt and reports error on HTTP failure", async () => {
    await reconcileStaleRaceResults(1, () => json({}, 500));
    const state = telemetryStore.get();
    expect(state.raceResultReprocessProgress).toBeNull();
    expect(state.staleRaceResults).not.toBeNull();
    expect(state.raceResultReprocessError).toBe("Server returned 500");
  });
});
