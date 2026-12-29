import { expect, test } from "bun:test";
import { advanceDistance } from "../../ui/hooks/useOverlayData";

test("accumulates distance across frames, lap resets, repeats, and sessions", () => {
  let state: ReturnType<typeof advanceDistance> = { sessionIdentity: "", identity: "" };
  const step = (distance: number | undefined, session: string, frame: string) => {
    state = advanceDistance(state, distance, session, frame);
    return state.total;
  };
  expect(step(100, "a", "1")).toBeUndefined();
  expect(step(130, "a", "2")).toBe(30);
  const settled = state;
  expect(advanceDistance(settled, 130, "a", "2")).toBe(settled);
  expect(advanceDistance(settled, undefined, "a", "3")).toBe(settled);
  expect(advanceDistance(settled, Number.NaN, "a", "3")).toBe(settled);
  expect(step(5, "a", "3")).toBe(35);
  expect(step(50, "b", "1")).toBeUndefined();
  expect(step(60, "b", "2")).toBe(10);
  const rejected = advanceDistance(state, -1, "c", "1");
  expect(advanceDistance(rejected, -1, "c", "1")).toBe(rejected);
});
