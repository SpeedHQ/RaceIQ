import { useId, useMemo } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import type { FourWheels, LiveStrategy } from "@raceiq/shared/racing/live/strategy";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { useSessionRaceStrategy } from "./race-plans";
import { useRaceStrategySnapshot } from "./live-strategy-queries";
import { RacePlanExecutionReview } from "./RacePlanExecutionReview";
import { AutoPlanBadge } from "./AutoPlanBadge";
import { usePitEstimatePage, useStrategyStints } from "./stint-strategy";
import { buildStrategyAdherence, resolveSessionAdherenceCheckpoints } from "./strategy-adherence-model";
import { StrategyAdherence } from "./StrategyAdherence";
import { supportsRaceRefueling } from "@raceiq/race-strategy-core/contracts/race-rules";
import { upcomingStopLaps } from "@raceiq/shared/racing/strategy/race-time-strategy";

const NO_WEAR: FourWheels<number | null> = [null, null, null, null];

function wearSnapshot(wear: FourWheels<number | null> | undefined): FourWheels<number | null> {
  return (wear ?? NO_WEAR).map((value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null) as FourWheels<number | null>;
}

export function SessionRaceStrategy({ gameId, sessionId, laps }: { gameId: GameId; sessionId: number; laps: readonly LapMeta[] }) {
  const titleId = useId();
  const { displaySettings } = useSettings();
  const query = useSessionRaceStrategy(gameId, sessionId);
  const snapshotQuery = useRaceStrategySnapshot(gameId, sessionId);
  const liveSnapshot = snapshotQuery.data ?? null;
  const saved = query.data?.strategy ?? null;
  const plan = saved?.plan ?? null;
  const driverKey = saved?.driverKey ?? null;
  const evidenceSessionId = plan ? sessionId : null;
  const stintsQuery = useStrategyStints(gameId, evidenceSessionId);
  const historyQuery = usePitEstimatePage(gameId, evidenceSessionId, driverKey, null, true);
  const stints = useMemo(() => (stintsQuery.data?.stints ?? [])
    .filter((stint) => stint.driverKey === driverKey && stint.sessionId === sessionId)
    .sort((a, b) => a.ordinal - b.ordinal), [stintsQuery.data?.stints, driverKey, sessionId]);
  const latestStint = stints.at(-1) ?? null;
  const lapOffset = 1 - (getGame(gameId).telemetry.lapNumberBase ?? 1);
  const normalizedLaps = useMemo(() => laps
    .filter((lap) => lap.sessionId === sessionId)
    .map((lap) => ({ id: lap.id, sessionId: lap.sessionId, lapNumber: lap.lapNumber + lapOffset })), [laps, sessionId, lapOffset]);
  const finalLap = useMemo(() => normalizedLaps.reduce<number | null>((latest, lap) =>
    Number.isInteger(lap.lapNumber) && lap.lapNumber > 0 && (latest === null || lap.lapNumber > latest) ? lap.lapNumber : latest, null), [normalizedLaps]);
  const checkpoints = useMemo(() => plan && driverKey ? resolveSessionAdherenceCheckpoints({
    plan, sessionId, driverKey, estimates: historyQuery.data?.estimates ?? [], laps: normalizedLaps,
  }) : [], [plan, sessionId, driverKey, historyQuery.data?.estimates, normalizedLaps]);
  const thresholds = useMemo(() => (latestStint?.compounds ?? [null, null, null, null]).map((compound) =>
    getTireThresholds(displaySettings.tireThresholdOverrides ?? {}, gameId, compound ?? "default"),
  ) as FourWheels<TireThresholds>, [latestStint?.compounds, displaySettings.tireThresholdOverrides, gameId]);
  const latestEstimate = historyQuery.data?.estimates[0] ?? null;
  const snapshot = latestEstimate?.sourceSnapshot ?? null;
  const fuelRemaining = plan && snapshot && snapshot.fuelUnit === plan.fuelUnit && typeof snapshot.fuelRemaining === "number"
    && Number.isFinite(snapshot.fuelRemaining) && snapshot.fuelRemaining >= 0 ? snapshot.fuelRemaining : null;
  const tireWear = wearSnapshot(snapshot?.wear);
  const fuelCapacity = plan?.fuelUnit === "tankFraction" ? 1 : plan?.generation?.fuelCapacity ?? null;
  const liveStrategy = useMemo<LiveStrategy | null>(() => plan && driverKey && latestStint ? {
    sessionId, driverKey, stintId: latestStint.id, revision: latestStint.revision, historyRevision: 0,
    fuel: latestStint.fuel, tires: latestStint.tires, baseline: null, persistence: "ok",
  } : null, [plan, driverKey, latestStint, sessionId]);
  const model = useMemo(() => {
    if (!plan || !latestStint || !liveStrategy || finalLap === null) return null;
    return buildStrategyAdherence({
      plan, currentLap: finalLap + 1, lapFraction: 0, fuelRemaining, fuelUnit: plan.fuelUnit, fuelCapacity, tireWear,
      virtualEnergy: null, strategy: liveStrategy, currentStint: latestStint, checkpoints, thresholds,
      evidenceLoading: false, evidenceError: false,
    });
  }, [plan, latestStint, liveStrategy, finalLap, fuelRemaining, fuelCapacity, tireWear, checkpoints, thresholds]);
  const reviewable = liveSnapshot != null && (liveSnapshot.execution != null || liveSnapshot.pitStops.length > 0 || liveSnapshot.pitLaneEntries.length > 0 || liveSnapshot.plan != null);
  if ((!plan || !model) && !reviewable) return null;
  const displayedName = liveSnapshot?.plan?.name ?? plan?.name;
  return <section data-testid="session-race-strategy" aria-labelledby={titleId} className="border-t border-app-border p-4 space-y-2">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id={titleId} className="text-sm font-semibold text-app-text">{m.race_plan_title()}</h2>
      {displayedName && <div className="flex min-w-0 items-center gap-2">
        {(liveSnapshot?.plan ?? plan)?.origin === "auto" && <AutoPlanBadge />}
        <p className="truncate text-xs font-medium text-app-text-muted">{displayedName}</p>
      </div>}
    </div>
    {plan && model && <StrategyAdherence
      model={model}
      currentLap={model.currentPosition}
      currentFuelUnit={plan.fuelUnit === "L" ? " L" : "%"}
      historyRecent={!!historyQuery.data?.nextCursor}
      historyWarning={stintsQuery.isError || historyQuery.isError}
      usesFuel={supportsRaceRefueling(gameId)}
      testId="session-strategy-adherence"
      windowTestId="session-strategy-adherence-window"
      remainingStopLaps={upcomingStopLaps(liveSnapshot?.execution)}
    />}
    {reviewable && liveSnapshot && <RacePlanExecutionReview snapshot={liveSnapshot} plan={liveSnapshot.plan ?? plan} showAutoBadge={!displayedName} />}
  </section>;
}
