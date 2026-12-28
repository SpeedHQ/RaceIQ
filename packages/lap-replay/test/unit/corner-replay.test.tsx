import { answerRequests, screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createSpectateController } from "../../ui/spectate-replay";
import { CornerButtons, cornerAction, isPlaying, markedStretches, openCompare, openReplay, replayStage, replayTime, slowerRival } from "../support/corner-replay";
import { lapMeta, recording } from "../support/workspace-session";

beforeEach(() => { answerRequests({}); });
afterEach(() => {
  mock.restore();
  localStorage.clear();
});

/** One 12-second lap at 50 m/s; Turn 2 runs from 300 m (6 s) to 450 m (9 s). */
function openLap() {
  const stage = replayStage();
  const page = openReplay({
    gameId: "fm-2023", lap: lapMeta(1), replay: recording(),
    ai: () => <><CornerButtons actions={[cornerAction(1, "solo"), cornerAction(2, "solo")]} /><div role="dialog" aria-label="Notes"><textarea aria-label="Note" /></div></>,
  });
  return { ...page, stage };
}
const link = (name: string) => screen.getByRole("button", { name });
const chartMarks = (side: "a" | "b") => document.querySelector(`[data-corner-bands-${side}]`)?.getAttribute(`data-corner-bands-${side}`) ?? null;

test("a corner link marks the corner on map and charts and plays it once, from entry to exit", async () => {
  const { user, stage } = openLap();
  await user.click(link("Show Turn 2 for solo"));
  expect(markedStretches("a")).toEqual([[0.5, 0.75]]);
  expect(chartMarks("a")).toMatch(/\d/);
  expect(isPlaying()).toBe(true);
  stage.run(1.2);
  expect(Math.abs(replayTime() - 6)).toBeLessThan(0.2);
  stage.run(2);
  expect(isPlaying()).toBe(true);
  stage.run(2);
  expect(isPlaying()).toBe(false);
  expect(replayTime()).toBeCloseTo(9, 1);
  await user.click(link("Show Turn 1 for solo"));
  expect(markedStretches("a")).toEqual([[0, 0.25]]);
  expect(isPlaying()).toBe(true);
});

test("Shift repeats the corner until Escape ends it and removes the marks", async () => {
  const { user, stage } = openLap();
  await user.keyboard("{Shift>}");
  await user.click(link("Show Turn 2 for solo"));
  await user.keyboard("{/Shift}");
  stage.run(6);
  expect(isPlaying()).toBe(true);
  expect(replayTime()).toBeGreaterThanOrEqual(6);
  expect(replayTime()).toBeLessThan(9);
  await user.keyboard("{Escape}");
  expect(markedStretches("a")).toEqual([]);
  expect(chartMarks("a")).toBeNull();
  stage.run(4);
  expect(replayTime()).toBeGreaterThan(9);
});

test("the keyboard opens a corner link without starting or stopping the replay", async () => {
  const { user, stage } = openLap();
  link("Show Turn 2 for solo").focus();
  await user.keyboard("{Enter}");
  expect(markedStretches("a")).toEqual([[0.5, 0.75]]);
  stage.run(2.2);
  expect(replayTime()).toBeGreaterThan(6.5);
  await user.keyboard(" ");
  stage.run(1.2);
  expect(isPlaying()).toBe(true);
  expect(Math.abs(replayTime() - 6)).toBeLessThan(0.2);
  await user.keyboard("{Shift>} {/Shift}");
  stage.run(6);
  expect(isPlaying()).toBe(true);
});

test("Space on an empty surface plays and pauses", async () => {
  const { user } = openLap();
  await user.keyboard(" ");
  expect(isPlaying()).toBe(true);
  await user.keyboard(" ");
  expect(isPlaying()).toBe(false);
});

test("Escape inside a dialog belongs to the dialog", async () => {
  const { user } = openLap();
  await user.click(link("Show Turn 2 for solo"));
  await user.click(screen.getByRole("textbox", { name: "Note" }));
  await user.keyboard("{Escape}");
  expect(markedStretches("a")).toEqual([[0.5, 0.75]]);
});

test("in a comparison a corner link marks lap A, lap B, or both at their own times", async () => {
  replayStage();
  const pair = slowerRival();
  const { user } = openCompare(pair, createSpectateController(pair.a, pair.b));
  await user.click(screen.getByRole("button", { name: "Overview" }));

  await user.click(link("Show Turn 2 for A"));
  expect([markedStretches("a"), markedStretches("b")]).toEqual([[[0.5, 0.75]], []]);
  expect([chartMarks("a"), chartMarks("b")]).toEqual([expect.stringMatching(/\d/), null]);

  await user.click(link("Show Turn 2 for linked"));
  expect([markedStretches("a"), markedStretches("b")]).toEqual([[[0.5, 0.75]], [[0.5, 0.75]]]);
  expect(chartMarks("b")).toMatch(/\d/);
  expect(chartMarks("b")).not.toBe(chartMarks("a"));

  await user.click(link("Show Turn 2 for B"));
  expect([markedStretches("a"), markedStretches("b")]).toEqual([[], [[0.5, 0.75]]]);
  expect(chartMarks("a")).toBeNull();

  await user.keyboard("{Escape}");
  expect([markedStretches("a"), markedStretches("b")]).toEqual([[], []]);
  expect(chartMarks("b")).toBeNull();
});
