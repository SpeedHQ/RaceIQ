import { expect, test } from "bun:test";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { cornerCoachingStep, getCornerCoachingTool, selectCornerActionTool, setCornerCoachingReader } from "@raceiq/assistant/mastra/tools/corner-coaching";

test("a recommendation must match both IDs from the current lookup, including a measured no-change result", async () => {
  const requestContext = bindLapScope(undefined, [12]);
  const brake = { evidenceId: "corner:12:0.2:brake:9", actionId: "brake.later", metres: 20 };
  const fastest = { evidenceId: "corner:12:0.7:brake:solo", actionId: null, targetRank: "fastest" };
  setCornerCoachingReader(requestContext, async (_, kind) => ({ available: true, targetLap: 2, kind, corners: kind === "brake" ? [brake, fastest] : [{ evidenceId: "line-only", actionId: null }] }));
  const select = selectCornerActionTool.execute!;
  const results = await getCornerCoachingTool.execute!({ kinds: ["brake", "line"] }, { requestContext });
  expect(results).toEqual([
    { available: true, targetLap: 2, kind: "brake", corners: [brake, fastest] },
    { available: true, targetLap: 2, kind: "line", corners: [{ evidenceId: "line-only", actionId: null }] },
  ]);
  const tools = ["get_corner_coaching", "select_corner_action", "record_drill", "get_lap_window"];
  expect(cornerCoachingStep(requestContext, 1, tools)?.activeTools).toEqual(["select_corner_action"]);
  const brakeAction = { evidenceId: brake.evidenceId, actionId: brake.actionId };
  const lineAction = { evidenceId: "line-only", actionId: null };
  for (const invalid of [{ ...brake, actionId: "brake.earlier" }, { ...brake, evidenceId: "invented" }, { ...fastest, actionId: brake.actionId }]) {
    await expect(select({ actions: [brakeAction, { evidenceId: invalid.evidenceId, actionId: invalid.actionId }] }, { requestContext })).rejects.toThrow("No matching action");
  }
  expect(cornerCoachingStep(requestContext, 1, tools)?.activeTools).toEqual(["select_corner_action"]);
  await expect(select({ actions: [brakeAction] }, { requestContext: bindLapScope(undefined, [12]) })).rejects.toThrow("No matching action");
  expect(await select({ actions: [lineAction, brakeAction] }, { requestContext })).toEqual([lineAction, brake]);
  expect(cornerCoachingStep(requestContext, 2, tools)).toEqual({ toolChoice: "auto", activeTools: ["record_drill", "get_lap_window"] });
  expect(await select({ actions: [{ evidenceId: fastest.evidenceId, actionId: null }] }, { requestContext })).toEqual([fastest]);
});
