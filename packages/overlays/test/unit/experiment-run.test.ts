import { describe, expect, test } from "bun:test";
import { INTERACTIVE_OVERLAY_WIDGETS, OVERLAY_WIDGET_SIZES } from "../../contracts/layout";
import { ENDED_RUN_VISIBLE_MS, SAMPLE_EXPERIMENT_RUN, experimentRunComplete, experimentRunNeedsAction, experimentRunVisibleMs } from "../../ui/lib/experiment-run";
import { isWidgetAvailableForGame } from "../../contracts/overlay-widget-availability";

const run = SAMPLE_EXPERIMENT_RUN;
const endedAt = "2026-12-23T10:00:00.000Z";
const ended = { ...run, state: "ended" as const, endedAt };

describe("experiment widget", () => {
  test("is a clickable 420x210 widget for AC Evo only", () => {
    expect(OVERLAY_WIDGET_SIZES.experiment).toEqual({ width: 420, height: 210 });
    expect(INTERACTIVE_OVERLAY_WIDGETS).toContain("experiment");
    expect(isWidgetAvailableForGame("experiment", "ac-evo")).toBe(true);
    expect(isWidgetAvailableForGame("experiment", "acc")).toBe(false);
  });

  test("shows an open AC Evo run and an ended one for 30 seconds", () => {
    const now = Date.parse(endedAt);
    expect(experimentRunVisibleMs(null, now)).toBe(0);
    expect(experimentRunVisibleMs({ ...run, gameId: "acc" }, now)).toBe(0);
    expect(experimentRunVisibleMs(run, now)).toBe(Number.POSITIVE_INFINITY);
    expect(experimentRunVisibleMs(ended, now + 1_000)).toBe(ENDED_RUN_VISIBLE_MS - 1_000);
    expect(experimentRunVisibleMs(ended, now + ENDED_RUN_VISIBLE_MS)).toBe(0);
  });

  test("asks for action only when waiting or paused", () => {
    expect(experimentRunNeedsAction({ ...run, state: "waiting-setup" })).toBe(true);
    expect(experimentRunNeedsAction({ ...run, state: "paused" })).toBe(true);
    expect(experimentRunNeedsAction(run)).toBe(false);
    expect(experimentRunNeedsAction(ended)).toBe(false);
  });

  test("is complete once a recording run reaches its target", () => {
    expect(experimentRunComplete(run)).toBe(false);
    expect(experimentRunComplete({ ...run, cleanLaps: run.targetLaps })).toBe(true);
  });
});
