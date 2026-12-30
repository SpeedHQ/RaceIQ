import { afterAll, beforeAll, expect, test } from "bun:test";
import { agentToolRegistry } from "@raceiq/assistant/mastra/tools/agent-tool-registry";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { prepareCapture } from "../../support/session-capture/prepared-captures";
import type { RecordedCapture } from "../../support/session-capture/record-capture";

let capture: RecordedCapture;
beforeAll(async () => {
  initGameAdapters({ gt7: true });
  initServerGameAdapters();
  capture = await prepareCapture("f1-2025-2026-04-22T11-42-43-029Z");
}, 90_000);
afterAll(() => capture.dispose());

interface Use { available: boolean; storeStartMJ: number; storeEndMJ: number; netUsedMJ: number; seconds: number; secondsByMode: Record<string, number> }
type Paired = Use & { reference: Use; targetMinusReference: { netUsedMJ: number } };

const chatTools = (gameId: string, lapIds: number[]) => {
  const requestContext = bindLapScope(undefined, lapIds, gameId);
  const tools = agentToolRegistry.compareChat((async () => []) as never, (async () => null) as never)({ requestContext }) as Record<string, { execute?: (input: unknown, context: unknown) => Promise<unknown> }>;
  return { tools, requestContext };
};

test("compare chat reads the battery use of two saved F1 laps", async () => {
  const [lapId, referenceLapId] = capture.laps.map((lap) => lap.lapId);
  const { tools, requestContext } = chatTools("f1-2025", [lapId!, referenceLapId!]);
  const range = { start: 0.5, end: 0.7 };
  const use = await tools.get_battery_use!.execute!({ lapId, referenceLapId, range }, { requestContext }) as Paired;
  for (const side of [use, use.reference]) {
    expect(side.available).toBe(true);
    expect(side.seconds).toBeGreaterThan(5);
    expect(side.netUsedMJ).toBeCloseTo(side.storeStartMJ - side.storeEndMJ, 1);
    expect(Object.keys(side.secondsByMode)).not.toContain("unknown");
  }
  expect(use.targetMinusReference.netUsedMJ).toBeCloseTo(use.netUsedMJ - use.reference.netUsedMJ, 5);

  const whole = await tools.get_battery_use!.execute!({ lapId }, { requestContext }) as Use;
  const stored = (await getLapById(lapId!))!.telemetry;
  expect(whole.storeStartMJ).toBeCloseTo(stored[0]!.f1!.ersStoreEnergy! / 1e6, 2);
  expect(whole.storeEndMJ).toBeCloseTo(stored.at(-1)!.f1!.ersStoreEnergy! / 1e6, 2);
});

test("other games are not offered the F1 battery lookup", () => {
  expect(chatTools("acc", [1]).tools.get_battery_use).toBeUndefined();
});
