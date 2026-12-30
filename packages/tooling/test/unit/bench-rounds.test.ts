import { expect, test } from "bun:test";
import { pairedReports, pipelineRounds, rounds } from "../../quality/bench-rounds";

test("every pair is base then current, although some rounds run current first", () => {
  expect(pairedReports(rounds, (round) => round.revision)).toEqual([
    "base-1", "current-1", "base-2", "current-2", "base-3", "current-3", "base-4", "current-4",
  ]);
  expect(pairedReports(pipelineRounds, (round) => round.revision)).toEqual(["base-1", "current-1", "base-2", "current-2"]);
});

test("both sides of a pair run their cases in the same order", () => {
  const orders = pairedReports(rounds, (round) => round.caseOrder);
  expect(orders.filter((_, index) => index % 2 === 0)).toEqual(orders.filter((_, index) => index % 2 === 1));
});
