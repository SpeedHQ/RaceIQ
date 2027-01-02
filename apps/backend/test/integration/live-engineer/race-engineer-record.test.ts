import { expect, test } from "bun:test";
import { client } from "@raceiq/db";
import { createEngineerRecord } from "../../../src/runtime/race-engineer-record";

async function newSession(): Promise<number> {
  const result = await client.execute("INSERT INTO sessions(game_id, car_id, track_id) VALUES('ac-evo', 'car', 'track')");
  return Number(result.lastInsertRowid);
}

test("the record survives a restart and keeps sessions apart", async () => {
  const session = { sessionId: await newSession() };
  const record = createEngineerRecord(() => session, async () => 4);
  record.add("driver-asked", "Gap ahead?");
  record.add("engineer-answered", "Two point one.");
  record.add("radio-said", "Yellow flag.");
  await record.read();

  expect(await createEngineerRecord(() => session, async () => 4).read()).toEqual([
    "Lap 4, 0 min ago. Driver asked: Gap ahead?",
    "Lap 4, 0 min ago. You answered: Two point one.",
    "Lap 4, 0 min ago. You said on the radio: Yellow flag.",
  ]);
  const other = { sessionId: await newSession() };
  expect(await createEngineerRecord(() => other, async () => 4).read()).toEqual([]);
});

test("a line is kept, in order, when its lap cannot be read", async () => {
  const session = { sessionId: await newSession() };
  const laps = [() => Promise.reject(new Error("worker exited")), async () => 2];
  const record = createEngineerRecord(() => session, () => laps.shift()!());
  record.add("driver-asked", "Gap ahead?");
  record.add("engineer-answered", "Two point one.");
  expect(await record.read()).toEqual(["0 min ago. Driver asked: Gap ahead?", "Lap 2, 0 min ago. You answered: Two point one."]);
});

test("a long session keeps its newest lines", async () => {
  const session = { sessionId: await newSession() };
  const record = createEngineerRecord(() => session, async () => null);
  for (let index = 0; index < 40; index++) record.add("radio-said", `${index} ${"x".repeat(500)}`);
  const lines = await record.read();
  expect(lines.length).toBeLessThan(40);
  expect(lines.at(-1)).toContain("39 x");
});
