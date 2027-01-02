import { expect, test } from "bun:test";
import { client } from "@raceiq/db";
import { createEngineerRecord } from "../../../src/runtime/race-engineer-record";

async function newSession(): Promise<number> {
  const result = await client.execute("INSERT INTO sessions(game_id, car_id, track_id) VALUES('ac-evo', 'car', 'track')");
  return Number(result.lastInsertRowid);
}

test("the record survives a restart and keeps sessions apart", async () => {
  const session = { sessionId: await newSession(), lap: 4 };
  const record = createEngineerRecord(() => session);
  record.add("driver-asked", "Gap ahead?");
  record.add("engineer-answered", "Two point one.");
  record.add("radio-said", "Yellow flag.");
  await record.read();

  expect(await createEngineerRecord(() => session).read()).toEqual([
    "Lap 4, 0 min ago. Driver asked: Gap ahead?",
    "Lap 4, 0 min ago. You answered: Two point one.",
    "Lap 4, 0 min ago. You said on the radio: Yellow flag.",
  ]);
  const other = { sessionId: await newSession(), lap: null };
  expect(await createEngineerRecord(() => other).read()).toEqual([]);
});

test("a long session keeps its newest lines", async () => {
  const session = { sessionId: await newSession(), lap: null };
  const record = createEngineerRecord(() => session);
  for (let index = 0; index < 40; index++) record.add("radio-said", `${index} ${"x".repeat(500)}`);
  const lines = await record.read();
  expect(lines.length).toBeLessThan(40);
  expect(lines.at(-1)).toContain("39 x");
});
