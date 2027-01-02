import type { Meta, StoryObj } from "@storybook/react";
import type { ReactNode } from "react";
import { Hono } from "hono";
import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { RacePlan, RacePlanStintInput } from "@raceiq/shared/racing/strategy/race-plan";
import type { DamageState, PitStopRecord, RacePlanExecution, RaceStrategySnapshot, RankedPlan, StrategyEvent } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { RacePlanOptions, plannerMessages } from "@raceiq/race-strategy/ui";
import type { HistoricalBaseline, MetricRate, PitEstimateRecord, StintSummary, StrategyLapMetric } from "@raceiq/shared/racing/live/strategy";
import type { AutoRacePlanStatus } from "@raceiq/shared/racing/strategy/auto-race-plan";
import type { AdherenceResource, StrategyAdherenceModel } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import { AutoPlanStatusText, FuelAndTiresCard, PitCallCard, PitEstimate, RacePlanControls, RaceTimelineCard, CompactRaceStrategy, LiveDamageSection, LiveRacePlanPanel, LiveRaceStrategy, PitWindow, RacePlanExecutionReview, RaceStatusPanel, SessionRaceStrategy, StrategyEventList, StrategyHistory, StrategyStints, deriveRacePlannerState, type RaceStatusPanelProps } from "@raceiq/race-strategy/ui";
import { m } from "@raceiq/client-platform/messages";
import { DEFAULT_DISPLAY_SETTINGS, telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { userEvent, within, expect } from "storybook/test";
import type { LiveStrategy } from "@raceiq/shared/racing/live/strategy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { fakePit } from "@raceiq/overlays/sample-telemetry";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { fakeAccPacket, fakeAllDataTelemetryView, fakeFuelOnlyPit } from "./fakeData";
import { GameStoryScope } from "./GameStoryScope";
import { useStoryApi } from "./story-api";

const gameId: GameId = "acc";
const carId = "porsche_992_gt3_r";
const trackId = "spa";
const sessionId = 7;
const driverKey = "storybook-driver";
const teammateKey = "storybook-teammate";
const fixtureTimestamp = "2026-12-01T18:30:00.000Z";
const compounds: StintSummary["compounds"] = ["dry_compound", "dry_compound", "dry_compound", "dry_compound"];
const compatibility: StintSummary["compatibility"] = {
  fuelSemanticVersion: "storybook:fuel-L-v1",
  tireSemanticVersions: ["storybook:wear-v1", "storybook:wear-v1", "storybook:wear-v1", "storybook:wear-v1"],
  virtualEnergySemanticVersion: null,
  setupKey: null,
  conditions: { weather: null, airTemperatureC: 22, trackTemperatureC: 31 },
};

type Wheels<T> = [T, T, T, T];

function metricRate(value: number, unit: MetricRate["unit"], source: MetricRate["source"] = "history"): MetricRate {
  return { value, unit, eligibleLaps: 8, source, provisional: false, unavailableReason: null };
}

interface StintSpec { ordinal: number; driver: string; firstLap: number; lastLap: number; fuelPerLap: number; wearPerLap: Wheels<number>; lapSeconds: number; active?: boolean }

/** Stint fixtures carry a slight spread so p50 sits below p95 like recorded evidence. */
function percentiles(rate: number) {
  return { p50: rate, p95: rate * 1.06 };
}

function stint({ ordinal, driver, firstLap, lastLap, fuelPerLap, wearPerLap, lapSeconds, active }: StintSpec): StintSummary {
  const completedLaps = lastLap - firstLap + 1;
  return {
    id: `storybook-stint-${ordinal}`, sessionId, driverKey: driver, ordinal, status: active ? "active" : "completed", gameId, trackId, carId, pi: null,
    compounds, compatibility, startedAt: fixtureTimestamp, endedAt: active ? null : fixtureTimestamp, firstLapNumber: firstLap, lastLapNumber: lastLap,
    boundary: active ? { reason: "active", confidence: "observed" } : { reason: "pit-entry", confidence: "observed" }, completedLaps,
    fuel: metricRate(fuelPerLap, "L/lap"),
    tires: wearPerLap.map((rate) => metricRate(rate, "wearFraction/lap")) as StintSummary["tires"],
    rateStatistics: { fuel: percentiles(fuelPerLap), tires: wearPerLap.map(percentiles) as Wheels<{ p50: number; p95: number }> },
    measuredFuelUsed: Number((fuelPerLap * completedLaps).toFixed(2)), fuelUnit: "L", fuelCoverage: "complete",
    averageLapSeconds: lapSeconds, paceLaps: completedLaps - 1, exclusions: [], algorithmVersion: "storybook", revision: 1,
  };
}

const stintSpecs: StintSpec[] = [
  { ordinal: 1, driver: driverKey, firstLap: 1, lastLap: 12, fuelPerLap: 2.86, wearPerLap: [0.0042, 0.0047, 0.0031, 0.0034], lapSeconds: 138.41 },
  { ordinal: 2, driver: teammateKey, firstLap: 13, lastLap: 24, fuelPerLap: 2.94, wearPerLap: [0.0051, 0.0058, 0.0036, 0.0039], lapSeconds: 139.02 },
];
const stints = stintSpecs.map(stint);
const performanceStints: StintSummary[] = stints.map((item, index) => index === 0 ? {
  ...item, fuel: { ...item.fuel, source: "current-stint" },
  tires: item.tires.map((rate) => ({ ...rate, source: "current-stint" })) as StintSummary["tires"],
} : item);

/** Per-lap fuel and wear with a cold out-lap and slight noise, so stint averages and spreads are visible. */
function lapMetrics(specs: StintSpec[]): StrategyLapMetric[] {
  return specs.flatMap((spec) => Array.from({ length: spec.lastLap - spec.firstLap + 1 }, (_, index) => {
    const lapNumber = spec.firstLap + index;
    const noise = 1 + Math.sin(lapNumber * 1.7) * 0.08;
    return {
      lapId: 1000 + lapNumber, lapNumber, driverKey: spec.driver, stintId: `storybook-stint-${spec.ordinal}`, stintOrdinal: spec.ordinal,
      thermalState: index === 0 ? "cold" : "warm",
      fuel: { value: Number((spec.fuelPerLap * noise).toFixed(3)), unit: "L/lap", unavailableReason: null },
      tires: spec.wearPerLap.map((rate) => ({ value: Number((rate * noise).toFixed(5)), unit: "wearFraction/lap", unavailableReason: null, compound: "dry_compound" })) as StrategyLapMetric["tires"],
    } satisfies StrategyLapMetric;
  }));
}

const baseline: HistoricalBaseline = {
  fuel: stints[0].fuel,
  tires: stints[0].tires,
  evidence: (["fuel", "fl", "fr", "rl", "rr"] as const).map((metric) => ({ metric, sessionId, stintId: stints[0].id, eligibleLaps: 8, endedAt: fixtureTimestamp })),
  lastObservedAt: fixtureTimestamp, limitations: [], historyRevision: 1,
};

/** Lap-completed pit estimates for the first stint: fuel drains, wear builds, pit countdown shrinks. */
function pitEstimates(): PitEstimateRecord[] {
  const first = stints[0];
  return Array.from({ length: 10 }, (_, index) => index + 2).reverse().map((lap) => {
    const fuelRemaining = Number((70 - lap * 2.86).toFixed(2));
    const wear = Array.from({ length: 4 }, (_, wheel) => Number((lap * stintSpecs[0].wearPerLap[wheel]).toFixed(4))) as PitEstimateRecord["sourceSnapshot"]["wear"];
    const pitInLaps = Number(Math.max(0, (fuelRemaining - 3) / 2.86).toFixed(1));
    return {
      id: `storybook-estimate-${lap}`, sessionId, driverKey, stintId: first.id, gameId, trackId, carId, pi: null, compounds,
      observedAt: new Date(Date.parse(fixtureTimestamp) + lap * 138_000).toISOString(), sourceOrder: { epochOrdinal: 0, sequence: lap },
      sourceCoordinate: { epoch: "storybook", domain: "session", milliseconds: lap * 138_000 },
      trigger: "lap-completed", pitInLaps, estimatedPitTime: { sessionElapsedSeconds: lap * 138 + pitInLaps * 138 }, limitedBy: "fuel",
      tyreChangeSuggestion: "not-indicated", fuelChangeSuggestion: "consider-refuel",
      fuel: first.fuel, tires: first.tires,
      sourceSnapshot: { fuelRemaining, fuelUnit: "L", wear, lapId: 1000 + lap },
      compatibility, baseline, algorithmVersion: "storybook",
    } satisfies PitEstimateRecord;
  });
}

const sessions: SessionMeta[] = [
  { id: sessionId, gameId, trackId, carId, lapCount: 24, bestLapTime: 137.951, sessionType: "race", ownership: "mine", processing: { state: "ready", stage: null, error: null }, createdAt: fixtureTimestamp },
  { id: 6, gameId, trackId, carId, lapCount: 8, bestLapTime: 138.204, sessionType: "practice", ownership: "mine", processing: { state: "ready", stage: null, error: null }, createdAt: "2026-11-30T17:00:00.000Z" },
];

const sessionLaps: LapMeta[] = Array.from({ length: 12 }, (_, index) => {
  const lapNumber = index + 1;
  return {
    id: 1000 + lapNumber, sessionId, lapNumber, lapTime: 138.4, isValid: true, classification: null,
    createdAt: fixtureTimestamp, carId, trackId, processing: { state: "ready", stage: null, error: null },
  };
});

const activePlan: RacePlan = {
  id: "storybook-live-plan", name: "Spa 3 hours, three stops", gameId, carId, trackId, pi: null, totalLaps: 78,
  raceLength: { mode: "laps" }, weather: "dry", fuelUnit: "L", notes: "",
  generation: { fuelCapacity: 120, fuelReserve: 3, energyReserveFraction: 0, safetyMarginFraction: 0.03 },
  createdAt: fixtureTimestamp, updatedAt: fixtureTimestamp,
  stints: [20, 40, 60, 78].map((endLap, index) => ({
    endLap, startFuel: index === 0 ? 70 : 65, compounds, sourceSessionId: sessionId, sourceStintId: stints[0].id, evidence: stints[0],
    ...(index % 2 === 1 ? { changeTires: false } : {}),
  })),
};

interface Fixture { stints: StintSummary[]; laps: StrategyLapMetric[]; estimates: PitEstimateRecord[]; activePlans: RacePlan[]; snapshot?: RaceStrategySnapshot | null; events?: StrategyEvent[] }

const fullFixture = (): Fixture => ({ stints, laps: lapMetrics(stintSpecs), estimates: pitEstimates(), activePlans: [activePlan], snapshot: null });

function createFixtureApi(fixture: Fixture) {
  return new Hono()
    .get("/api/race-plans/active", (c) => c.json({ plans: fixture.activePlans }))
    .post("/api/race-plans/:id/adopt-recalculated", (c) => c.json(null, 409))
    .get("/api/race-strategy/snapshot", (c) => fixture.snapshot ? c.json(fixture.snapshot) : c.json({ error: "Storybook snapshot fixture unavailable" }, 503))
    .get("/api/sessions/:id/race-strategy", (c) => c.json({ strategy: fixture.activePlans[0] ? { plan: fixture.activePlans[0], driverKey } : null }))
    .get("/api/sessions/:id/race-plan-execution", (c) => c.json(fixture.snapshot?.execution ?? null))
    .get("/api/sessions/:id/stints", (c) => c.json({ stints: fixture.stints }))
    .get("/api/sessions/:id/stint-lap-metrics", (c) => c.json({ laps: fixture.laps }))
    .get("/api/sessions/:id/pit-estimates", (c) => {
      const driver = c.req.query("driverKey");
      return c.json({ estimates: fixture.estimates.filter((estimate) => !driver || estimate.driverKey === driver), nextCursor: null });
    })
    .delete("/api/sessions/:id/pit-estimates", (c) => c.json({ cleared: fixture.estimates.length }))
    .get("/api/sessions/:id/strategy-baseline", (c) => c.json({ baseline }))
    .get("/api/events", (c) => c.json((fixture.events ?? []).map((event) => ({
      id: String(event.id), type: event.eventKey, source: "race-strategy", sessionId: event.sessionId, lap: event.lap, createdAt: event.at,
      payload: { severity: event.severity, payload: event.payload },
    }))));
}

function Harness({ fixture, children }: { fixture: Fixture; children: ReactNode }) {
  useStoryApi(() => createFixtureApi(fixture));
  const [queryClient] = useState(() => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(["sessions", gameId], sessions);
    client.setQueryData(["settings"], DEFAULT_DISPLAY_SETTINGS);
    return client;
  });
  const [router] = useState(() => createRouter({
    routeTree: createRootRoute({ component: () => <>{children}</> }),
    history: createMemoryHistory({ initialEntries: ["/acc/sessions"] }),
  }));
  return (
    <GameStoryScope gameId={gameId}>
      <QueryClientProvider client={queryClient}>
        <div className="min-h-screen bg-app-bg p-4 text-app-text"><RouterProvider router={router} /></div>
      </QueryClientProvider>
    </GameStoryScope>
  );
}

const meta: Meta = {
  title: "Strategy/Components",
  parameters: { layout: "fullscreen" },
  decorators: [(Story, context) => <Harness fixture={(context.parameters.fixture as Fixture | undefined) ?? fullFixture()}><Story /></Harness>],
};

export default meta;
type Story = StoryObj;

/** Session review: per-stint average fuel and tire wear, per-lap chart, and two-stint comparison. */
export const StintAverages: Story = {
  render: () => <StrategyStints gameId={gameId} sessionId={sessionId} />,
};

/** One stint only: no comparison bar or selection checkboxes. */
export const SingleStint: Story = {
  render: () => <StrategyStints gameId={gameId} sessionId={sessionId} />,
  parameters: { fixture: { ...fullFixture(), stints: [stints[0]], laps: lapMetrics([stintSpecs[0]]) } },
};

export const NoStints: Story = {
  render: () => <StrategyStints gameId={gameId} sessionId={sessionId} />,
  parameters: { fixture: { ...fullFixture(), stints: [], laps: [] } },
};

/** Session review: performance against the race strategy selected during the session. */
export const SessionStrategyPerformance: Story = {
  render: () => <div className="max-w-2xl"><SessionRaceStrategy gameId={gameId} sessionId={sessionId} laps={sessionLaps} /></div>,
  parameters: { fixture: { ...fullFixture(), stints: performanceStints } },
};

export const SessionStrategyUnplanned: Story = {
  ...SessionStrategyPerformance,
  parameters: { fixture: { ...fullFixture(), activePlans: [] } },
};

/** Persisted pit estimates for a session, filterable by driver, with paging and clear. */
export const PitEstimateHistory: Story = {
  render: () => <div className="max-w-xl rounded-xl border border-app-border bg-app-surface p-4"><StrategyHistory gameId={gameId} currentSessionId={sessionId} defaultDriverKey={driverKey} /></div>,
};

export const PitEstimateHistoryEmpty: Story = {
  render: () => <div className="max-w-xl rounded-xl border border-app-border bg-app-surface p-4"><StrategyHistory gameId={gameId} currentSessionId={sessionId} defaultDriverKey={driverKey} /></div>,
  parameters: { fixture: { ...fullFixture(), estimates: [] } },
};

const pitWindows: { label: string; pit: LivePitData | null }[] = [
  { label: "Tire limited", pit: fakePit },
  { label: "Fuel limited", pit: fakeFuelOnlyPit },
  { label: "Pit soon", pit: { ...fakePit, pitInLaps: 2, limitedBy: "fuel", fuelLapsRemaining: 2.4 } },
  { label: "No estimate yet", pit: null },
];

/** Live pit countdown: urgency colour shifts at 6 and 3 laps; limiter explains what ends the stint. */
export const PitWindowStates: Story = {
  render: () => <div className="grid max-w-3xl grid-cols-2 gap-4 sm:grid-cols-4">
    {pitWindows.map(({ label, pit }) => <div key={label} className="rounded-xl border border-app-border bg-app-surface p-3">
      <p className="mb-2 text-xs text-app-text-muted">{label}</p>
      <PitWindow pit={pit} />
    </div>)}
  </div>,
};

const statusResource: AdherenceResource = {
  state: "within", basis: "measured", plannedRate: 3, thresholdRate: 3.2, observedRate: 3, eligibleLaps: 7, actual: [], reference: [],
};

function raceStatusModel(window: StrategyAdherenceModel["window"]): StrategyAdherenceModel {
  return {
    state: "within", currentPosition: 7, plannedStopLaps: [12], fuel: statusResource,
    tires: [statusResource, statusResource, statusResource, statusResource] as StrategyAdherenceModel["tires"], window,
  };
}

function raceStatus(window: StrategyAdherenceModel["window"]) {
  return deriveRacePlannerState({
    plan: activePlan,
    model: raceStatusModel(window),
    currentLap: 7,
    fuel: { raw: 38.2, available: true, display: { amount: 38.2, unit: "L", fillRatio: 38.2 / 120 }, capacity: 120, hasCapacity: true },
    packetUnit: "litre",
  }).status;
}

function RaceStatusStoryCards() {
  return <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
    <div className="rounded-xl border border-app-border bg-app-surface p-3">
      <RaceStatusPanel pit={fakePit} status={raceStatus({
        state: "upcoming", earliestLap: 12, latestLap: 15, stopsRemaining: 1, limitedBy: "fuel", basis: "plan", reason: null,
      })} pitBadge={null} m={m} />
    </div>
    <div className="rounded-xl border border-app-border bg-app-surface p-3">
      <RaceStatusPanel pit={null} status={raceStatus({
        state: "finish", earliestLap: null, latestLap: null, stopsRemaining: 0, limitedBy: null, basis: "plan", reason: null,
      })} pitBadge={null} m={m} />
    </div>
  </div>;
}

/** Race status with a required stop and a completed strategy that needs no further fuel. */
export const RaceStatusStates: Story = {
  render: () => <RaceStatusStoryCards />,
};

/** Active saved plan matched to the live car and track, mid second stint. */
export const LivePlan: Story = {
  render: () => <div className="max-w-md"><LiveRaceStrategy gameId={gameId} carId={carId} trackId={trackId} pi={null} currentLap={27} onManage={() => {}} /></div>,
};

/** No active plan for this car and track. */
export const LivePlanMissing: Story = {
  render: () => <div className="max-w-md"><LiveRaceStrategy gameId={gameId} carId={carId} trackId={trackId} pi={null} currentLap={27} onManage={() => {}} /></div>,
  parameters: { fixture: { ...fullFixture(), activePlans: [] } },
};

/** Compact plan readout used by dashboards and overlays. */
export const CompactPlan: Story = {
  render: () => <div className="max-w-xs rounded-xl border border-app-border bg-app-surface p-3"><CompactRaceStrategy plan={activePlan} currentLap={27} /></div>,
};

export const StintAveragesMobile: Story = {
  ...StintAverages,
  parameters: { viewport: { defaultViewport: "iphone14" } },
};

function optionStint(endLap: number, compound: string, conditions?: RacePlanStintInput["expectedConditions"]): RacePlanStintInput {
  return { endLap, startFuel: 20, compounds: [compound, compound, compound, compound], sourceSessionId: null, sourceStintId: null, expectedConditions: conditions };
}

function optionFixture(overrides: Partial<RankedPlan> = {}): RankedPlan {
  const stints = [optionStint(14, "soft", "dry"), optionStint(28, "medium", "dry")];
  return {
    stints,
    conditionsSource: ["forecast", "default"],
    projection: { raceSeconds: 3812.4, laps: 28, stops: 1, pitSeconds: 21.35, marginSeconds: 2.1, confidence: "measured", basis: "race-time" },
    deltaSeconds: 0,
    label: "1 stop · soft → medium",
    tags: ["recommended", "fewest-stops"],
    stopWindows: [{ earliest: 12, ideal: 14, latest: 17 }],
    repairAtStop: [false],
    ...overrides,
  };
}

function OptionsStateStory({ options, timed = false, pitTimeSource = "measured", selectedIndex = 0 }: { options: RankedPlan[]; timed?: boolean; pitTimeSource?: "measured" | "settings"; selectedIndex?: number }) {
  const [selected, setSelected] = useState(selectedIndex);
  return <div className="max-w-3xl p-4"><RacePlanOptions options={options} selectedIndex={selected} onSelect={setSelected} gameId={gameId} timed={timed} pitTimeSource={pitTimeSource} /></div>;
}

function OptionLimitErrorStory() {
  const pm = plannerMessages(m);
  return <div className="max-w-xl space-y-3 p-4">
    <p role="alert" data-testid="planner-generate-error" className="text-app-detail text-status-danger">{pm.race_plan_error_max_pit_stops()}</p>
    <div className="rounded-xl border border-app-border bg-app-bg p-3 text-app-detail text-app-text-muted">{pm.race_plan_generate_help()}</div>
  </div>;
}

/** Three ranked strategies with compound bars, stop windows and delta to the recommended option. */
export const RacePlanOptionsNormal: Story = {
  render: () => <OptionsStateStory options={[
    optionFixture(),
    optionFixture({ label: "2 stops · soft → medium → medium", tags: ["fastest"], deltaSeconds: -4.2, stints: [optionStint(10, "soft", "dry"), optionStint(20, "medium", "dry"), optionStint(28, "medium", "dry")], stopWindows: [{ earliest: 8, ideal: 10, latest: 12 }, { earliest: 18, ideal: 20, latest: 23 }], repairAtStop: [false, false], projection: { raceSeconds: 3808.2, laps: 28, stops: 2, pitSeconds: 40.8, marginSeconds: 1.8, confidence: "measured", basis: "race-time" } }),
    optionFixture({ label: "1 stop · hard → hard", deltaSeconds: 6.8, tags: [], stints: [optionStint(16, "hard", "dry"), optionStint(28, "hard", "dry")], stopWindows: [{ earliest: 13, ideal: 16, latest: 19 }], projection: { raceSeconds: 3819.2, laps: 28, stops: 1, pitSeconds: 18.9, marginSeconds: 2.6, confidence: "measured", basis: "race-time" } }),
  ]} />,
};

/** Cold-start optimization has no learned pace: time is not estimated yet and confidence is low. */
export const RacePlanOptionsColdStart: Story = {
  render: () => <OptionsStateStory pitTimeSource="settings" options={[
    optionFixture({ label: "0 stops · medium", tags: ["recommended", "fastest", "fewest-stops"], stints: [optionStint(28, "medium", "dry")], conditionsSource: ["default"], stopWindows: [], repairAtStop: [], projection: { raceSeconds: null, laps: 28, stops: 0, pitSeconds: 0, marginSeconds: 0, confidence: "low", basis: "fewest-stops" } }),
  ]} />,
};

/** Single feasible option is limited by pit stop rules and has no comparison columns. */
export const RacePlanOptionsSingle: Story = {
  render: () => <OptionsStateStory options={[optionFixture({ label: "1 stop · medium → soft", tags: ["recommended"] })]} />,
};

/** Timed race shows laps completed alongside the total race time. */
export const RacePlanOptionsTimedRace: Story = {
  render: () => <OptionsStateStory timed options={[optionFixture(), optionFixture({ label: "2 stops · soft → medium → soft", deltaSeconds: 1.25, tags: ["fastest"], stints: [optionStint(9, "soft", "dry"), optionStint(19, "medium", "dry"), optionStint(28, "soft", "dry")], stopWindows: [{ earliest: 7, ideal: 9, latest: 11 }, { earliest: 17, ideal: 19, latest: 21 }], repairAtStop: [false, false] })]} />,
};

/** Fewer measured laps leaves the optimized time at low confidence. */
export const RacePlanOptionsFewLaps: Story = {
  render: () => <OptionsStateStory options={[optionFixture({ projection: { raceSeconds: 3815.1, laps: 28, stops: 1, pitSeconds: 21.35, marginSeconds: 6.2, confidence: "low", basis: "race-time" } })]} />,
};

/** Forecast-driven conditions are labelled per stint and can be overridden by the driver. */
export const RacePlanOptionsWetForecast: Story = {
  render: () => <OptionsStateStory options={[optionFixture({ label: "1 stop · inter → inter", conditionsSource: ["forecast", "forecast"], stints: [optionStint(14, "inter", "wet"), optionStint(28, "inter", "wet")] })]} />,
};

/** Server 422 max-limit failure blocks strategy generation with the pit-stop message. */
export const RacePlanOptionsLimitError: Story = {
  render: () => <OptionLimitErrorStory />,
};


function stopFixture(overrides: Partial<PitStopRecord> = {}): PitStopRecord {
  return {
    ordinal: 1, lap: 19, planStintIndex: 0,
    service: { fuelAdded: 52, tyresChanged: [true, true, true, true], energyAdded: null },
    fittedCompounds: ["medium", "medium", "medium", "medium"],
    tyreVerdict: [{ change: "match", compound: "match" }, { change: "match", compound: "match" }, { change: "match", compound: "match" }, { change: "match", compound: "match" }],
    plannedLap: 20,
    measured: { referenceLapSeconds: 90, inLapSeconds: 98, outLapSeconds: 107, inLapLossSeconds: 8, outLapLossSeconds: 17, stationarySeconds: 5, stationaryIn: "out-lap", totalLossSeconds: 25, referenceSource: "stint-median" },
    ...overrides,
  };
}

function snapshotFixture(overrides: Partial<RaceStrategySnapshot> = {}, executionOverrides: Partial<RacePlanExecution> = {}): RaceStrategySnapshot {
  const execution: RacePlanExecution = {
    sessionId, planId: activePlan.id, originalPlanId: activePlan.id, replacement: null, planUpdatedAt: activePlan.updatedAt, liveFinishLap: null,
    executionRevision: 3, currentPlanStintIndex: 1, stops: [stopFixture()], active: "re-anchored", activeFeasible: true, stopLimitExceeded: false,
    pitLaneEntries: [{ lap: 19, kind: "pit-stop", stationarySeconds: 5, lossSeconds: 25, stopOrdinal: 1 }], damage: null,
    remainingStopLaps: [39, 59], recalculated: null, boxSuggestion: null,
    ...executionOverrides,
  };
  return {
    sessionId, generatedAt: fixtureTimestamp, lap: 19, revision: 4, autoPlan: null,
    current: { fuel: 42, wear: [0.82, 0.82, 0.8, 0.8], fittedCompounds: ["medium", "medium", "medium", "medium"], tyreAgeLaps: [1, 1, 1, 1], wetness: "dry" },
    plan: activePlan, execution, options: [],
    limits: { minPitStops: 1, maxPitStops: null, stopsMade: 1 },
    pitStops: execution.stops, pitLaneEntries: execution.pitLaneEntries, damage: execution.damage,
    paceEvidence: {
      cells: [], pitTime: { inLapLossSeconds: 8, outLapLossSeconds: 17, laneLossSeconds: 0, serviceBaseSeconds: 5, fuelSecondsPerUnit: 0, tyreChangeSeconds: 0, energySecondsPerFraction: 0, serviceComposition: "sum", standardError: 0.5, stops: 1, source: "measured" },
      asOf: fixtureTimestamp, backfill: { pending: 0, done: true },
    },
    ...overrides,
  };
}

function panelStatus(snapshot: RaceStrategySnapshot): RaceStatusPanelProps["status"] {
  return { phase: "upcoming", state: "within", window: null, showPitWindow: false, stopsRemaining: snapshot.execution?.remainingStopLaps.length ?? null, provisional: false, reason: null, refuel: { visible: false, amount: null, unit: null } };
}

const damageBase: DamageState = {
  damaged: true, sinceLap: 17, channels: { "carDamage.front": 0.5 }, status: "measuring", costSecondsPerLap: null, costStandardError: null,
  lapsMeasured: 1, costToFlagSeconds: null, repairSeconds: null, repairSource: null, advice: null,
};

function eventFixture(id: number, lap: number, eventKey: StrategyEvent["eventKey"], payload: StrategyEvent["payload"], severity: StrategyEvent["severity"] = "info"): StrategyEvent {
  return { id, sessionId, lap, at: fixtureTimestamp, eventKey, severity, payload };
}

function LiveExecutionFixture({ snapshot }: { snapshot: RaceStrategySnapshot }) {
  const plan = snapshot.plan ?? activePlan;
  return <div className="max-w-2xl space-y-3">
    <div className="rounded-xl border border-app-border bg-app-surface p-3">
      <RaceStatusPanel pit={null} status={panelStatus(snapshot)} pitBadge={null} m={m} execution={snapshot.execution} plan={plan} limits={snapshot.limits} />
    </div>
    <LiveRacePlanPanel snapshot={snapshot} plan={plan} />
    <LiveDamageSection damage={snapshot.damage} />
    <StrategyEventList sessionId={snapshot.sessionId} testId="live-plan-events" itemTestId="live-plan-event" limit={8} />
    <RacePlanExecutionReview snapshot={snapshot} plan={plan} />
  </div>;
}

/** Live card after a stop one lap early: re-anchored progress and measured stop verdicts. */
export const LivePlanReanchored: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture()} />,
};

/** Recalculated plan offered with a box suggestion; adopt remains available until accepted. */
export const LivePlanRecalculated: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({}, {
    active: "planned", boxSuggestion: { lap: 23, gainSeconds: 4.2 }, recalculated: optionFixture({ label: "1 stop · medium → hard", deltaSeconds: -4.2 }),
  })} />,
};

/** Current plan is no longer feasible from the live state. */
export const LivePlanInfeasible: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({}, { activeFeasible: false })} />,
};

/** Off-plan early stop produced a replacement plan and notice with original link. */
export const LivePlanReplacement: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({}, { replacement: { planId: "replacement-plan", lap: 14, reason: "early-stop" } })} />,
};

/** Forza/AC Evo: tyre change and compound cannot be told, never off plan. */
export const LivePlanNotChecked: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({
    pitStops: [stopFixture({
      lap: 20, plannedLap: 20, service: { fuelAdded: 50, tyresChanged: [null, null, null, null], energyAdded: null },
      fittedCompounds: [null, null, null, null],
      tyreVerdict: [{ change: "not-checked", compound: "not-checked" }, { change: "not-checked", compound: "not-checked" }, { change: "not-checked", compound: "not-checked" }, { change: "not-checked", compound: "not-checked" }],
      measured: null,
    })],
    pitLaneEntries: [{ lap: 20, kind: "pit-stop", stationarySeconds: 5, lossSeconds: null, stopOrdinal: 1 }],
  })} />,
};

/** Session review: planned vs actual stops, wheel verdicts, per-stop losses and replacement plan. */
export const SessionPlanReview: Story = {
  render: () => <div className="max-w-3xl"><RacePlanExecutionReview plan={activePlan} snapshot={snapshotFixture({}, {
    stops: [stopFixture(), stopFixture({ ordinal: 2, lap: 78, plannedLap: 78, measured: null })],
    pitLaneEntries: [{ lap: 14, kind: "drive-through", stationarySeconds: 0, lossSeconds: 12.4, stopOrdinal: null }, { lap: 19, kind: "pit-stop", stationarySeconds: 5, lossSeconds: 25, stopOrdinal: 1 }],
    replacement: { planId: "replacement-plan", lap: 14, reason: "early-stop" },
  })} /></div>,
};

/** Damage reported by the sim, still gathering clean laps: no number, no advice. */
export const LiveDamageMeasuring: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({ damage: damageBase })} />,
};

/** Damage measured with a repair time from settings, repair shorter than the cost to the flag: repair at the next stop. */
export const LiveDamageRepairAtNextStop: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({
    damage: { ...damageBase, status: "measured", lapsMeasured: 2, costSecondsPerLap: 1.8, costStandardError: 0.2, costToFlagSeconds: 54, repairSeconds: 25, repairSource: "settings", advice: "repair-at-next-stop" },
  })} />,
};

/** Damage measured with no repair time known: cost shown, no advice. */
export const LiveDamageNoRepairTime: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({
    damage: { ...damageBase, status: "measured", lapsMeasured: 3, costSecondsPerLap: 0.4, costStandardError: 0.1, costToFlagSeconds: 12, repairSeconds: null, repairSource: null, advice: null },
  })} />,
};

/** Damage costing more than a repair stop: box to repair, measured repair time. */
export const LiveDamageBoxToRepair: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({
    damage: { ...damageBase, status: "measured", lapsMeasured: 4, costSecondsPerLap: 3.2, costStandardError: 0.3, costToFlagSeconds: 128, repairSeconds: 20, repairSource: "measured", advice: "box-to-repair" },
  })} />,
};

/** Strategy event list, newest first on the live card and in full in session review. */
export const StrategyEventsList: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture()} />,
  parameters: {
    fixture: {
      ...fullFixture(),
      events: [
      eventFixture(1, 14, "pit-stop", { lap: 14, ordinal: 1 }),
      eventFixture(2, 14, "off-plan", { reason: "early-stop" }, "warning"),
      eventFixture(3, 14, "replacement-plan-created", { planId: "replacement-plan", reason: "early-stop", nextStopLap: 39, projectedFinishSeconds: 3600 }, "warning"),
      eventFixture(4, 16, "drive-through", { lap: 16, stationarySeconds: 0, penaltySeconds: 5 }, "warning"),
      eventFixture(5, 17, "damage-detected", { sinceLap: 17, channelsDamaged: 1 }, "warning"),
      eventFixture(6, 19, "damage-measured", { sinceLap: 17, costSecondsPerLap: 1.8, costStandardError: 0.2, lapsMeasured: 2 }),
      eventFixture(7, 19, "repair-advice", { advice: "repair-at-next-stop", repairSeconds: 25, costToFlagSeconds: 54 }),
      eventFixture(8, 20, "conditions-changed", { from: "dry", to: "damp" }),
    ],
    },
  },
};

const pitPacket: TelemetryPacket = { ...fakeAccPacket, carId, trackId, LapNumber: 14 };

function liveStrategy(persistence: LiveStrategy["persistence"]): LiveStrategy {
  return {
    sessionId,
    driverKey,
    stintId: "stint-2",
    revision: 1,
    historyRevision: 0,
    fuel: metricRate(2.9, "L/lap", "current-stint"),
    tires: [0, 1, 2, 3].map(() => metricRate(0.0042, "wearFraction/lap", "current-stint")) as LiveStrategy["tires"],
    baseline: null,
    persistence,
  };
}

function openPitTimeline(canvasElement: HTMLElement) {
  return userEvent.click(within(canvasElement).getByRole("button", { name: "Open strategy timeline" }));
}

/** Live pit estimate with an active race plan: plan status and adherence alongside fuel and tire estimates. */
export const PitEstimateWithActivePlan: Story = {
  render: () => <PitEstimate packet={pitPacket} pit={fakePit} />,
};

/** Live pit estimate with no active race plan: estimates only, no plan or adherence panels. */
export const PitEstimateNoActivePlan: Story = {
  parameters: { fixture: { ...fullFixture(), activePlans: [] } satisfies Fixture },
  render: () => <PitEstimate packet={pitPacket} pit={fakePit} />,
};

/** Fuel-only pit data: no tire estimates, pit limited by fuel. */
export const PitEstimateFuelOnly: Story = {
  render: () => <PitEstimate packet={pitPacket} pit={fakeFuelOnlyPit} />,
};

/** No pit data yet: widget shows its waiting state. */
export const PitEstimateWaiting: Story = {
  render: () => <PitEstimate packet={pitPacket} pit={null} />,
};

/** Pit timeline dialog opened from the live widget. */
export const PitEstimateDialogOpen: Story = {
  render: () => <PitEstimate packet={pitPacket} pit={{ ...fakePit, strategy: liveStrategy("ok") }} />,
  play: async ({ canvasElement }) => {
    await openPitTimeline(canvasElement);
    await expect(await within(document.body).findByRole("dialog")).toBeVisible();
  },
};

/** Pit timeline dialog on a phone-sized viewport. */
export const PitEstimateDialogOpenMobile: Story = {
  ...PitEstimateDialogOpen,
  parameters: { viewport: { defaultViewport: "iphone14" } },
};

/** Strategy history could not be saved: the dialog shows the persistence error alert. */
export const PitEstimatePersistenceError: Story = {
  render: () => <PitEstimate packet={pitPacket} pit={{ ...fakePit, strategy: liveStrategy("error") }} />,
  play: async ({ canvasElement }) => {
    await openPitTimeline(canvasElement);
    const dialog = await within(document.body).findByRole("dialog");
    await expect(await within(dialog).findByTestId("strategy-persistence-error")).toBeVisible();
  },
};

const liveView = (lapNumber: number, overrides: Partial<LiveTelemetryView> = {}): LiveTelemetryView => ({
  ...fakeAllDataTelemetryView, simulator: gameId, sessionId, identity: { ...fakeAllDataTelemetryView.identity, carId, trackId, performanceIndex: undefined },
  timing: { ...fakeAllDataTelemetryView.timing, lapNumber, lapFraction: 0.4 }, race: { pitStatus: "out" }, ...overrides,
});
const livePit = (overrides: Partial<LivePitData> = {}): LivePitData => ({ ...fakePit, raceLapsRemaining: null, raceLapsRemainingSource: null, raceTimeLeftSeconds: null, ...overrides });
const secondStint = snapshotFixture({}, { remainingStopLaps: [40, 60] });
const lastStint = snapshotFixture({}, { currentPlanStintIndex: 3, remainingStopLaps: [] });

/** The live page's strategy cards in the page's places, fed by one strategy snapshot. */
function LiveCards({ view, pit, snapshot = null }: { view: LiveTelemetryView; pit: LivePitData | null; snapshot?: RaceStrategySnapshot | null }) {
  useEffect(() => {
    telemetryStore.actions.clearTelemetry();
    if (snapshot) telemetryStore.actions.setRaceStrategySnapshot(snapshot);
    return () => telemetryStore.actions.clearTelemetry();
  }, [snapshot]);
  return <div className="@container/workspace grid gap-3.5">
    <RacePlanControls view={view} pit={pit} />
    <div className="grid gap-3.5 @min-[768px]/workspace:h-52 @min-[768px]/workspace:grid-cols-[20rem_minmax(0,1fr)]">
      <PitCallCard view={view} pit={pit} />
      <RaceTimelineCard view={view} pit={pit} />
    </div>
  </div>;
}

export const LiveBeforeStop: Story = { render: () => <LiveCards view={liveView(33)} pit={livePit()} snapshot={secondStint} /> };
export const LivePitThisLap: Story = { render: () => <LiveCards view={liveView(40)} pit={livePit()} snapshot={secondStint} /> };
export const LiveInPits: Story = { render: () => <LiveCards view={liveView(40, { race: { pitStatus: "in_pit" } })} pit={livePit()} snapshot={secondStint} /> };
export const LiveLastStint: Story = { render: () => <LiveCards view={liveView(66)} pit={livePit()} snapshot={lastStint} /> };
export const LiveFuelShort: Story = { render: () => <LiveCards view={liveView(66)} pit={livePit({ fuelLapsRemaining: 8.2 })} snapshot={lastStint} /> };
export const LiveNoPlan: Story = { render: () => <LiveCards view={liveView(14)} pit={fakePit} /> };
export const LivePractice: Story = { render: () => <LiveCards view={liveView(4, { session: { type: "Practice" } })} pit={livePit()} /> };
/** The on-screen timeline at the height of the Race starter layout. */
const LowTimeline = ({ pit }: { pit: LivePitData }) => <div className="w-[1874px] overflow-hidden bg-app-bg [container:workspace/size]" style={{ height: 120 }}><RaceTimelineCard view={liveView(9, { simulator: "lmu" })} pit={pit} flush /></div>;
const lowTimelinePit: LivePitData = { ...livePit(), fuelLapsRemaining: 27, tireEstimates: { ...livePit().tireEstimates, toCliff: [16, 18, 18, 18], toDead: [62, 64, 64, 64] } };
export const TimelineLow: Story = { render: () => <LowTimeline pit={lowTimelinePit} /> };
export const TimelineLowCloseLimits: Story = { render: () => <LowTimeline pit={{ ...lowTimelinePit, fuelLapsRemaining: 10, tireEstimates: { ...lowTimelinePit.tireEstimates, toCliff: [9, 12, 12, 12], toDead: [11, 13, 13, 13] } }} /> };
export const LiveFuelNotSent: Story = {
  render: () => <LiveCards view={liveView(33, { fuel: {}, tires: {} })} pit={livePit({ fuelLapsRemaining: null, pitInLaps: null, limitedBy: null })} snapshot={secondStint} />,
};
const fuelAndTires = (view: LiveTelemetryView, pit: LivePitData) => <div className="@container/workspace"><div className="h-52"><FuelAndTiresCard view={view} pit={pit} /></div></div>;
export const LiveFuelAndTires: Story = { render: () => fuelAndTires(liveView(33), livePit()) };
export const LiveFuelAndTiresNotSent: Story = { render: () => fuelAndTires(liveView(33, { fuel: {} }), livePit({ fuelLapsRemaining: null, pitInLaps: null, limitedBy: null })) };
export const LivePhone: Story = { ...LiveBeforeStop, parameters: { viewport: { defaultViewport: "iphone14" } } };

const autoPlanBase = { reason: null, missing: [], measuredLaps: { fuel: 0, tires: 0 }, lockAtMeasuredLaps: 3, planId: null, generatedLap: null } satisfies Omit<AutoRacePlanStatus, "state">;

/** Automatic plan waiting for measured laps: one line of text. */
export const AutoPlanWaiting: Story = {
  render: () => <div className="max-w-2xl"><AutoPlanStatusText autoPlan={{ ...autoPlanBase, state: "waiting", reason: "evidence", measuredLaps: { fuel: 1, tires: 0 } }} /></div>,
};

/** Automatic plan waiting for the game to report race length. */
export const AutoPlanWaitingRaceLength: Story = {
  render: () => <div className="max-w-2xl"><AutoPlanStatusText autoPlan={{ ...autoPlanBase, state: "waiting", reason: "race-length" }} /></div>,
};

/** Automatic plan that failed to find a feasible plan. */
export const AutoPlanFailed: Story = {
  render: () => <div className="max-w-2xl"><AutoPlanStatusText autoPlan={{ ...autoPlanBase, state: "failed", reason: "no-feasible-plan" }} /></div>,
};

/** Automatic plans switched off in Settings. */
export const AutoPlanDisabled: Story = {
  render: () => <div className="max-w-2xl"><AutoPlanStatusText autoPlan={{ ...autoPlanBase, state: "disabled" }} /></div>,
};

/** Session type is not a race. */
export const AutoPlanUnavailable: Story = {
  render: () => <div className="max-w-2xl"><AutoPlanStatusText autoPlan={{ ...autoPlanBase, state: "unavailable", reason: "not-race" }} /></div>,
};

/** Provisional automatic plan: Auto badge, update line, Keep plan and Choose plan. */
export const AutoPlanProvisional: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({
    plan: { ...activePlan, origin: "auto" },
    autoPlan: { ...autoPlanBase, state: "provisional", planId: activePlan.id, measuredLaps: { fuel: 2, tires: 2 }, generatedLap: 2 },
  })} />,
};

/** Locked automatic plan: Auto badge stays, update line gone. */
export const AutoPlanLocked: Story = {
  render: () => <LiveExecutionFixture snapshot={snapshotFixture({
    plan: { ...activePlan, origin: "auto" },
    autoPlan: { ...autoPlanBase, state: "locked", planId: activePlan.id, measuredLaps: { fuel: 3, tires: 3 }, generatedLap: 3 },
  })} />,
};
