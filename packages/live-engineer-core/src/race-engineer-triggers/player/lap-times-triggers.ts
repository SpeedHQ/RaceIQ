import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { RaceEngineerTriggerFunction, RaceEngineerTriggerDraftV1, RaceEngineerTriggerInputV1 } from "../contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PreviousValueState } from "../common";
import { isPitStatus } from "../status";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const draft = (eventKey: string, payload: Record<string, RaceEngineerTriggerDraftV1["payload"][string]>, evidenceSemanticIds: TelemetryVariableId[]): RaceEngineerTriggerDraftV1 => ({ eventKey, severity: "info", payload, evidenceSemanticIds });

type LapTimesState = {
  lap: unknown;
  valid: unknown;
  fraction?: number;
  bestTime?: number;
  lastTime?: number;
  midLapTime?: number;
  bestMidLapTime?: number;
  lapsSincePaceUpdate?: number;
};

const PACE_UPDATE_INTERVAL_LAPS = 3;
const GOOD_PACE_TOLERANCE = 1.01;
const MID_LAP_FRACTION = 0.5;

const lapCompleted = (state: PreviousValueState, previous: LapTimesState, lap: number, time: number, evidence: TelemetryVariableId[]): RaceEngineerTriggerDraftV1 => {
  const current = state.previous as LapTimesState;
  const valid = previous.valid !== false;
  const improvement = !valid ? undefined
    : previous.bestTime !== undefined && time < previous.bestTime ? "personal-best"
    : previous.lastTime !== undefined && time < previous.lastTime ? "faster"
    : undefined;
  const newBest = valid && (previous.bestTime === undefined || time < previous.bestTime);
  current.lastTime = valid ? time : undefined;
  current.bestTime = newBest ? time : previous.bestTime;
  current.bestMidLapTime = newBest ? previous.midLapTime : previous.bestMidLapTime;
  return draft("lap-completed", improvement ? { lap, time, improvement } : { lap, time }, evidence);
};

const usesOnPitRoad = (game: GameId): boolean => game === "iracing" || game === "lmu" || game === "ams2";

export const triggerLapTimes: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const lap = input.frame.ok("timing.lap-number");
  const last = input.frame.ok("timing.last-lap");
  const previous = state.previous as LapTimesState | undefined;
  const fraction = input.frame.ok("timing.lap-fraction");
  const newLap = finite(lap) && finite(previous?.lap) && lap > previous.lap;
  const current: LapTimesState = {
    lap,
    valid: input.frame.ok("timing.current-lap-valid"),
    fraction: finite(fraction) ? fraction : undefined,
    bestTime: previous?.bestTime,
    lastTime: previous?.lastTime,
    midLapTime: newLap ? undefined : previous?.midLapTime,
    bestMidLapTime: previous?.bestMidLapTime,
    lapsSincePaceUpdate: previous?.lapsSincePaceUpdate === undefined ? undefined : previous.lapsSincePaceUpdate + (newLap ? 1 : 0),
  };
  if (!state.armed) { state.armed = true; state.previous = current; return null; }
  state.previous = current;
  if (!newLap) return midLapPace(input, previous, current);
  if (!previous || !finite(lap) || !finite(previous.lap) || !finite(last) || last <= 0) return null;
  if (input.frame.simulator === "fm-2023") return lapCompleted(state, previous, previous.lap, last, ["timing.lap-number", "timing.last-lap"]);
  if (usesOnPitRoad(input.frame.simulator)) {
    if (input.frame.ok("race.on-pit-road") === true) return null;
    return lapCompleted(state, previous, previous.lap, last, ["timing.lap-number", "timing.last-lap", "race.on-pit-road"]);
  }
  if (isPitStatus(input.frame.ok("race.pit-status"))) return null;
  return lapCompleted(state, previous, previous.lap, last, ["timing.lap-number", "timing.last-lap", "race.pit-status"]);
};

function midLapPace(input: RaceEngineerTriggerInputV1, previous: LapTimesState | undefined, current: LapTimesState): RaceEngineerTriggerDraftV1 | null {
  const elapsed = input.frame.ok("timing.current-lap");
  if (previous?.fraction === undefined || current.fraction === undefined || !finite(elapsed) || elapsed <= 0) return null;
  if (previous.fraction >= MID_LAP_FRACTION || current.fraction < MID_LAP_FRACTION) return null;
  const onPitRoad = usesOnPitRoad(input.frame.simulator) && input.frame.ok("race.on-pit-road") === true;
  if (current.valid === false || onPitRoad || (input.frame.simulator !== "fm-2023" && isPitStatus(input.frame.ok("race.pit-status")))) return null;
  current.midLapTime = elapsed;
  const best = current.bestMidLapTime;
  if (best === undefined || elapsed > best * GOOD_PACE_TOLERANCE) return null;
  if (current.lapsSincePaceUpdate !== undefined && current.lapsSincePaceUpdate < PACE_UPDATE_INTERVAL_LAPS) return null;
  current.lapsSincePaceUpdate = 0;
  return draft("pace-update", { lap: finite(current.lap) ? current.lap : 0, deltaMs: Math.round((elapsed - best) * 1000) }, ["timing.lap-fraction", "timing.current-lap"]);
}
