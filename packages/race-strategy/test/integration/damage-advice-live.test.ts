import { expect, test } from "bun:test";
import { z } from "zod";
import { RacePlanSchema } from "@raceiq/shared/racing/strategy/race-plan";
import { RaceStrategySnapshotSchema } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { ingestAccRace } from "../e2e/acc-source";
import { ingestFmFrames, liveMonacoPlan } from "../support/live-plan";
import { measuredLap, strategyApi } from "../support/live-session";
import { eventually, withStrategyServer } from "../support/server";

const snapshotOf = async (api: ReturnType<typeof strategyApi>, id: number) => RaceStrategySnapshotSchema.parse(await api.read(`/api/race-strategy/snapshot?sessionId=${id}`));

test("ACC wing damage is measured against the saved repair time and advises a repair at the next stop; Forza reports no damage", () => withStrategyServer(async (runtime) => {
  const acc = strategyApi(runtime, "acc");
  const plan = RacePlanSchema.parse(await acc.read("/api/race-plans", { method: "POST", json: liveMonacoPlan }));
  await acc.read("/api/race-plans/active", { method: "PUT", json: { gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, planId: plan.id } });
  await acc.read("/api/settings", { method: "PUT", json: { pitRepairSeconds: 10 } });
  const race = ingestAccRace(runtime.udpPort, 10, [], { afterLap: 4, extraLapMs: 8_000 });
  const { id } = await acc.newestSession();
  await eventually(async () => (await snapshotOf(acc, id)).damage?.advice, (advice) => expect(advice).toBe("repair-at-next-stop"));
  const { damage } = await snapshotOf(acc, id);
  expect(damage).toMatchObject({ status: "measured", repairSeconds: 10, repairSource: "settings", advice: "repair-at-next-stop" });
  expect(damage!.costToFlagSeconds).toBeGreaterThan(10);
  await race;
  const events = z.array(z.object({ type: z.string() })).parse(await acc.read(`/api/events?sessionId=${id}&source=race-strategy`));
  expect(events.map(({ type }) => type)).toEqual(expect.arrayContaining(["damage-detected", "damage-measured", "repair-advice"]));

  const forza = strategyApi(runtime);
  await ingestFmFrames(runtime.udpPort, { carId: 7_641, trackId: 7, pi: 800, laps: [measuredLap, measuredLap] }, 0);
  expect((await snapshotOf(forza, (await forza.newestSession()).id)).damage).toBeNull();
}), 60_000);
