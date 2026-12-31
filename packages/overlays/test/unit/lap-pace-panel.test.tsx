import { act, render, screen } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { LiveGapTrendData, LiveGapTrendNeighbour, LiveLapPace } from "@raceiq/shared/telemetry/live/gap-trend";
import { LapPacePanel } from "../../ui/race-info/LapPacePanel";
import { makeFrame, makeSchema } from "../support/overlay-widgets";

const schema = makeSchema([]);
const player: LiveLapPace = { lastLapS: 92.73, bestLapS: 92.18, lastLapDeltaS: null, bestLapDeltaS: null, source: "native" };

function neighbour(carId: string, pace: LiveLapPace | null): LiveGapTrendNeighbour {
  return { carId, gapS: 1.2, direction: null, closingSPerLap: null, closingSPerS: null, pace };
}

function receive(gapTrend: Partial<LiveGapTrendData>) {
  act(() => {
    telemetryStore.actions.setTelemetrySchema(schema);
    telemetryStore.actions.setTelemetryFrame(makeFrame(schema, [], { gapTrend: gapTrend as LiveGapTrendData }));
  });
}

const cell = (id: string) => screen.getByTestId(`lap-pace-${id}`);

afterEach(() => act(() => telemetryStore.actions.clearTelemetry()));

test("shows the cars around the player, signed deltas and the fastest lap of the class", () => {
  render(<LapPacePanel />);
  receive({
    ahead: neighbour("1", { lastLapS: 92.318, bestLapS: 91.874, lastLapDeltaS: -0.412, bestLapDeltaS: -0.306, source: "native" }),
    behind: neighbour("3", { lastLapS: 93.271, bestLapS: 92.455, lastLapDeltaS: 0.541, bestLapDeltaS: 0.275, source: "native" }),
    playerPace: player,
    fastestLap: { carId: "7", name: "A. Rossi", lapS: 91.402, isPlayer: false, scope: "class", source: "native" },
  });
  expect(cell("ahead-last").textContent).toBe("1:32.318");
  expect(cell("ahead-last-delta").textContent).toBe("−0.412");
  expect(cell("ahead-last-delta").className).toContain("text-status-success");
  expect(cell("behind-best").textContent).toBe("1:32.455");
  expect(cell("behind-last-delta").textContent).toBe("+0.541");
  expect(cell("behind-last-delta").className).toContain("text-status-danger");
  expect(cell("player-last").textContent).toBe("1:32.730");
  expect(cell("fastest-time").textContent).toBe("1:31.402");
  expect(cell("fastest-holder").textContent).toBe("A. Rossi");
  expect(cell("fastest").textContent).toContain(m.lap_pace_fastest_class());
  expect(screen.queryByTestId("lap-pace-derived-badge")).toBeNull();
});

test("labels times RaceIQ measured, leaves unknown times empty and names the player as fastest", () => {
  render(<LapPacePanel />);
  receive({
    ahead: neighbour("1", { lastLapS: 92.1, bestLapS: null, lastLapDeltaS: null, bestLapDeltaS: null, source: "derived" }),
    playerPace: player,
    fastestLap: { carId: null, name: null, lapS: 92.18, isPlayer: true, scope: "overall", source: "native" },
  });
  expect(cell("derived-badge").textContent).toBe(m.lap_pace_timed_by_raceiq());
  for (const id of ["ahead-best", "ahead-last-delta", "behind-last"]) expect(cell(id).textContent, id).toBe("—");
  expect(cell("fastest-holder").textContent).toBe(m.lap_pace_you());
  expect(cell("fastest").textContent).toContain(m.lap_pace_fastest_overall());
});

test("disappears when no car has a lap time", () => {
  render(<LapPacePanel />);
  receive({ fastestLap: { carId: "7", name: "A. Rossi", lapS: 91.402, isPlayer: false, scope: "overall", source: "native" } });
  expect(cell("panel")).toBeDefined();
  receive({ ahead: neighbour("1", null), behind: neighbour("3", null) });
  expect(screen.queryByTestId("lap-pace-panel")).toBeNull();
});
