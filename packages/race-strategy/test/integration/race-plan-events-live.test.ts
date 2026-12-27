import { expect, test } from "bun:test";
import { z } from "zod";
import { RacePlanSchema } from "@raceiq/shared/racing/strategy/race-plan";
import { RaceStrategySnapshotSchema } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { ingestAccRace } from "../e2e/acc-source";
import { liveMonacoPlan } from "../support/live-plan";
import { strategyApi, waitForCompletedLaps, withLiveMessages, type LiveMessage } from "../support/live-session";
import { eventually, withStrategyServer } from "../support/server";

const eventList = z.array(z.object({ id: z.string(), type: z.string(), payload: z.unknown() }));
const order = ["pit-stop", "off-plan", "replacement-plan-created", "drive-through"];
const snapshots = (messages: readonly LiveMessage[]) => messages.flatMap(({ type, snapshot }) => type === "race-strategy-snapshot" ? [RaceStrategySnapshotSchema.parse(snapshot)] : []);

test("every client, also one that joins late, receives the replacement plan, and the race events keep their order over a restart", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime, "acc");
  const plan = RacePlanSchema.parse(await api.read("/api/race-plans", { method: "POST", json: liveMonacoPlan }));
  await api.read("/api/race-plans/active", { method: "PUT", json: { gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, planId: plan.id } });

  await withLiveMessages(runtime.apiURL, async (first) => {
    const replaced = (messages: readonly LiveMessage[]) => snapshots(messages).some(({ execution }) => execution?.replacement != null);
    const race = ingestAccRace(runtime.udpPort, 10, [
      { completedLaps: 5, kind: "service", addFuel: 30 },
      { completedLaps: 8, kind: "drive-through", penaltySeconds: 5 },
    ]);
    await eventually(() => replaced(first), (seen) => expect(seen).toBe(true));
    await race;
    await waitForCompletedLaps(api, (await api.newestSession()).id, 9);
    await withLiveMessages(runtime.apiURL, async (late) => {
      await eventually(() => replaced(late), (seen) => expect(seen).toBe(true), 5_000);
    });
    const revisions = snapshots(first).map(({ revision }) => revision);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
  });

  const { id } = await api.newestSession();
  const events = async () => eventList.parse(await api.read(`/api/events?sessionId=${id}&source=race-strategy`));
  const listed = async () => (await events()).filter(({ type }) => order.includes(type));
  await eventually(listed, (rows) => expect(rows.map(({ type }) => type)).toEqual(order));
  const stored = await listed();
  const ids = stored.map((event) => Number(event.id));
  expect(ids).toEqual([...ids].sort((a, b) => a - b));

  await runtime.restart();
  expect(await listed()).toEqual(stored);
  const all = await events();
  expect(new Set(all.map((event) => event.id)).size).toBe(all.length);
}), 60_000);
