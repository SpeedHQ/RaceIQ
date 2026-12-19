import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { outOfPits } from "../../../race-engineer-triggers/status";
import {
  INCIDENT_CRASH_AND_PILEUP, battleAheadHandler, driverSwaps, gapTrendHandler, hazardHandler, incidentHandler, multiclassTraffic, opponentLaps, proximityPositions, spotterPosition, type GateContext, type OkFrame,
} from "../../blocks/opponents";
import { noData, supported, type AreaCallouts } from "../../types";

const GAP_EVIDENCE: readonly TelemetryVariableId[] = ["timing.gap-ahead-ms", "timing.gap-behind-ms"];

const timingOpen = (frame: OkFrame<"session.session-type" | "session.session-state" | "race.pit-status">, context: GateContext): boolean =>
  !context.spectating && frame.ok("session.session-type") === "race" && frame.ok("session.session-state") === 5 && outOfPits(frame.ok("race.pit-status")) && !context.caution;

const trafficOpen = (frame: OkFrame<"race.pit-status">, context: GateContext): boolean =>
  !context.spectating && !context.pit && outOfPits(frame.ok("race.pit-status"));

const timing = { evidence: GAP_EVIDENCE, open: timingOpen };
const TIMING_IDS = {
  requires: ["session.session-type", "session.session-state", "race.pit-status"],
  readiness: ["motion.speed", "identity.player-car-index", "race.competitor.car-index", "race.competitor.driver-id", "race.competitor.position", "race.competitor.pit-status", "race.competitor.connected", "timing.gap-ahead-ms", "timing.gap-behind-ms"],
} as const;
const COMPETITOR_READINESS = ["identity.player-car-index", "race.competitor.car-index", "race.competitor.driver-id", "race.competitor.position", "race.competitor.pit-status", "race.competitor.connected", "timing.gap-ahead-ms", "timing.gap-behind-ms"] as const;

export const accOpponents: AreaCallouts<"acc", "opponents"> = {
  "gap-trend": supported(gapTrendHandler(TIMING_IDS, timing)),
  "battle-ahead": supported(battleAheadHandler(TIMING_IDS, timing)),
  incident: supported(incidentHandler({
    requires: ["race.pit-status"],
    readiness: ["motion.speed", "session.session-type", "session.session-state", ...COMPETITOR_READINESS],
  }, trafficOpen, INCIDENT_CRASH_AND_PILEUP)),
  hazard: supported(hazardHandler({
    requires: ["motion.speed", "race.pit-status"],
    readiness: ["session.session-type", "session.session-state", ...COMPETITOR_READINESS],
  }, trafficOpen)),
  "opponent-lap-completed": supported(opponentLaps),
  "multiclass-traffic": supported(multiclassTraffic),
  "driver-changed": supported(driverSwaps),
  "proximity-spotter": supported(proximityPositions),
  "spotter-position": noData(spotterPosition),
};
