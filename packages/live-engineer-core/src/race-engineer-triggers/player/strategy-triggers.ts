import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { RaceEngineerTriggerDraftV1, RaceEngineerTriggerFunction, RaceEngineerTriggerInputV1 } from "../contracts";
import type { PreviousValueState } from "../common";
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const draft = (eventKey: string, severity: RaceEngineerTriggerDraftV1["severity"], payload: Record<string, RaceEngineerTriggerDraftV1["payload"][string]>, evidence: readonly TelemetryVariableId[]): RaceEngineerTriggerDraftV1 => ({ eventKey, severity, payload, evidenceSemanticIds: evidence });
export const triggerPitStops: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => { const current = input.frame.ok("race.pit-status"); if (!state.armed) { state.armed = true; state.previous = current; return null; } const previous = state.previous; state.previous = current; if (current === undefined || previous === undefined || Object.is(current, previous)) return null; const isPit = (value: unknown) => value === true || value === 1 || value === "pit" || value === "in-pit" || value === "pit_lane" || value === "in_pit" || value === "pit-stall"; const wasPit = isPit(previous), nowPit = isPit(current); if (wasPit === nowPit) return null; return draft(nowPit ? "pit-entry" : "pit-exit", "info", { status: nowPit ? "in-pit" : "out-of-pit" }, ["race.pit-status"]); };
type FuelState = PreviousValueState & { previousFuel?: number; lowLatched?: boolean; criticalLatched?: boolean; pitAfterLap?: number; advisedLap?: number };
export const triggerFuel: RaceEngineerTriggerFunction<FuelState> = (input, state) => {
  const lapsOnly = input.frame.simulator === "f1-2025" || input.frame.simulator === "fm-2023";
  const value = lapsOnly ? input.frame.ok("fuel.laps-remaining") : input.frame.ok("fuel.remaining-volume");
  const perLap = input.frame.ok("fuel.fuel-per-lap");
  if (!lapsOnly) {
    const laps = finite(value) && value >= 0 && finite(perLap) && perLap > 0 ? value / perLap : NaN;
    if (!finite(laps)) {
      state.armed = false;
      state.lowLatched = undefined;
      state.criticalLatched = undefined;
      state.pitAfterLap = undefined;
      state.advisedLap = undefined;
      return null;
    }
    if (!state.armed) {
      state.armed = true;
      state.previous = value;
      state.previousFuel = finite(value) ? value : undefined;
      state.lowLatched = laps < 2;
      state.criticalLatched = laps < 1;
      return null;
    }
  }
  if (!state.armed) {
    state.armed = true;
    state.previous = value;
    state.previousFuel = finite(value) ? value : undefined;
    return null;
  }
  if (!finite(value)) return null;
  const laps = lapsOnly ? value : finite(perLap) && perLap > 0 ? value / perLap : NaN;
  state.previous = value;
  state.previousFuel = value;
  const lap = input.frame.hasFresh("timing.lap-number") ? input.frame.ok("timing.lap-number") : undefined;
  if (state.pitAfterLap !== undefined && (laps >= 1 || input.context.pit || !finite(lap) || lap < state.pitAfterLap)) {
    state.pitAfterLap = undefined;
  }
  if (state.advisedLap !== undefined && (input.context.pit || lap !== state.advisedLap || laps >= 1)) state.advisedLap = undefined;
  if (laps >= 2) {
    state.lowLatched = false;
    state.criticalLatched = false;
    return null;
  }
  const evidence = lapsOnly ? ["fuel.laps-remaining"] as const : ["fuel.remaining-volume", "fuel.fuel-per-lap"] as const;
  if (laps < 1 && !state.criticalLatched) {
    state.criticalLatched = true;
    state.lowLatched = true;
    if (input.frame.simulator === "fm-2023" && !input.context.pit && finite(lap)) state.pitAfterLap = lap;
    return draft("fuel-critical", "critical", lapsOnly ? { remainingLaps: laps } : { remainingLaps: laps, remainingVolume: value, fuelPerLap: perLap as number }, evidence);
  }
  if (finite(lap) && state.pitAfterLap !== undefined && lap > state.pitAfterLap) {
    const crossedLine = lap === state.pitAfterLap + 1;
    state.pitAfterLap = undefined;
    if (crossedLine) {
      state.advisedLap = lap;
      return draft("pit-this-lap", "warning", { lap, remainingLaps: laps }, [...evidence, "timing.lap-number"]);
    }
  }
  const distance = input.context.distanceToPitEntryM;
  if (state.advisedLap !== undefined && finite(distance) && distance <= 200) {
    state.advisedLap = undefined;
    if (distance > 0) return draft("pit-pit-pit", "critical", { distanceToPitEntryM: distance, remainingLaps: laps }, [...evidence, "timing.distance-traveled"]);
  }
  if (laps < 2 && !state.lowLatched) {
    state.lowLatched = true;
    return draft("fuel-low", "warning", lapsOnly ? { remainingLaps: laps } : { remainingLaps: laps, remainingVolume: value, fuelPerLap: perLap as number }, evidence);
  }
  return null;
};
// No supported non-F1 packet exposes traction state of charge. Voltage is not SOC.
export const triggerBattery: RaceEngineerTriggerFunction<PreviousValueState> = () => null;

type StrategyInput = RaceEngineerTriggerInputV1;
type FinishProjection = {
  basis: "timed" | "laps";
  estimatedRaceLapsRemaining: number;
  fuelLapsRemaining: number;
  finalPushWindow: boolean;
  evidence: readonly TelemetryVariableId[];
};
const accFinishEvidence = [
  "timing.session-time-remain", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap",
] as const;
const evoTimedFinishEvidence = [
  "race.is-timed-race", "timing.session-time-left-ms", "timing.last-lap", "fuel.laps-remaining",
] as const;
const evoLapFinishEvidence = [
  "race.is-timed-race", "timing.total-laps", "timing.lap-number", "fuel.laps-remaining",
] as const;

const raceRunning = ({ frame, context }: StrategyInput): boolean => {
  if (frame.ok("session.session-type") !== "race" || context.pit || context.spectating || context.formation || context.caution) return false;
  switch (frame.simulator) {
    case "acc": return frame.ok("race.is-race-on") === true && (frame.ok("session.session-state") === undefined || frame.ok("session.session-state") === 5);
    case "ac-evo": return frame.ok("race.is-race-on") === true;
    default: return false;
  }
};

const finishProjection = ({ frame }: StrategyInput): FinishProjection | null => {
  const game = frame.simulator;
  if (game !== "acc" && game !== "ac-evo") return null;
  const nativeFuelLaps = frame.ok("fuel.laps-remaining");
  const volume = frame.ok("fuel.remaining-volume");
  const perLap = frame.ok("fuel.fuel-per-lap");
  const fuelLaps = game === "ac-evo" ? nativeFuelLaps : finite(volume) && volume >= 0 && finite(perLap) && perLap > 0 ? volume / perLap : undefined;
  if (!finite(fuelLaps) || fuelLaps < 0) return null;
  if (game === "ac-evo" && frame.ok("race.is-timed-race") === false) {
    const lap = frame.ok("timing.lap-number");
    const total = frame.ok("timing.total-laps");
    if (!finite(lap) || !finite(total) || !Number.isInteger(lap) || !Number.isInteger(total) || lap < 1 || total < lap) return null;
    const remaining = total - lap + 1;
    return { basis: "laps", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: fuelLaps, finalPushWindow: remaining <= 2, evidence: evoLapFinishEvidence };
  }
  if (game === "ac-evo" && frame.ok("race.is-timed-race") !== true) return null;
  const nativeTime = frame.ok(game === "acc" ? "timing.session-time-remain" : "timing.session-time-left-ms");
  const lastLap = frame.ok("timing.last-lap");
  if (!finite(nativeTime) || nativeTime <= 0 || !finite(lastLap) || lastLap <= 0) return null;
  const seconds = game === "acc" ? nativeTime : nativeTime / 1000;
  // Timed races finish at a subsequent line crossing, not when the timer hits zero.
  const remaining = seconds / lastLap + 1;
  if (!finite(remaining)) return null;
  return { basis: "timed", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: fuelLaps, finalPushWindow: seconds <= 2 * lastLap, evidence: game === "acc" ? accFinishEvidence : evoTimedFinishEvidence };
};

export const triggerStrategy: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  if (!raceRunning(input)) {
    state.armed = false;
    state.previous = undefined;
    return null;
  }
  const projection = finishProjection(input);
  if (!projection) { state.armed = false; state.previous = undefined; return null; }
  const reserveLaps = projection.fuelLapsRemaining - projection.estimatedRaceLapsRemaining;
  const wasShort = state.previous === true;
  // Half a lap of reserve is required to clear a deficit, avoiding boundary chatter.
  const short = wasShort ? reserveLaps < 0.5 : reserveLaps < 0;
  state.previous = short;
  if (!state.armed) { state.armed = true; return null; }
  if (short === wasShort) return null;
  return draft(short ? "fuel-save-required" : "fuel-to-finish", short ? "warning" : "info", {
    basis: projection.basis,
    estimatedRaceLapsRemaining: projection.estimatedRaceLapsRemaining,
    fuelLapsRemaining: projection.fuelLapsRemaining,
    reserveLaps,
  }, projection.evidence);
};

export const triggerPushNow: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  if (!raceRunning(input)) {
    state.armed = false;
    state.previous = undefined;
    return null;
  }
  const projection = finishProjection(input);
  if (!projection) { state.armed = false; state.previous = undefined; return null; }
  const reserveLaps = projection.fuelLapsRemaining - projection.estimatedRaceLapsRemaining;
  const push = projection.finalPushWindow && reserveLaps >= 0.5;
  const announced = state.previous === true;
  if (!state.armed) { state.armed = true; state.previous = push; return null; }
  if (!projection.finalPushWindow) state.previous = false;
  if (!push || announced) return null;
  state.previous = true;
  return draft("push-now", "info", {
    reason: "fuel-backed-finish",
    basis: projection.basis,
    estimatedRaceLapsRemaining: projection.estimatedRaceLapsRemaining,
    fuelLapsRemaining: projection.fuelLapsRemaining,
    reserveLaps,
  }, projection.evidence);
};
