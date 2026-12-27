import { screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { StrategyAdherencePanel } from "../../ui/StrategyAdherence";
import { fakeApi, racePlan, restoreApi, stintSummary } from "../support/planner-ui";
import { four, rate, renderChanging } from "../support/strategy-ui";

afterEach(restoreApi);

type Status = LiveTelemetryView["statusBySemanticId"][string];
const fresh = { resolution: "ok", freshness: "fresh" } as Status;
const stale = { resolution: "ok", freshness: "stale" } as Status;

function lmuView({ energy = 0.5, energyStatus = fresh, energyUnit = "fraction", positionStatus = fresh }: { energy?: number | null; energyStatus?: Status; energyUnit?: string; positionStatus?: Status } = {}) {
  return {
    timing: { lapFraction: 0.5 },
    valuesBySemanticId: { "fuel.virtual-energy": energy },
    unitsBySemanticId: { "fuel.virtual-energy": energyUnit },
    statusBySemanticId: { "fuel.virtual-energy": energyStatus, "timing.lap-fraction": positionStatus },
  } as unknown as LiveTelemetryView;
}

const source = stintSummary({
  gameId: "lmu", pi: null, fuelUnit: "L", fuel: rate(2, "L/lap"), tires: four(rate(0.01, "wearFraction/lap")),
  virtualEnergy: rate(0.07, "energyFraction/lap"),
  compatibility: { ...stintSummary().compatibility, virtualEnergySemanticVersion: "energy-v1" },
});
const plan = racePlan({
  gameId: "lmu", pi: null, totalLaps: 20, fuelUnit: "L",
  generation: { fuelCapacity: 100, fuelReserve: 2, energyReserveFraction: 0.07 },
  stints: [10, 20].map((endLap) => ({ endLap, startFuel: 80, compounds: source.compounds, sourceSessionId: source.sessionId, sourceStintId: source.id, evidence: source })),
});
const strategy = {
  sessionId: source.sessionId, driverKey: source.driverKey, stintId: source.id, revision: 1, historyRevision: 1,
  fuel: rate(2, "L/lap"), tires: four(rate(0.01, "wearFraction/lap")), virtualEnergy: rate(0.07, "energyFraction/lap"), baseline: null, persistence: "ok" as const,
};

test("a stale or missing LMU energy or lap position leaves the pit window unknown", async () => {
  fakeApi({
    [`GET /api/sessions/${source.sessionId}/stints`]: () => Response.json({ stints: [source] }),
    [`GET /api/sessions/${source.sessionId}/pit-estimates`]: () => Response.json({ estimates: [], nextCursor: null }),
  });
  const panel = (view: LiveTelemetryView) => <StrategyAdherencePanel plan={plan} gameId="lmu" currentLap={3} view={view} strategy={strategy} fuelRemaining={70} fuelUnit="L" fuelCapacity={100} tireWear={four(0.1)} testId="panel" windowTestId="window" />;
  const change = await renderChanging(panel(lmuView()));
  const pitWindow = () => screen.getByTestId("window");
  const latest = () => Number(pitWindow().dataset.latestLap);

  await waitFor(() => expect(pitWindow().dataset.windowState).toMatch(/^(upcoming|open)$/));
  const halfEnergy = latest();
  expect(halfEnergy).toBeGreaterThan(3);

  for (const view of [lmuView({ energy: null }), lmuView({ energyStatus: stale }), lmuView({ energyUnit: "percent" }), lmuView({ positionStatus: stale })]) {
    change(panel(view));
    expect(pitWindow().dataset.windowState).toBe("unknown");
    expect(screen.getByTestId("panel").dataset.adherenceState).toBe("unknown");
  }

  change(panel(lmuView({ energy: 0.3 })));
  expect(latest()).toBeLessThan(halfEnergy);
});
