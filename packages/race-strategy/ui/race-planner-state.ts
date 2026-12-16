import type { PacketUnit } from "@raceiq/shared/games/types";
import type { RacePlan } from "../contracts/race-plan";
import type { RacePlannerFuelInput, RacePlannerFuelState, RacePlannerProgress, RacePlannerState, RacePlannerStateInput, RaceStatusState } from "../contracts/race-planner-state";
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

function statusState(plan: RacePlan | null, model: RacePlannerStateInput["model"], progress: RacePlannerProgress): RaceStatusState {
  const window = model?.window ?? null;
  const phase = window?.state ?? "pit-window";
  const stopsRemaining = window?.stopsRemaining ?? null;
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

export function deriveRacePlannerState(input: RacePlannerStateInput): RacePlannerState {
  const progress = input.plan ? racePlanProgress(input.plan, input.currentLap) : { index: -1, currentStint: null, nextStint: null, finished: false };
  return {
    progress,
    status: statusState(input.plan, input.model, progress),
    fuel: fuelState(input.plan, input.fuel, input.packetUnit),
  };
}
