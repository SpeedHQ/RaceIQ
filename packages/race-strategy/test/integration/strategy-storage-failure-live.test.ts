import { expect, test } from "bun:test";
import { ingestNativeRun, type NativeRun } from "../e2e/native-source";
import { holdPosition, livePits, measuredLap, strategyApi, waitForCompletedLaps, withLiveMessages } from "../support/live-session";
import { eventually, withStrategyServer } from "../support/server";

const lapStart: Record<3 | 4 | 5, Omit<NativeRun, "laps" | "timestampMs">> = {
  3: { carId: 642, firstLap: 3, initialFuel: 0.86, initialWear: [0.116, 0.12, 0.112, 0.108] },
  4: { carId: 642, firstLap: 4, initialFuel: 0.84, initialWear: [0.124, 0.13, 0.118, 0.112] },
  5: { carId: 642, firstLap: 5, initialFuel: 0.82, initialWear: [0.132, 0.14, 0.124, 0.116] },
};

for (const table of ["strategy_lap_metrics", "strategy_source_admissions"] as const) {
  test(`a failed ${table} write keeps live frames flowing with the committed rate, reports the failure and recovers without duplicate laps`, () => withStrategyServer(async (runtime) => {
    const api = strategyApi(runtime);
    await withLiveMessages(runtime.apiURL, async (messages) => {
      const strategies = (from = 0) => livePits(messages.slice(from)).flatMap(({ strategy }) => strategy ? [strategy] : []);
      const committed = () => Math.max(-1, ...messages.flatMap(({ type, revision }) => type === "strategy-updated" && revision !== undefined ? [revision] : []));
      await ingestNativeRun({ carId: 642, laps: [measuredLap, measuredLap] }, runtime.udpPort);
      const session = await api.newestSession(642);
      await waitForCompletedLaps(api, session.id, 2);
      await eventually(committed, (revision) => expect(revision).toBe(2));
      await holdPosition({ ...lapStart[3], timestampMs: 121_125 }, runtime.udpPort, 1);
      const eligibleLaps = (await api.stints(session.id)).find(({ status }) => status === "active")!.fuel.eligibleLaps;
      await eventually(() => strategies().at(-1)?.fuel.eligibleLaps, (laps) => expect(laps).toBe(eligibleLaps));

      await runtime.setPersistenceFailure(true, table);
      const beforeFailure = messages.length;
      await ingestNativeRun({ ...lapStart[3], timestampMs: 121_250, laps: [measuredLap] }, runtime.udpPort);
      await holdPosition({ ...lapStart[4], timestampMs: 181_500 }, runtime.udpPort);
      await eventually(() => strategies().at(-1)?.persistence, (persistence) => expect(persistence).toBe("error"));
      expect(strategies(beforeFailure).length).toBeGreaterThan(10);
      expect(strategies().at(-1)!.fuel.eligibleLaps).toBe(eligibleLaps);
      expect(committed()).toBe(2);
      expect(await api.completedLaps(session.id)).toBe(2);

      await runtime.setPersistenceFailure(false);
      await ingestNativeRun({ ...lapStart[4], timestampMs: 184_500, laps: [measuredLap] }, runtime.udpPort);
      await holdPosition({ ...lapStart[5], timestampMs: 244_750 }, runtime.udpPort);
      await eventually(() => strategies().at(-1)?.persistence, (persistence) => expect(persistence).toBe("ok"));
      await waitForCompletedLaps(api, session.id, 4);
    });
  }), 60_000);
}
