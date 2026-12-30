import { act, answerRequests, renderHook, screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { encodeAlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/codec";
import type { CornerTarget, LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { SessionCoachingRoute } from "../../ui/session-routes";
import { LanePlotContext, type LanePlot } from "../../ui/review/track-focus/lane-plot";
import { useAlignedTelemetryZoom } from "../../ui/review/track-focus/useAlignedTelemetryZoom";
import { alignedLaps, lapMeta, openReview, sessionRoutes } from "../support/review-page";

/** uPlot needs a canvas, which the simulated page lacks. This one keeps the chart's options, so a test can move its cursor. */
class ChartDouble {
  static drawn: ChartDouble[] = [];
  over = document.createElement("div");
  cursor = { left: -10 };
  constructor(readonly options: { hooks: { setCursor: ((plot: ChartDouble) => void)[] } }) { ChartDouble.drawn.push(this); }
  posToVal = (left: number) => left / 100;
  valToPos = (value: number) => value * 100;
  setCursor() {}
  setData() {}
  redraw() {}
  setSize() {}
  destroy() {}
  hover(left: number) {
    this.over.matches = () => true;
    this.cursor.left = left;
    for (const hook of this.options.hooks.setCursor) hook(this);
  }
}
const CoachingWithDouble = () => <LanePlotContext value={ChartDouble as unknown as LanePlot}><SessionCoachingRoute /></LanePlotContext>;

afterEach(() => { mock.restore(); });

const corner = (index: number, brakeAt: number): CornerTarget =>
  ({ index, segmentKey: null, brakeAt, apexAt: brakeAt + 10, fullThrottleAt: brakeAt + 20, entrySpeed: 50, apexSpeed: 30, apexLateral: 15, entryBraking: 15 });
const corners = [corner(1, 10), corner(2, 60)];
const steps = Array.from({ length: 11 }, (_, index) => index);
const line: Extract<PersonalRacingLine, { status: "ready" }>["line"] = {
  points: steps.map((step) => [step * 10, step]), distance: steps.map((step) => step * 10), speed: steps.map(() => 40), phase: steps.map(() => "corner"), length: 100,
};
const personal: PersonalRacingLine = {
  status: "ready", line, corners, envelope: { binWidth: 5, bins: [], topSpeed: 60 },
  generator: { limits: [], margin: 1, spacing: 1, frames: { used: 1, offTrack: 0 } }, predictedLapTime: 88,
  basis: { lapIds: [101], lapSetHash: "hash", algorithmVersion: 1, computedAt: "2026-12-01T12:00:00Z" },
};
const comparison: LapRacingLineComparison = {
  status: "ready", basisLapSetHash: "hash", offset: { median: 0.5, p95: 1 }, distance: line.distance, excursions: [],
  corners: corners.map(({ index, brakeAt }) => ({ index, brakeAt: brakeAt - 5, apexSpeed: 28, fullThrottleAt: brakeAt + 25, brakeDelta: -5, apexSpeedDelta: -2, fullThrottleDelta: 5, timeDelta: 0.1, wheelsOut: 0 })),
};

const laps = [lapMeta(101, { lapTime: 93 }), lapMeta(102, { lapTime: 91 }), lapMeta(103, { lapTime: 92 })];

const openCoaching = (compared: LapRacingLineComparison = comparison, extra: Record<string, object> = {}) => {
  answerRequests(sessionRoutes(laps, {
    "GET /api/racing-line": personal,
    ...Object.fromEntries(laps.map(({ id }) => [`GET /api/laps/${id}/racing-line`, compared])),
    ...extra,
  }));
  return openReview("/acc/sessions/7/analyse/coaching", { coaching: CoachingWithDouble });
};
const cornerButton = (container: HTMLElement, label: string) => within(container).getByRole("button", { name: `Select corner ${label}` });

test("the most costly corner is selected first and picking another one moves the advice and the map", async () => {
  const slowSecond = { ...comparison, corners: comparison.corners.map((entry) => (entry.index === 2 ? { ...entry, brakeDelta: 0, brakeAt: 60, fullThrottleDelta: 0, fullThrottleAt: 80, timeDelta: 0.4 } : entry)) };
  const { user } = await openCoaching(slowSecond);
  const cards = await screen.findAllByTestId("coaching-habit");
  expect(cards.map((card) => [card.getAttribute("data-habit"), card.hasAttribute("data-selected")])).toEqual([["over-slow", true], ["brake-early", false]]);
  const advice = screen.getByTestId("coaching-advice");
  expect(within(advice).getByRole("heading", { name: "T2" })).toBeDefined();
  expect([...advice.querySelectorAll("[data-step]")].map((step) => [step.getAttribute("data-step"), step.hasAttribute("data-right")])).toEqual([["brake", true], ["speed", false], ["throttle", true]]);

  const map = screen.getByTestId("coaching-track-map");
  const labels = () => [...map.querySelectorAll("[data-label]")].map((label) => label.getAttribute("data-label"));
  expect(labels()).toEqual(["brake", "apex", "full-throttle"]);

  await user.click(cornerButton(cards[1]!, "T1"));
  expect(within(screen.getByTestId("coaching-advice")).getByRole("heading", { name: "T1" })).toBeDefined();
  expect(labels()).toEqual(["brake", "lap-brake", "apex", "full-throttle", "lap-full-throttle"]);

  await user.click(within(map).getByRole("button", { name: "Whole lap" }));
  expect(labels()).toEqual(["corner-0", "corner-1"]);
  await user.click(map.querySelector<HTMLElement>('[data-label="corner-1"]')!);
  expect(within(screen.getByTestId("coaching-advice")).getByRole("heading", { name: "T2" })).toBeDefined();
  expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Lap 2", "Lap 3", "Target"]);
});

test("the map draws the road, the start line and the chart cursor, and the 3D switch leads there and back", async () => {
  const { user } = await openCoaching(comparison, {
    "GET /api/track-boundaries/2": { leftEdge: [{ x: 0, z: -5 }, { x: 100, z: 5 }], rightEdge: [{ x: 0, z: 5 }, { x: 100, z: 15 }] },
  });
  const map = await screen.findByTestId("racing-line-map");
  await waitFor(() => expect(within(map).getAllByTestId("track-edge")).toHaveLength(2));
  expect(within(map).getByTestId("start-line").children.length).toBeGreaterThan(0);
  expect(screen.queryByTestId("track-map-cursor")).toBeNull();
  await screen.findByTestId("coaching-trace-chart");
  act(() => ChartDouble.drawn.at(-1)!.hover(50));
  expect(await screen.findByTestId("track-map-cursor")).toBeDefined();

  await user.click(screen.getByRole("button", { name: "3D" }));
  const scene = await screen.findByTestId("coaching-3d-scene");
  expect(screen.queryByTestId("coaching-track-map")).toBeNull();
  await user.click(within(scene).getByRole("button", { name: "2D" }));
  expect(screen.getByTestId("coaching-track-map")).toBeDefined();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "2D" }));
});

test("a lap on target shows one card and keeps the map and corners", async () => {
  await openCoaching({ ...comparison, corners: corners.map(({ index, brakeAt, apexSpeed, fullThrottleAt }) => ({ index, brakeAt, apexSpeed, fullThrottleAt, brakeDelta: 0, apexSpeedDelta: 0, fullThrottleDelta: 0, timeDelta: 0, wheelsOut: 0 })) });
  expect(await screen.findByTestId("coaching-no-habits")).toBeDefined();
  expect(screen.queryByTestId("coaching-habit")).toBeNull();
  expect(screen.getByTestId("coaching-track-map")).toBeDefined();
  expect(within(screen.getByTestId("coaching-advice")).getByRole("heading", { name: "T1" })).toBeDefined();
});

test("a missing or loading suggested line says so instead of the page", async () => {
  await openCoaching(comparison, { "GET /api/racing-line": { status: "insufficient-data", reason: "too-few-laps" } });
  expect((await screen.findByTestId("coaching-status")).getAttribute("data-status")).toBe("insufficient-data");
  expect(screen.queryByTestId("coaching-track-map")).toBeNull();
});

test("zooming a telemetry lane reads only that part of the same laps in detail", async () => {
  const set = alignedLaps(laps);
  const calls = answerRequests({ "POST /api/laps/aligned-telemetry": encodeAlignedLapSet(set) });
  const queryClient = testQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const ids = laps.map(({ id }) => id);
  const { result } = renderHook(() => useAlignedTelemetryZoom(ids, set), { wrapper });
  expect(calls).toEqual([]);
  act(() => result.current.selectRangeMeters(60, 30));
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(calls.map(({ body }) => body)).toEqual([{ ids, step: 0.1, start: 27, end: 63 }]);
  act(() => result.current.zoomOut());
  expect(result.current.visibleRange).toBeNull();
  expect(calls).toHaveLength(1);
});
