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

test("coaching compares every review lap with the personal line, corner by corner, and follows the chart cursor", async () => {
  answerRequests(sessionRoutes(laps, {
    "GET /api/racing-line": personal,
    ...Object.fromEntries(laps.map(({ id }) => [`GET /api/laps/${id}/racing-line`, comparison])),
  }));
  const { user } = await openReview("/acc/sessions/7/analyse/coaching", { coaching: CoachingWithDouble });
  await screen.findByTestId("racing-line-trend", {}, { timeout: 4_000 });
  expect(screen.queryByRole("button", { name: /^Laps: / })).toBeNull();
  const rows = screen.getAllByTestId("racing-line-trend-corner");
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(within(row).getByTestId("racing-line-trend-target")).toBeDefined();
    expect(within(row).getAllByTestId("racing-line-trend-lap-row").map((lap) => lap.getAttribute("data-lap-id"))).toEqual(["101", "102", "103"]);
  }

  const map = await screen.findByTestId("racing-line-map");
  for (const { index } of corners) {
    const kinds = [...map.querySelectorAll(`[data-corner="${index}"][data-kind]`)].map((marker) => marker.getAttribute("data-kind")).sort();
    expect(kinds).toEqual(["apex", "brake", "full-throttle", "lap-brake", "lap-full-throttle"]);
  }
  const selected = () => [...map.querySelectorAll("[data-selected]")].map((group) => group.getAttribute("data-corner"));
  const header = within(rows[1]!).getByTestId("racing-line-trend-corner-header");
  expect(selected()).toEqual([]);
  await user.click(header);
  expect(selected()).toEqual(["2"]);
  await user.click(header);
  expect(selected()).toEqual([]);

  const width = () => Number(map.closest("svg")!.getAttribute("viewBox")!.split(" ")[2]);
  const whole = width();
  expect(screen.queryByTestId("track-map-cursor")).toBeNull();
  act(() => ChartDouble.drawn[0]!.hover(50));
  expect(await screen.findByTestId("track-map-cursor")).toBeDefined();
  expect(screen.getByTestId("coaching-trace-readout").textContent).toContain("50 m · 50%");
  expect(width()).toBeLessThan(whole);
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
