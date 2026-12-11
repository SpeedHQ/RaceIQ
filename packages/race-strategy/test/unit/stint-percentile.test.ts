import { describe, expect, test } from "bun:test";
import { nearestRankPercentile } from "../../ui/StintDumbbellChart";

describe("nearestRankPercentile", () => {
  test("p95 of three samples is the highest, not the median", () => {
    const values = [1.03, 0.81, 0.83];
    expect(nearestRankPercentile(values, 0.5)).toBe(0.83);
    expect(nearestRankPercentile(values, 0.95)).toBe(1.03);
  });

  test("single value is every percentile", () => {
    expect(nearestRankPercentile([0.9], 0.5)).toBe(0.9);
    expect(nearestRankPercentile([0.9], 0.95)).toBe(0.9);
  });

  test("empty input has no percentile", () => {
    expect(nearestRankPercentile([], 0.5)).toBeNull();
  });
});
