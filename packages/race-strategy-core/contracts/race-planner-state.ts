import type { FuelDisplay } from "@raceiq/shared/games/telemetry";
import type { PacketUnit } from "@raceiq/shared/games/types";
import type { StrategyFuelUnit } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import type { AdaptivePitWindow, StrategyAdherenceModel } from "./strategy-adherence";

export type RaceStatusPhase = "pit-window" | AdaptivePitWindow["state"];
export type RacePlannerFuelUnit = StrategyFuelUnit | "percent";

export interface RaceStatusRefuelState {
  visible: boolean;
  amount: number | null;
  unit: StrategyFuelUnit | null;
}

export interface RaceStatusState {
  phase: RaceStatusPhase;
  state: StrategyAdherenceModel["state"] | null;
  window: AdaptivePitWindow | null;
  showPitWindow: boolean;
  stopsRemaining: number | null;
  provisional: boolean;
  reason: AdaptivePitWindow["reason"] | null;
  refuel: RaceStatusRefuelState;
}

export interface RacePlannerFuelState {
  startingFuel: number | null;
  currentFuel: number | null;
  unit: RacePlannerFuelUnit;
}

export interface RacePlannerProgress {
  index: number;
  currentStint: RacePlan["stints"][number] | null;
  nextStint: RacePlan["stints"][number] | null;
  finished: boolean;
}

export interface RacePlannerFuelInput {
  raw: number | null;
  available: boolean;
  display: FuelDisplay;
  capacity: number | null;
  hasCapacity: boolean;
}

export interface RacePlannerStateInput {
  plan: RacePlan | null;
  model: StrategyAdherenceModel | null;
  currentLap: number | null;
  fuel: RacePlannerFuelInput;
  packetUnit: PacketUnit;
}

export interface RacePlannerState {
  progress: RacePlannerProgress;
  status: RaceStatusState;
  fuel: RacePlannerFuelState;
}
