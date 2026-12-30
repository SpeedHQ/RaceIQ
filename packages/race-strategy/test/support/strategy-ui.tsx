import { act, screen, waitFor, within } from "@raceiq/test-dom";
import { expect, spyOn } from "bun:test";
import { type ReactNode, useState } from "react";
import type { MetricRate, PitEstimateRecord, StintSummary, StrategyLapMetric } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import type { RacePlanExecution, RaceStrategySnapshot } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { raceStrategyApi } from "../../ui/rpc";
import { StrategyStints } from "../../ui/StrategyStints";
import { racePlan, renderRouted, settingsPace, stintSummary } from "./planner-ui";

/** Renders inside the app's providers and returns a function that shows something else in the same place. */
export async function renderChanging(first: ReactNode): Promise<(next: ReactNode) => void> {
  let change: (next: ReactNode) => void = () => {};
  function Host() {
    const [shown, setShown] = useState(first);
    change = setShown;
    return <div data-testid="host">{shown}</div>;
  }
  renderRouted(<Host />);
  await screen.findByTestId("host");
  return (next) => act(() => change(next));
}

export const four = <T,>(value: T): [T, T, T, T] => [value, value, value, value];

export function rate(value: number | null, unit: MetricRate["unit"], overrides: Partial<MetricRate> = {}): MetricRate {
  return { value, unit, eligibleLaps: value == null ? 0 : 3, source: value == null ? null : "current-stint", provisional: false, unavailableReason: value == null ? "no-current-samples" : null, ...overrides };
}

export function stint(ordinal: number, overrides: Partial<StintSummary> = {}): StintSummary {
  return stintSummary({
    id: `s${ordinal}`, ordinal, compounds: four("hard"), firstLapNumber: 1, lastLapNumber: 3, completedLaps: 3,
    fuel: rate(0.02, "tankFraction/lap"), tires: four(rate(0.008, "wearFraction/lap")),
    rateStatistics: { fuel: { p50: 0.02, p95: 0.02 }, tires: four({ p50: 0.008, p95: 0.008 }) },
    averageLapSeconds: 61.5, paceLaps: 3, algorithmVersion: "stint-v9", ...overrides,
  });
}

interface LapValues { fuel: number | null; wear: readonly (number | null)[]; compound?: string | null; thermalState?: StrategyLapMetric["thermalState"] }

export function lap(lapId: number, stintOrdinal: number, { fuel, wear, compound = "hard", thermalState = "warm" }: LapValues): StrategyLapMetric {
  return {
    lapId, lapNumber: lapId, driverKey: "local-player", stintId: `s${stintOrdinal}`, stintOrdinal, thermalState,
    fuel: { value: fuel, unit: "tankFraction/lap", unavailableReason: fuel == null ? "fuel-unavailable" : null },
    tires: wear.map((value) => ({ value, unit: "wearFraction/lap" as const, compound, unavailableReason: value == null ? "unsupported" : null })) as StrategyLapMetric["tires"],
  };
}

export function estimate(id: string, overrides: Partial<PitEstimateRecord> = {}): PitEstimateRecord {
  return {
    id, sessionId: 7, driverKey: "local-player", stintId: "s1", gameId: "fm-2023", trackId: "5", carId: "642", pi: 800, compounds: four("hard"),
    observedAt: "2026-01-01T00:05:00.000Z", sourceOrder: { epochOrdinal: 0, sequence: 1 }, sourceCoordinate: { epoch: "e", domain: "session", milliseconds: 0 }, trigger: "lap-completed",
    pitInLaps: 4, estimatedPitTime: { sessionElapsedSeconds: 3_725 }, limitedBy: "fuel", tyreChangeSuggestion: "not-indicated", fuelChangeSuggestion: "consider-refuel",
    fuel: rate(0.02, "tankFraction/lap"), tires: four(rate(0.008, "wearFraction/lap")),
    sourceSnapshot: { fuelRemaining: 0.4, fuelUnit: "tankFraction", wear: four(0.1), lapId: 1 },
    compatibility: { fuelSemanticVersion: "fuel-v1", tireSemanticVersions: four("tire-v1"), setupKey: "unknown-setup-key", conditions: { weather: "light_rain", airTemperatureC: 20, trackTemperatureC: 25 } },
    baseline: { fuel: rate(null, "tankFraction/lap"), tires: four(rate(null, "wearFraction/lap")), evidence: [], lastObservedAt: null, limitations: ["unknown-setup-key"], historyRevision: 1 },
    algorithmVersion: "3.2.1", ...overrides,
  };
}

export const samples = [0.04, 0, 0.02, 0.01, 0.08, 0.03, 0.09];
export const sampledLaps = samples.map((fuel, index) => lap(index + 1, 1, { fuel, wear: [fuel / 10, index === 0 ? null : fuel / 10, 0, fuel / 10] }));
export const cold = { coldRateStatistics: { p50: 0.04, p95: 0.04 }, coldTireRateStatistics: four({ p50: 0.004, p95: 0.004 }), coldLaps: 1 };
export const thermalLaps = [
  lap(1, 1, { fuel: 0.04, wear: four(0.004), thermalState: "cold" }),
  lap(2, 1, { fuel: 0.02, wear: four(0.008) }),
  lap(3, 1, { fuel: 0.02, wear: four(0.008) }),
];

export const plots = () => screen.getAllByTestId("stint-lap-scatter-plot");
export const points = (plot: number) => [...plots()[plot]!.querySelectorAll("[data-lap-id]")];
export const stintCards = () => within(screen.getByTestId("stint-summary-cards")).getAllByRole("article");

/** Serves stints and lap measurements in place of the HTTP client, and gives charts a size to draw in. */
export function stintRequests() {
  const stints = spyOn(raceStrategyApi, "stints");
  const laps = spyOn(raceStrategyApi, "lapMetrics");
  const sizes = [spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600), spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(160)];
  return {
    stints, laps,
    reset() { stints.mockReset(); laps.mockReset(); },
    restore() { for (const spy of [stints, laps, ...sizes]) spy.mockRestore(); },
    async open(summaries: StintSummary[], metrics: StrategyLapMetric[]) {
      stints.mockResolvedValue({ stints: summaries });
      laps.mockResolvedValue({ laps: metrics });
      const view = renderRouted(<StrategyStints gameId="fm-2023" sessionId={7} />);
      await screen.findByTestId("stint-summary-cards");
      await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
      return view;
    },
  };
}

const unchecked = { change: "not-checked", compound: "not-checked" } as const;

export function execution(overrides: Partial<RacePlanExecution> = {}): RacePlanExecution {
  return {
    sessionId: 7, planId: "plan-1", originalPlanId: "plan-1", replacement: null, planUpdatedAt: "2026-01-02T00:00:00.000Z", executionRevision: 3, currentPlanStintIndex: 0,
    stops: [], active: "planned", activeFeasible: true, stopLimitExceeded: false, pitLaneEntries: [], damage: null, remainingStopLaps: [5], liveFinishLap: null, recalculated: null, boxSuggestion: null, ...overrides,
  };
}

export function pitStop(overrides: Partial<RacePlanExecution["stops"][number]> = {}): RacePlanExecution["stops"][number] {
  return { ordinal: 1, lap: 5, planStintIndex: 0, service: { fuelAdded: 0.3, tyresChanged: four(false), energyAdded: null }, fittedCompounds: four("soft"), tyreVerdict: four(unchecked), plannedLap: 8, measured: null, ...overrides };
}

export function strategySnapshot(plan: RacePlan | null = racePlan(), overrides: Partial<RaceStrategySnapshot> = {}): RaceStrategySnapshot {
  return {
    sessionId: 7, generatedAt: "2026-01-02T00:00:00.000Z", lap: 3, revision: 1,
    current: { fuel: 0.4, wear: four(0.1), fittedCompounds: four("soft"), tyreAgeLaps: four(3), wetness: "dry" },
    plan, execution: plan ? execution() : null, options: [], limits: { minPitStops: 0, maxPitStops: null, stopsMade: 0 }, pitStops: [], pitLaneEntries: [], damage: null,
    paceEvidence: settingsPace, autoPlan: null, ...overrides,
  };
}
