import { describe, expect, test } from "bun:test";
import { modelEvalModelIds } from "../../../../scripts/quality/model-eval-config";

describe("model eval model selection", () => {
  test("does not add the correctness judge to the candidate list", () => {
    expect(modelEvalModelIds([], true, "google/gemma-4-12b-qat")).toEqual(["qwen/qwen3.5-9b"]);
  });
  test("removes a requested candidate that is also the enabled judge", () => {
    expect(modelEvalModelIds(["a/model", "google/gemma-4-12b-qat"], true, "google/gemma-4-12b-qat")).toEqual(["a/model"]);
    expect(modelEvalModelIds(["google/gemma-4-12b-qat"], false, "google/gemma-4-12b-qat")).toEqual(["google/gemma-4-12b-qat"]);
  });
  test("rejects a run whose only candidate is the judge", () => {
    expect(() => modelEvalModelIds(["google/gemma-4-12b-qat"], true, "google/gemma-4-12b-qat")).toThrow("candidate model other than the correctness judge");
  });
});
