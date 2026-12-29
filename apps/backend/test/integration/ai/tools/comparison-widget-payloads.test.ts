import { expect, test } from "bun:test";
import { RequestContext } from "@mastra/core/request-context";
import type { ToolExecutionContext } from "@mastra/core/tools";
import { getCompareAnalysisToolFor } from "@raceiq/assistant/mastra/tools/compare-analysis";
import { compareF1SetupToCatalogTool } from "@raceiq/assistant/mastra/tools/f1-setup-compare";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { insertLap, updateLapCarSetup } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { cacheDelete, cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { TOOL_WIDGET_SCHEMAS } from "@raceiq/shared/integrations/ai/tool-widgets";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

const scopedTo = (lapIds: number[]) => ({ requestContext: bindLapScope(new RequestContext(), lapIds, "f1-2025") }) as ToolExecutionContext;

test("the F1 community setup tool returns what its card draws, including brake bias", async () => {
  const session = await insertSession("1", "0", "f1-2025");
  const lapId = await insertLap(session, 1, 80, true, null, 0, null, null, null, null, null);
  cacheSet(lapId, [packet("f1-2025", { DistanceTraveled: 0 }), packet("f1-2025", { DistanceTraveled: 1000 })]);
  try {
    await updateLapCarSetup(lapId, { frontWing: 20, brakeBias: 70 });
    const catalog = TOOL_WIDGET_SCHEMAS.compare_f1_setup_to_catalog.parse(await compareF1SetupToCatalogTool.execute!({ lapId, limit: 2 }, scopedTo([lapId])));
    expect(catalog).toMatchObject({ lapId, trackName: "Melbourne Grand Prix Circuit", currentSetup: { frontWing: 20, frontBrakeBias: 70 } });
    expect(catalog.references.map(({ rank }) => rank)).toEqual([1, 2]);
    for (const { setup, delta } of catalog.references) expect(delta.frontBrakeBias).toBeCloseTo(setup.frontBrakeBias - 70, 3);
  } finally {
    cacheDelete(lapId);
    await deleteSession(session);
  }
});

test("the saved comparison tool returns the segment gaps its card draws", async () => {
  const inputs = { throttle: "Lap A lifts early.", brake: "Lap A brakes later.", steering: "Similar.", action: "Brake 5 m later.", severity: "minor" };
  const analysis = JSON.stringify({
    verdict: "Lap A is quicker through T2.", coaching: [], actions: [],
    segments: [{ name: "T1", deltaSeconds: 0.15, ...inputs }, { name: "T2", deltaSeconds: -0.4, ...inputs }, { name: "Main straight", ...inputs }],
  });
  const readAnalysis = (async () => ({ analysis, model: "fake" })) as unknown as Parameters<typeof getCompareAnalysisToolFor>[0];
  const result = TOOL_WIDGET_SCHEMAS.get_compare_analysis.parse(await getCompareAnalysisToolFor(readAnalysis).execute!({ lapAId: 11, lapBId: 12 }, scopedTo([11, 12])));
  expect(result).toEqual({ available: true, lapAId: 11, lapBId: 12, analysis: { segments: [{ name: "T1", deltaSeconds: 0.15 }, { name: "T2", deltaSeconds: -0.4 }, { name: "Main straight" }] } });
});
