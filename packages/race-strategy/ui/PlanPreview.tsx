import { useId } from "react";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import { EMPTY_RACE_FINISH } from "@raceiq/shared/racing/live/race-finish";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import type { RacePlan, RacePlanBaseline, RacePlanInput, RacePlanStint, RacePlanStintInput } from "@raceiq/shared/racing/strategy/race-plan";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { useCatalogLabels } from "./catalog-labels";
import { derivePlanOverview, wheels } from "./plan-overview";
import { projectRacePlan } from "./race-plan-projection";
import { PlanSummary } from "./PlanSummary";
import { PlanTimeline } from "./PlanTimeline";
import { buildStrategyTimeline, StrategyHorizonSection, StrategyTireReadingsTable, type TireReading } from "./StrategyTimelineVisuals";
import { useStrategyFormat } from "./strategy-format";

type PreviewPlan = RacePlanInput | RacePlan;

function fuelText(unit: PreviewPlan["fuelUnit"], value: number, m: RaceStrategyMessages) {
  return unit === "tankFraction" ? `${(value * 100).toFixed(1)}${m.race_plan_unit_percent()}` : `${value.toFixed(1)} ${m.race_plan_unit_litres()}`;
}

function evidenceForStint(stint: RacePlanStintInput, baseline: RacePlanBaseline | null): StintSummary | RacePlanBaseline | null {
  const planned = stint as Partial<RacePlanStint>;
  if (planned.evidence) return planned.evidence;
  if (planned.baseline) return planned.baseline;
  return baseline;
}

function rateText(rate: MetricRate, strategyRateText: (value: MetricRate) => string): string | null {
  return rate.value == null || !Number.isFinite(rate.value) ? null : strategyRateText(rate);
}

export function PlanPreview({ plan, baseline = null, evidenceFor: providedEvidenceFor, anchorId }: {
  plan: PreviewPlan;
  baseline?: RacePlanBaseline | null;
  evidenceFor?: (stint: RacePlanStintInput) => StintSummary | RacePlanBaseline | null;
  anchorId?: (index: number) => string;
}) {
  const evidenceFor = providedEvidenceFor ?? ((stint: RacePlanStintInput) => evidenceForStint(stint, baseline));
  const { displaySettings } = useSettings();
  const { strategyRateText } = useStrategyFormat();
  const { carLabel, trackLabel } = useCatalogLabels(plan.gameId);
  const titleId = useId();
  const thresholds = (compound: string) => getTireThresholds(displaySettings.tireThresholdOverrides ?? {}, plan.gameId, compound);
  const forecasts = projectRacePlan(
    { gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, pi: plan.pi, fuelUnit: plan.fuelUnit, generation: plan.generation, stints: plan.stints },
    (stint) => evidenceFor(stint),
    thresholds,
  );
  const overview = derivePlanOverview(forecasts, plan.totalLaps);
  const endLaps = plan.stints.map((stint) => stint.endLap);
  const firstStint = plan.stints[0];
  const firstForecast = forecasts[0];
  const firstEvidence = firstStint ? evidenceFor(firstStint) : null;
  const source = firstEvidence && "fuel" in firstEvidence ? firstEvidence : baseline;
  const fuelRate = firstForecast && firstForecast.laps > 0 && firstForecast.consumed != null ? firstForecast.consumed / firstForecast.laps : null;
  const fuelAmount = firstStint?.startFuel ?? null;
  const fuelLaps = fuelAmount != null && fuelRate != null && fuelRate > 0 ? fuelAmount / fuelRate : null;
  const tires: TireReading[] = (firstForecast?.tires ?? []).map((tire, index) => ({
    label: wheels[index]!,
    health: tire.health == null ? null : 100,
    healthColor: "text-status-success",
    wearPerLap: source ? rateText(source.tires[index]!, strategyRateText) : null,
    toCliff: tire.cliffLaps,
    toDead: tire.deadLaps,
    cliffPct: tire.cliffPct,
    deadPct: tire.deadPct,
  }));
  const toCliff = tires.map((tire) => tire.toCliff);
  const toDead = tires.map((tire) => tire.toDead);
  const wearRates = source ? source.tires.map((tire) => tire.value ?? 0) : [0, 0, 0, 0];
  const firstStintEnd = firstStint?.endLap ?? 1;
  const pit: LivePitData | null = firstStint && firstForecast ? {
    ...EMPTY_RACE_FINISH,
    fuelPerLap: fuelRate ?? 0,
    fuelLapsRemaining: fuelLaps,
    currentLapFuelUsed: firstForecast.consumed ?? 0,
    tireLapsToBad: firstForecast.tires.some((tire) => tire.cliffLaps != null) ? Math.min(...firstForecast.tires.map((tire) => tire.cliffLaps ?? Number.POSITIVE_INFINITY)) : null,
    tireLapsToCritical: firstForecast.tires.some((tire) => tire.deadLaps != null) ? Math.min(...firstForecast.tires.map((tire) => tire.deadLaps ?? Number.POSITIVE_INFINITY)) : null,
    tireEstimates: { toCliff: [toCliff[0] ?? null, toCliff[1] ?? null, toCliff[2] ?? null, toCliff[3] ?? null], toDead: [toDead[0] ?? null, toDead[1] ?? null, toDead[2] ?? null, toDead[3] ?? null], wearPerLap: [wearRates[0] ?? 0, wearRates[1] ?? 0, wearRates[2] ?? 0, wearRates[3] ?? 0] },
    tireWearPerLap: Math.max(...wearRates.map((rate) => rate ?? 0), 0),
    pitInLaps: Math.max(0, firstStintEnd - 1),
    limitedBy: firstForecast.fuelWarning ? "fuel" : firstForecast.tires.some((tire) => tire.health != null && tire.health <= tire.cliffPct) ? "tires" : null,
    trackLength: 0,
    estimateSource: source ? "history" : null,
    cliffPct: firstForecast.tires[0]?.cliffPct ?? 0,
    deadPct: firstForecast.tires[0]?.deadPct ?? 0,
    tireLapsRemaining: null,
  } : null;
  const line = buildStrategyTimeline(1, fuelLaps, tires, Math.max(1, plan.totalLaps - 1));
  return <section data-testid="race-plan-preview" aria-labelledby={`${titleId}-title`} className="min-w-0 space-y-4 rounded-2xl border border-app-border bg-app-bg p-4 sm:p-5">
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-app-border pb-3">
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-app-accent">{m.race_plan_title()}</p>
        <h3 id={`${titleId}-title`} className="mt-1 break-words text-xl font-semibold tracking-tight">{plan.name.trim() || m.race_plan_generate()}</h3>
        <p className="mt-0.5 break-words text-app-detail text-app-text-muted">{carLabel(plan.carId)} / {trackLabel(plan.trackId)}</p>
      </div>
      <span className="shrink-0 rounded-full border border-app-accent/60 px-2.5 py-1 text-xs font-semibold text-app-accent">{m.race_plan_summary_stops()} · {overview.stops}</span>
    </header>
    <PlanSummary overview={overview} timed={plan.raceLength?.mode === "time"} fuelText={(value) => fuelText(plan.fuelUnit, value, m)} auto={"origin" in plan && plan.origin === "auto"} />
    <PlanTimeline endLaps={endLaps} forecasts={forecasts} anchorId={anchorId ?? ((index) => `${titleId}-stint-${index}`)} readOnly={!anchorId} />
    <StrategyHorizonSection titleId={titleId} pit={pit} line={line} m={m} />
    {tires.length > 0 && <StrategyTireReadingsTable titleId={titleId} tires={tires} m={m} />}
  </section>;
}
