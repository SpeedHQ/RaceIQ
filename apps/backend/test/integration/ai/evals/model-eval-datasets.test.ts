import { describe, expect, test } from "bun:test";
import { ACC_MODEL_EVAL_CONFIG, buildModelEvalDatasetDefinitions, loadParsedModelEvalFixture, syncModelEvalDataset } from "../../../../scripts/quality/model-eval-datasets";

describe("native model-eval datasets", () => {
  test("builds versioned analyst and comparison payloads", async () => {
    const fixture = await loadParsedModelEvalFixture(ACC_MODEL_EVAL_CONFIG);
    const [analyst, compare] = await buildModelEvalDatasetDefinitions(fixture);
    expect(analyst.id).toBe("raceiq-model-eval-lap-analyst");
    expect(compare.id).toBe("raceiq-model-eval-compare-engineer");
    expect(analyst.items).toHaveLength(3);
    expect(compare.items).toHaveLength(3);
    expect(analyst.items.map((item) => item.externalId)).toEqual([
      `${ACC_MODEL_EVAL_CONFIG.id}-lap-${ACC_MODEL_EVAL_CONFIG.analystLapNumber}-analyst-repeat-1`,
      `${ACC_MODEL_EVAL_CONFIG.id}-lap-${ACC_MODEL_EVAL_CONFIG.analystLapNumber}-analyst-repeat-2`,
      `${ACC_MODEL_EVAL_CONFIG.id}-lap-${ACC_MODEL_EVAL_CONFIG.analystLapNumber}-analyst-repeat-3`,
    ]);
    expect((compare.items[0].groundTruth as { fasterLap: string }).fasterLap).toBe("B");
    expect((compare.items[0].groundTruth as { lapIds: number[] }).lapIds.every((id) => id > 0)).toBe(true);
    expect(compare.items[0].toolMocks).toHaveLength(2);
    expect(analyst.scorerIds).toEqual([
      "output-shape",
      "corner-coverage",
      "numeric-grounding",
      "unit-consistency",
      "code-trajectory-scorer",
      "check-no-tool-errors",
    ]);
    expect(compare.scorerIds).toEqual([
      "compare-directionality",
      "unit-consistency",
      "code-trajectory-scorer",
      "check-no-tool-errors",
    ]);
  }, 300_000);

  test("syncs a payload that references the same array twice", async () => {
    const lapIds = [1, 2];
    const added: unknown[] = [];
    const dataset = {
      listItems: async () => ({ items: [], pagination: { hasMore: false } }),
      addItem: async (item: unknown) => { added.push(item); },
      listVersions: async () => ({ versions: [{ version: 4 }] }),
    };
    const mastra = {
      datasets: {
        list: async () => ({ datasets: [], pagination: { hasMore: false } }),
        create: async () => dataset,
      },
    };
    const item = { externalId: "shared-array", input: "prompt", groundTruth: { lapIds, truthLapIds: lapIds } };
    const synced = await syncModelEvalDataset(mastra as never, { id: "shared", name: "shared", targetId: "compare-engineer", scorerIds: [], items: [item] });
    expect(synced.version).toBe(4);
    expect(added).toEqual([item]);
  });
});
