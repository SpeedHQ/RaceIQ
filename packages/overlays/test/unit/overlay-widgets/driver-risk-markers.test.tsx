import { act, renderWithQueries, screen, testQueryClient } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS, telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { LiveGapTrendData, LiveGapTrendNeighbour, LiveRiskyCar } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveRadarData } from "@raceiq/shared/telemetry/live/radar";
import type { ReactElement } from "react";
import { RadarWidget } from "../../../ui/components/widgets/RadarWidget";
import { RelativeWidget } from "../../../ui/components/widgets/RelativeWidget";
import { makeFrame, makeSchema } from "../../support/overlay-widgets";

const schema = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms" }, { id: "timing.gap-behind-ms", unit: "ms" }], "ac-evo");
let sequence = 0;

const neighbour = (carId: string): LiveGapTrendNeighbour => ({ carId, gapS: 1.5, direction: null, closingSPerLap: null, closingSPerS: null, pace: null });
const risky = (carId: string, level: LiveRiskyCar["level"]): LiveRiskyCar => ({ carId, level, incidentCount: 1, trackCutCount: 0, driverName: null, carNumber: null });
const trend = (riskTracked: boolean, ...riskyCars: LiveRiskyCar[]) => ({ version: 1, state: "live", ahead: neighbour("1"), behind: neighbour("2"), riskTracked, riskyCars }) as unknown as LiveGapTrendData;

function show(widget: ReactElement) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  renderWithQueries(widget, queryClient);
  return (gapTrend: LiveGapTrendData, radar?: LiveRadarData) => act(() => {
    telemetryStore.actions.setConnected(true);
    telemetryStore.actions.setTelemetrySchema(schema);
    telemetryStore.actions.setTelemetryFrame({ ...makeFrame(schema, [1500, 2250], { gapTrend, ...(radar && { radar }) }), sequence: ++sequence });
  });
}

afterEach(() => act(() => {
  telemetryStore.actions.clearTelemetry();
  telemetryStore.actions.setConnected(false);
}));

test("each graded neighbour carries its risk level, and an untracked game shows none", () => {
  const receive = show(<RelativeWidget unit="metric" />);
  const levels = () => screen.queryAllByRole("img").map((marker) => [marker.getAttribute("data-risk"), marker.getAttribute("title")]);
  receive(trend(true, risky("1", "high")));
  expect(levels()).toEqual([["high", m.overlays_relative_risk_high()], ["clean", m.overlays_relative_risk_clean()]]);
  receive(trend(true, risky("1", "medium"), risky("2", "low")));
  expect(levels()).toEqual([["medium", m.overlays_relative_risk_medium()], ["low", m.overlays_relative_risk_low()]]);
  receive(trend(false));
  expect(levels()).toEqual([]);
  expect(screen.getByText(m.overlays_timing_relative_ahead())).toBeDefined();
});

test("the radar rings only cars with a raised risk, and its outer circle follows the range", () => {
  const receive = show(<RadarWidget unit="metric" />);
  const car = (id: string, forwardM: number, rightM: number): LiveRadarData["cars"][number] => ({ id, forwardM, rightM, headingRad: 0, alongside: "none" });
  const radar: LiveRadarData = {
    version: 1, source: "positions", state: "live", rangeM: 18, player: { lengthM: 4.6, widthM: 1.9 }, beepFarM: 13.5,
    cars: [car("1", 8, -3), car("2", -6, 3), car("3", 12, 0), car("4", -12, 0)], left: 0, right: 0,
  };
  const rings = () => screen.queryAllByTestId("radar-risk-ring").map((ring) => [ring.getAttribute("data-risk"), ring.getAttribute("stroke")]);
  receive(trend(true, risky("1", "high"), risky("2", "medium"), risky("3", "low")), radar);
  expect(rings()).toEqual([["high", "var(--risk-high)"], ["medium", "var(--risk-medium)"], ["low", "var(--risk-low)"]]);
  expect(screen.getByTestId("radar-range-ring").getAttribute("r")).toBe("18");
  receive(trend(false), { ...radar, rangeM: 27, beepFarM: 20.25 });
  expect(rings()).toEqual([]);
  expect(screen.getByTestId("radar-range-ring").getAttribute("r")).toBe("27");
});
