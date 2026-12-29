import type { GameId } from "@raceiq/shared/games/ids";
import type { TuneIssueKind } from "@raceiq/shared/racing/tuning/issues";
import type { CauseIntentLookup } from "@raceiq/backend-core/ai/tune-causes";
import { cornerSymptomId, lapSymptomId, type PhaseSymptom, type TuneSymptoms, type TyreDeltas } from "@raceiq/backend-core/ai/tune-symptoms";
import { knownComponents } from "@raceiq/game-sdk/setups/rules/catalog";
import { symptomsToIntents } from "./tune-recommend";

const NO_LIMIT = { maxIntents: Infinity };

function narrowPhase(phase: PhaseSymptom, idOf: (kind: TuneIssueKind) => string, ids: ReadonlySet<string>): PhaseSymptom {
  const keepsBalance = phase.balance !== "neutral" && ids.has(idOf(phase.balance));
  return {
    phase: phase.phase,
    balance: keepsBalance ? phase.balance : "neutral",
    balanceMagnitude: keepsBalance ? phase.balanceMagnitude : 0,
    brakeLockup: phase.brakeLockup && ids.has(idOf("brake-lockup")),
    bottoming: phase.bottoming && ids.has(idOf("bottoming")),
    wheelspin: phase.wheelspin === true && ids.has(idOf("wheelspin")),
  };
}

function narrowPressure(deltas: TyreDeltas | null, ids: ReadonlySet<string>): TyreDeltas | null {
  if (!deltas) return null;
  const keep = (wheel: keyof TyreDeltas) => (ids.has(lapSymptomId("tyre-pressure", wheel)) ? deltas[wheel] : 0);
  return { FL: keep("FL"), FR: keep("FR"), RL: keep("RL"), RR: keep("RR") };
}

/** The lap as if it showed only the symptoms with these ids. */
function narrowTo(symptoms: TuneSymptoms, symptomIds: readonly string[]): TuneSymptoms {
  const ids = new Set(symptomIds);
  return {
    corners: symptoms.corners.map((corner) => ({
      ...corner,
      phases: corner.phases.map((phase) => narrowPhase(phase, (kind) => cornerSymptomId(corner.index, phase.phase, kind), ids)),
    })),
    aggregate: {
      balance: "neutral", understeerCorners: [], oversteerCorners: [], lockupCorners: [], bottomingCorners: [],
      tyrePressure: narrowPressure(symptoms.aggregate.tyrePressure, ids),
      tyreTemp: null, damper: null, weightTransfer: null, energy: null,
    },
  };
}

/** Looks up what the tune engine proposes: for the symptom alone, unless the whole lap points the other way, and then for the lap. */
export function causeIntentLookup(symptoms: TuneSymptoms, gameId: GameId, carModel: string): CauseIntentLookup {
  if (knownComponents(gameId).length === 0) return () => ({ intent: null, noIntentReason: "game-not-supported" });
  const adjustable = new Set(knownComponents(gameId, carModel));
  const lapIntents = symptomsToIntents(symptoms, gameId, NO_LIMIT);
  return (symptomIds, component, direction) => {
    if (!adjustable.has(component)) return { intent: null, noIntentReason: "not-proposed" };
    const lap = lapIntents.find((intent) => intent.component === component);
    if (lap && lap.direction !== direction) return { intent: null, noIntentReason: "opposite-direction" };
    const own = symptomsToIntents(narrowTo(symptoms, symptomIds), gameId, NO_LIMIT).find((intent) => intent.component === component);
    if (own?.direction === direction) return { intent: { magnitude: own.magnitude, scope: "symptom" }, noIntentReason: null };
    if (lap) return { intent: { magnitude: lap.magnitude, scope: "lap" }, noIntentReason: null };
    return { intent: null, noIntentReason: own ? "opposite-direction" : "not-proposed" };
  };
}
