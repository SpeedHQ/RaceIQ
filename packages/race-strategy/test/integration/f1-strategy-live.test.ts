import { expect, test } from "bun:test";
import type { LiveStrategy } from "@raceiq/shared/racing/live/strategy";
import { ingestF1Laps } from "@raceiq/e2e-support/server/f1-laps";
import { livePits, strategyApi, waitForCompletedLaps, withLiveMessages } from "../support/live-session";
import { eventually, withStrategyServer } from "../support/server";

test("F1 history rates give way to the current stint at three laps, fuel is stored but never limits a stop, and a compound change keeps both rates", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime, "f1-2025");
  await ingestF1Laps(runtime.udpPort, 3);
  const prior = await api.newestSession();
  await waitForCompletedLaps(api, prior.id, 3);
  const [history] = await api.stints(prior.id);
  expect(history!.fuelUnit).toBe("tankFraction");
  expect(history!.fuel.unit).toBe("tankFraction/lap");
  expect(history!.fuel.value).toBeCloseTo(0.024, 4);

  await withLiveMessages(runtime.apiURL, async (messages) => {
    const byRevision = () => new Map<number, LiveStrategy>(livePits(messages)
      .flatMap(({ strategy }) => strategy && strategy.sessionId !== prior.id ? [[strategy.revision, strategy] as const] : []));
    await ingestF1Laps(runtime.udpPort, 4, 461n, 1);
    await eventually(() => byRevision().has(3), (seen) => expect(seen).toBe(true));
    const observed = byRevision();
    expect(observed.get(0)!.fuel.source).toBeNull();
    for (const revision of [1, 2]) expect(observed.get(revision)!.tires.map(({ source }) => source)).toEqual(["history", "history", "history", "history"]);
    const current = observed.get(3)!;
    expect(current.fuel.source).toBe("current-stint");
    expect(current.fuel.value).toBeCloseTo(0.024, 4);
    for (const wheel of current.tires) {
      expect(wheel).toMatchObject({ source: "current-stint", provisional: false });
      expect(wheel.value).toBeCloseTo(0.01, 4);
    }
  });

  await ingestF1Laps(runtime.udpPort, 6, 462n, 0.8, 4);
  const { id } = await api.newestSession();
  await waitForCompletedLaps(api, id, 6);
  const measured = (await api.stints(id)).filter(({ tires }) => tires[0].value !== null);
  expect(new Set(measured.map(({ compounds }) => compounds[0])).size).toBe(2);
  for (const { tires } of measured) expect(tires[0].value).toBeCloseTo(0.008, 4);
  const estimates = await api.estimates(id);
  expect(estimates.some(({ fuel, sourceSnapshot }) => sourceSnapshot.fuelRemaining !== null && (fuel.value ?? 0) > 0)).toBe(true);
  expect(estimates.filter(({ limitedBy, fuelChangeSuggestion }) => limitedBy === "fuel" || fuelChangeSuggestion === "consider-refuel")).toEqual([]);
}), 60_000);
