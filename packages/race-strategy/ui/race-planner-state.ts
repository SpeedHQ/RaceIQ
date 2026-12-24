import type { PacketUnit } from "@raceiq/shared/games/types";
import type { RacePlan } from "@raceiq/race-strategy-core/contracts/race-plan";
import { upcomingStopLaps, type RacePlanExecution } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import type { RacePlannerFuelInput, RacePlannerFuelState, RacePlannerProgress, RacePlannerState, RacePlannerStateInput, RaceStatusState } from "@raceiq/race-strategy-core/contracts/race-planner-state";
import { planRefuelAtStop, racePlanProgress } from "./race-plan-projection";

export function planFuelRemaining(plan: RacePlan, fuel: RacePlannerFuelInput, packetUnit: PacketUnit): number | null {
  if (!fuel.available || fuel.raw === null) return null;
  const raw = fuel.raw;
  const fractionPacket = packetUnit === "fraction";
  if (plan.fuelUnit === "L") {
    if (!fractionPacket) return raw;
    return fuel.hasCapacity && fuel.capacity !== null ? raw * fuel.capacity : null;
  }
  if (fractionPacket) return raw;
  return fuel.hasCapacity && fuel.capacity !== null ? raw / fuel.capacity : null;
}

function fuelState(plan: RacePlan | null, fuel: RacePlannerFuelInput, packetUnit: PacketUnit): RacePlannerFuelState {
  if (plan) return {
    startingFuel: plan.stints[0]?.startFuel ?? null,
    currentFuel: planFuelRemaining(plan, fuel, packetUnit),
    unit: plan.fuelUnit,
  };
  return {
    startingFuel: null,
    currentFuel: fuel.available ? fuel.display.amount : null,
    unit: fuel.display.unit === "L" ? "L" : "percent",
  };
}

function statusState(plan: RacePlan | null, model: RacePlannerStateInput["model"], progress: RacePlannerProgress, execution: RacePlanExecution | null): RaceStatusState {
  const window = model?.window ?? null;
  const phase = progress.finished ? "finish" : window?.state ?? "pit-window";
  const stopsRemaining = execution ? upcomingStopLaps(execution).length : window?.stopsRemaining ?? null;
  const nextStintIndex = progress.index >= 0 && !progress.finished && progress.nextStint !== null ? progress.index : null;
  const refuelVisible = plan !== null && nextStintIndex !== null && stopsRemaining !== 0 && phase !== "finish";
  const pitNeeded = phase !== "finish" && (stopsRemaining == null || stopsRemaining > 0);
  return {
    phase,
    state: model?.state ?? null,
    window,
    showPitWindow: pitNeeded && (phase === "pit-window" || phase === "upcoming" || phase === "open"),
    stopsRemaining,
    provisional: window?.basis === "plan",
    reason: window?.reason ?? null,
    refuel: {
      visible: refuelVisible,
      amount: refuelVisible && plan !== null && nextStintIndex !== null ? planRefuelAtStop(plan, nextStintIndex) : null,
      unit: refuelVisible && plan !== null ? plan.fuelUnit : null,
    },
  };
}

function executionProgress(plan: RacePlan, execution: RacePlanExecution, currentLap: number | null): RacePlannerProgress {
  const index = plan.stints.length === 0 ? -1 : Math.max(0, Math.min(execution.currentPlanStintIndex, plan.stints.length - 1));
  const currentStint = index >= 0 ? plan.stints[index] ?? null : null;
  const nextStint = plan.stints[index + 1] ?? null;
  const finished = nextStint == null && upcomingStopLaps(execution).length === 0 && currentStint != null && currentLap != null && currentLap >= currentStint.endLap;
  return { index, currentStint, nextStint, finished };
}

export function deriveRacePlannerState(input: RacePlannerStateInput & { execution?: RacePlanExecution | null }): RacePlannerState {
  const execution = input.execution ?? null;
  const progress = input.plan
    ? input.execution !== undefined
      ? execution ? executionProgress(input.plan, execution, input.currentLap) : { index: -1, currentStint: null, nextStint: null, finished: false }
      : racePlanProgress(input.plan, input.currentLap)
    : { index: -1, currentStint: null, nextStint: null, finished: false };
  return {
    progress,
    status: statusState(input.plan, input.model, progress, execution),
    fuel: fuelState(input.plan, input.fuel, input.packetUnit),
  };
}
