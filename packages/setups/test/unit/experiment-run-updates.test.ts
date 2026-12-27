import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "bun:test";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { applyExperimentRun, experimentRunKey } from "../../ui/queries/experiments";

const run = (id: number, revision: number, cleanLaps: number) => ({ id, revision, cleanLaps, experimentId: 2 }) as ExperimentRunView;

test("an experiment run only moves forward, whatever order its updates arrive in", () => {
  const queryClient = new QueryClient();
  const lapsAfter = (update: ExperimentRunView) => {
    applyExperimentRun(queryClient, update);
    return queryClient.getQueryData<ExperimentRunView>(experimentRunKey)!.cleanLaps;
  };
  expect(lapsAfter(run(7, 5, 2))).toBe(2);
  expect(lapsAfter(run(7, 4, 1))).toBe(2);
  expect(lapsAfter(run(7, 6, 3))).toBe(3);
  expect(lapsAfter(run(7, 5, 1))).toBe(3);
  expect(lapsAfter(run(6, 9, 4))).toBe(3);
  expect(lapsAfter(run(8, 1, 0))).toBe(0);
});
