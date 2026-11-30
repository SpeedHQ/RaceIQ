import { expect, test } from "bun:test";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { cornerCoachingStep, getCornerCoachingTool, selectCornerActionTool, setCornerCoachingReader } from "@raceiq/assistant/mastra/tools/corner-coaching";

test("a recommendation must match both IDs from the current lookup, including a measured no-change result", async () => {
  const requestContext = bindLapScope(undefined, [12]);
  const brake = { evidenceId: "corner:12:0.2:brake:9", actionId: "brake.later", metres: 20 };
  const fastest = { evidenceId: "corner:12:0.7:brake:solo", actionId: null, targetRank: "fastest" };
  setCornerCoachingReader(requestContext, async () => ({ available: true, targetLap: 2, kind: "brake", corners: [brake, fastest] }));
  const select = selectCornerActionTool.execute!;
  await getCornerCoachingTool.execute!({ kind: "brake" }, { requestContext });
  expect(cornerCoachingStep(requestContext, 1)?.activeTools).toEqual(["select_corner_action"]);
  for (const invalid of [{ ...brake, actionId: "brake.earlier" }, { ...brake, evidenceId: "invented" }, { ...fastest, actionId: brake.actionId }]) {
    await expect(select({ evidenceId: invalid.evidenceId, actionId: invalid.actionId }, { requestContext })).rejects.toThrow("No matching action");
  }
  await expect(select({ evidenceId: brake.evidenceId, actionId: brake.actionId }, { requestContext: bindLapScope(undefined, [12]) })).rejects.toThrow("No matching action");
  expect(await select({ evidenceId: brake.evidenceId, actionId: brake.actionId }, { requestContext })).toEqual(brake);
  expect(cornerCoachingStep(requestContext, 2)?.toolChoice).toBe("none");
  expect(await select({ evidenceId: fastest.evidenceId, actionId: null }, { requestContext })).toEqual(fastest);
});
