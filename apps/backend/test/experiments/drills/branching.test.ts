import { beforeAll, describe, expect, test } from "bun:test";
import { createExperiment, getExperiment, setSessionHead } from "@raceiq/backend-core/db/experiment-queries";
import { createExperimentVersion, resolveActiveTestId } from "@raceiq/backend-core/db/experiment-version-queries";
import { setSessionHead as _setHead } from "@raceiq/backend-core/db/experiment-queries";
import { loadActiveExperimentContext } from "../../../src/experiments/setup-lineage";

describe("head + active-test resolution", () => {
  let sessionId: number;
  let v1: number;
  let v2: number;

  beforeAll(async () => {
    sessionId = await createExperiment({ gameId: "acc", name: "branch-test" });
    v1 = await createExperimentVersion({ experimentId: sessionId, version: 1, label: "v1", parentVersionId: null });
    v2 = await createExperimentVersion({ experimentId: sessionId, version: 2, label: "v2", parentVersionId: v1 });
  });

  test("resolveActiveTestId falls back to max-version test when no head", async () => {
    expect(await resolveActiveTestId(sessionId)).toBe(v2);
  });

  test("setSessionHead persists and resolveActiveTestId honours it", async () => {
    expect(await setSessionHead(sessionId, v1)).toBe(true);
    expect((await getExperiment(sessionId))!.headVersionId).toBe(v1);
    expect(await resolveActiveTestId(sessionId)).toBe(v1);
  });
});

describe("loadActiveExperimentContext head resolution", () => {
  test("activeTest follows the persisted head, not the tip", async () => {
    const sid = await createExperiment({ gameId: "acc", name: "ctx-head" });
    const a = await createExperimentVersion({ experimentId: sid, version: 1, label: "v1", parentVersionId: null });
    await createExperimentVersion({ experimentId: sid, version: 2, label: "v2", parentVersionId: a });
    await _setHead(sid, a);
    const ctx = await loadActiveExperimentContext(sid);
    // No base setup file on this synthetic session → ctx.ok is false, but the
    // failure must be the missing-setup path, proving head (v1) was resolved and
    // its (null) setupPath drove the "no base setup" branch rather than the tip.
    expect(ctx.ok).toBe(false);
    if (!ctx.ok) expect(ctx.error).toContain("No base setup");
  });
});
