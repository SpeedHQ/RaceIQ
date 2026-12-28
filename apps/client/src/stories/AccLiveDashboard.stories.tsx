import type { Meta, StoryObj } from "@storybook/react";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import type { RaceStrategySnapshot } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { HistoricalBaseline, LiveStrategy, MetricRate, PitEstimateRecord, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { ComponentType } from "react";
import { QueryClient } from "@tanstack/react-query";
import { AccLiveDashboard } from "../components/acc/AccLiveDashboard";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS, telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { getGame, registerGame } from "@raceiq/shared/games/registry";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { fakeSectors, fakeSessionLaps } from "@raceiq/overlays/sample-telemetry";
import { fakeAccSemanticFixture, fakeFuelOnlyPit } from "./fakeData";
import { LiveDashboardStoryFrame } from "./LiveDashboardStoryFrame";

const storyLaps = fakeSessionLaps.filter((lap) => lap.lapNumber < 8).map((lap) => ({ ...lap, sessionId: 3, carId: "301" }));
const fixtureTimestamp = "2026-01-01T00:00:00.000Z";
const sessionId = 3;
const driverKey = "storybook-local-player";
const stintId = "fixture-stint";
const compounds: StintSummary["compounds"] = ["DHF", "DHF", "DHF", "DHF"];
const compatibility: StintSummary["compatibility"] = {
  fuelSemanticVersion: "fixture-v1",
  tireSemanticVersions: ["fixture-v1", "fixture-v1", "fixture-v1", "fixture-v1"],
  virtualEnergySemanticVersion: null,
  setupKey: null,
  conditions: { weather: null, airTemperatureC: null, trackTemperatureC: null },
};

function metricRate(value: number, unit: MetricRate["unit"], source: MetricRate["source"] = "history"): MetricRate {
  return { value, unit, eligibleLaps: 7, source, provisional: false, unavailableReason: null };
}

function storyFixture(scenario: string) {
  const shortfall = scenario === "shortfall";
  const approaching = scenario === "approaching";
  const unmatched = scenario === "unmatched";
  const conservative = scenario === "conservative";
  const hard = scenario === "hard";
  const overdue = scenario === "overdue";
  const carId = unmatched ? "different-car" : "301";
  const fuelRate = shortfall || hard ? 3.8 : overdue ? 4.2 : conservative ? 1.4 : 3;
  const liveTireRate = conservative ? 0.009 : hard || overdue ? 0.03 : 0.02;
  const liveFuelAmount = overdue ? 6 : shortfall ? 8 : 38.2;
  const scenarioName = conservative ? "Too conservative" : hard ? "Driving too hard" : overdue ? "Not meeting strategy" : scenario;
  const evidence: StintSummary = {
    id: stintId, sessionId, driverKey, ordinal: 1, status: "completed", gameId: "acc",
    trackId: "7", carId, pi: null, compounds, compatibility,
    startedAt: fixtureTimestamp, endedAt: fixtureTimestamp, firstLapNumber: 1, lastLapNumber: 10,
    boundary: { reason: "pit", confidence: "observed" }, completedLaps: 10,
    fuel: metricRate(3, "L/lap"),
    tires: [0, 1, 2, 3].map(() => metricRate(0.025, "wearFraction/lap")) as StintSummary["tires"],
    measuredFuelUsed: 30, fuelUnit: "L", fuelCoverage: "complete", averageLapSeconds: 100, paceLaps: 10,
    exclusions: [], algorithmVersion: "fixture", revision: 1,
  };
  const baseline: HistoricalBaseline = {
    fuel: { ...evidence.fuel, source: "history" },
    tires: evidence.tires.map((rate) => ({ ...rate, source: "history" })) as StintSummary["tires"],
    evidence: ["fuel", "fl", "fr", "rl", "rr"].map((metric) => ({
      metric: metric as "fuel" | "fl" | "fr" | "rl" | "rr", sessionId, stintId, eligibleLaps: 7, endedAt: fixtureTimestamp,
    })),
    lastObservedAt: fixtureTimestamp, limitations: [], historyRevision: 1,
  };
  const estimates: PitEstimateRecord[] = Array.from({ length: 6 }, (_, index) => index + 2).map((lap) => {
    const wear = conservative ? 0.03 + (lap - 2) * liveTireRate
      : hard || overdue ? 0.03 + (lap - 2) * liveTireRate
      : (approaching ? 0.13 : scenario === "selected" ? 0.02 : 0.03) + (lap - 2) * (scenario === "selected" ? 0.01 : 0.02);
    const fuelRemaining = overdue ? 52.2 - lap * 4.2
      : shortfall ? 38.4 - lap * 3.8
      : conservative ? 62.2 - lap * 1.4
      : 62.2 - lap * 3;
    return {
      id: `acc-adherence-${scenario}-${lap}`, sessionId, driverKey, stintId, gameId: "acc", trackId: "7", carId: "301", pi: null,
      compounds, observedAt: fixtureTimestamp, sourceOrder: { epochOrdinal: 0, sequence: lap },
      sourceCoordinate: { epoch: "storybook", domain: "session", milliseconds: lap * 100_000 },
      trigger: "lap-completed", pitInLaps: null, estimatedPitTime: { sessionElapsedSeconds: null }, limitedBy: null,
      tyreChangeSuggestion: "not-indicated", fuelChangeSuggestion: "not-indicated",
      fuel: metricRate(fuelRate, "L/lap"),
      tires: evidence.tires,
      sourceSnapshot: { fuelRemaining, fuelUnit: "L", wear: [wear, wear, wear, wear] as PitEstimateRecord["sourceSnapshot"]["wear"], lapId: lap },
      compatibility, baseline, algorithmVersion: "fixture",
    };
  });
  const fuel = metricRate(fuelRate, "L/lap", "current-stint");
  const tireRates = [0, 1, 2, 3].map(() => metricRate(liveTireRate, "wearFraction/lap", "current-stint")) as StintSummary["tires"];
  const strategy: LiveStrategy = { sessionId, driverKey, stintId, revision: 1, historyRevision: 1, fuel, tires: tireRates, baseline, persistence: "ok" };
  const currentStint: StintSummary = {
    ...evidence, status: "active", endedAt: null, lastLapNumber: 7, boundary: { reason: "active", confidence: "observed" }, completedLaps: 7,
    fuel, tires: tireRates, measuredFuelUsed: 21, paceLaps: 7,
  };
  const firstStop = approaching ? 9 : 12;
  const plan: RacePlan = {
    id: scenario.toLowerCase().replaceAll(" ", "-"), name: unmatched ? "Other combo" : scenarioName, gameId: "acc", carId, trackId: "7", pi: null,
    totalLaps: 30, raceLength: { mode: "laps" }, fuelUnit: "L", notes: "",
    generation: { fuelCapacity: 120, fuelReserve: 5, energyReserveFraction: 0 },
    createdAt: fixtureTimestamp, updatedAt: fixtureTimestamp,
    stints: [
      { endLap: firstStop, startFuel: shortfall ? 15 : 38.2, compounds, sourceSessionId: sessionId, sourceStintId: evidence.id, evidence },
      { endLap: 30, startFuel: shortfall ? 15 : 38.2, compounds, sourceSessionId: sessionId, sourceStintId: evidence.id, evidence },
    ],
  };
  const pitTime = { inLapLossSeconds: 8, outLapLossSeconds: 17, laneLossSeconds: 0, serviceBaseSeconds: 5, fuelSecondsPerUnit: 0, tyreChangeSeconds: 0, energySecondsPerFraction: 0, serviceComposition: "sum", standardError: 0.5, stops: 0, source: "settings" } as const;
  const liveWear = scenario === "approaching" ? 0.24 : scenario === "selected" || scenario === "conservative" ? 0.08 : 0.14;
  const snapshot: RaceStrategySnapshot | null = unmatched ? null : {
    sessionId, generatedAt: fixtureTimestamp, lap: 7, revision: 2, autoPlan: null,
    current: { fuel: liveFuelAmount, wear: [liveWear, liveWear, liveWear, liveWear], fittedCompounds: compounds, tyreAgeLaps: [7, 7, 7, 7], wetness: "dry" },
    plan, execution: {
      sessionId, planId: plan.id, originalPlanId: plan.id, replacement: null, planUpdatedAt: plan.updatedAt, executionRevision: 2, liveFinishLap: null,
      currentPlanStintIndex: 0, stops: [], active: "planned", activeFeasible: true, stopLimitExceeded: false, pitLaneEntries: [], damage: null,
      remainingStopLaps: [firstStop], recalculated: null, boxSuggestion: null,
    },
    options: [], limits: { minPitStops: 1, maxPitStops: null, stopsMade: 0 }, pitStops: [], pitLaneEntries: [], damage: null,
    paceEvidence: { cells: [], pitTime, asOf: fixtureTimestamp, backfill: { pending: 0, done: true } },
  };
  return { plan, snapshot, strategy, strategyEvidence: { stints: [currentStint], estimates, baseline }, liveTireRate, liveFuelAmount };
}

/** ACC reports no tire wear; these scenarios show the strategy card as it looks for a game that does. */
function registerAccWithTireWear() {
  const acc = getGame("acc");
  registerGame({
    ...acc,
    telemetry: {
      ...acc.telemetry,
      analysis: {
        ...acc.telemetry.analysis,
        tireHealth: { source: "direct", freshness: "continuous" },
        tireWearRate: { source: "direct", freshness: "continuous" },
      },
    },
  });
  return () => registerGame(acc);
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
queryClient.setQueryData(["laps", "acc"], storyLaps);
queryClient.setQueryData(["track-name", "7", "acc"], "Spa-Francorchamps");
queryClient.setQueryData(["car-name", "301", "acc"], "Lamborghini Huracan GT3");
queryClient.setQueryData(["acc-car-class", "301"], "GT3");
queryClient.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);

function AccStoryDecorator({ story, scenario }: { story: ComponentType; scenario: string | undefined }) {
  const fixture = storyFixture(scenario ?? "selected");
  queryClient.setQueryData(["race-plans", "active"], { plans: [fixture.plan] });
  const { schema, frame, view } = fakeAccSemanticFixture;
  const fixtureWear = scenario === "approaching" ? 0.24 : scenario === "selected" || scenario === "conservative" ? 0.08 : 0.14;
  const storyView: typeof view = {
    ...view,
    sessionId,
    timing: { ...view.timing, lapNumber: 8, lapFraction: 0.5 },
    fuel: { ...view.fuel, amount: fixture.liveFuelAmount, capacity: 120 },
    tires: {
      ...view.tires,
      wear: { fl: fixtureWear, fr: fixtureWear, rl: fixtureWear, rr: fixtureWear },
    },
    statusBySemanticId: {
      ...view.statusBySemanticId,
      "timing.lap-fraction": { resolution: "ok", freshness: "fresh" },
      "fuel.fuel": { resolution: "ok", freshness: "fresh" },
    },
  };
  const accThresholds = getTireThresholds(DEFAULT_DISPLAY_SETTINGS.tireThresholdOverrides ?? {}, "acc", typeof view.tires.compound === "string" ? view.tires.compound : "default");
  const tireRate = fixture.liveTireRate;
  const lapsTo = (limitPct: number) => [fixtureWear, fixtureWear, fixtureWear, fixtureWear]
    .map((wear) => Math.max(0, (1 - wear - limitPct / 100) / tireRate)) as [number, number, number, number];
  const storyPit = {
    ...fakeFuelOnlyPit,
    cliffPct: accThresholds.cliffPct,
    deadPct: accThresholds.deadPct,
    strategy: fixture.strategy,
    tireEstimates: {
      ...fakeFuelOnlyPit.tireEstimates!,
      toCliff: lapsTo(accThresholds.cliffPct),
      toDead: lapsTo(accThresholds.deadPct),
    },
  };
  telemetryStore.setState((prev) => ({
    ...prev,
    connected: true,
    telemetrySchema: schema,
    telemetryFrame: frame,
    telemetryView: storyView,
    sectors: fakeSectors,
    pit: storyPit,
    raceStrategySnapshot: fixture.snapshot,
    sessionLaps: storyLaps,
    isRaceOn: true,
    udpPps: 60,
    packetsPerSec: 60,
    serverStatus: {
      udpPps: 60,
      telemetryPps: 60,
      isRaceOn: true,
      droppedPackets: 0,
      udpPort: 5300,
      detectedGame: { id: "acc", name: "Assetto Corsa Competizione" },
      currentSession: { id: 3, carId: "301", trackId: "7" },
    },
  }));
  gameStore.setState({ gameId: "acc" });
  return <LiveDashboardStoryFrame
    queryClient={queryClient}
    story={story}
    activePlans={[fixture.plan]}
    strategyEvidence={fixture.strategyEvidence}
  />;
}

const meta: Meta<typeof AccLiveDashboard> = {
  title: "Dashboards/AccLiveDashboard",
  component: AccLiveDashboard,
  decorators: [(Story, context) => <AccStoryDecorator story={Story} scenario={context.parameters.raceStrategyScenario as string | undefined} />],
  beforeEach: registerAccWithTireWear,
  parameters: { layout: "fullscreen" },
};

export default meta;
type Story = StoryObj<typeof AccLiveDashboard>;

export const SelectedStrategy: Story = { parameters: { raceStrategyScenario: "selected" } };
export const TooConservative: Story = { parameters: { raceStrategyScenario: "conservative" } };
export const DrivingTooHard: Story = { parameters: { raceStrategyScenario: "hard" } };
export const NotMeetingStrategy: Story = { parameters: { raceStrategyScenario: "overdue" } };
export const ApproachingStop: Story = { parameters: { raceStrategyScenario: "approaching" } };
export const FuelShortfall: Story = { parameters: { raceStrategyScenario: "shortfall" } };
export const UnmatchedComboFallback: Story = { parameters: { raceStrategyScenario: "unmatched" } };
