import { expect, test } from "bun:test";
import { RaceStrategySnapshotSchema } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { ingestAcEvoTimedRace } from "../support/ac-evo-source";
import { strategyApi } from "../support/live-session";
import { eventually, withStrategyServer } from "../support/server";

test("a timed AC Evo race gets an automatic plan with a time length", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime, "ac-evo");
  await ingestAcEvoTimedRace(runtime.udpPort, 2, 20 * 60);
  const { id } = await api.newestSession();
  const snapshot = async () => RaceStrategySnapshotSchema.parse(await api.read(`/api/race-strategy/snapshot?sessionId=${id}`));
  await eventually(async () => (await snapshot()).plan?.raceLength?.mode, (mode) => expect(mode).toBe("time"));
  const { plan, autoPlan } = await snapshot();
  expect(plan?.origin).toBe("auto");
  expect(autoPlan?.state).toBe("provisional");
}), 60_000);
