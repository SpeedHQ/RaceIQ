import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import {
  INCIDENT_CRASH_AND_PILEUP, battleAheadHandler, lapPaceNeighbourHandler, gapTrendHandler, hazardHandler, heavyTrafficHandler, riskyDriverHandler, incidentHandler, multiclassTraffic, opponentLaps, proximityPositions, type GateContext, type OkFrame,
} from "../../detectors/opponents";
import { notBuilt, noData, supported, type AreaCallouts } from "../../types";

const GAP_EVIDENCE: readonly TelemetryVariableId[] = ["timing.competitor.gap-to-ahead"];

const timingOpen = (frame: OkFrame<"session.session-type" | "race.safety-car-status" | "race.flag-status" | "race.pit-status">, context: GateContext): boolean =>
  !context.spectating && frame.ok("session.session-type") === "race" && frame.ok("race.safety-car-status") === 0 && frame.ok("race.flag-status") !== undefined && frame.ok("race.pit-status") !== undefined && !context.pit && !context.caution;

const trafficOpen = (frame: OkFrame<"race.safety-car-status" | "race.pit-status">, context: GateContext): boolean =>
  !context.spectating && !context.pit && frame.ok("race.safety-car-status") !== undefined && frame.ok("race.pit-status") !== undefined;

const timing = { evidence: GAP_EVIDENCE, open: timingOpen };
const TIMING_IDS = {
  requires: ["session.session-type", "race.safety-car-status", "race.flag-status", "race.pit-status"],
  readiness: ["motion.speed"],
} as const;

const TRAFFIC_IDS = {
  requires: ["motion.speed", "race.safety-car-status", "race.pit-status"],
  readiness: ["session.session-type", "race.flag-status"],
} as const;

export const f12025Opponents: AreaCallouts<"f1-2025", "opponents"> = {
  "gap-trend": supported(gapTrendHandler(TIMING_IDS, timing)),
  "battle-ahead": supported(battleAheadHandler(TIMING_IDS, timing)),
  "lap-pace-neighbour": supported(lapPaceNeighbourHandler(TIMING_IDS, timing)),
  incident: supported(incidentHandler({
    requires: ["race.safety-car-status", "race.pit-status"],
    readiness: ["motion.speed", "session.session-type", "race.flag-status"],
  }, trafficOpen, INCIDENT_CRASH_AND_PILEUP)),
  hazard: supported(hazardHandler(TRAFFIC_IDS, trafficOpen)),
  "heavy-traffic-ahead": supported(heavyTrafficHandler(TRAFFIC_IDS, trafficOpen)),
  "risky-driver-near": supported(riskyDriverHandler(TRAFFIC_IDS, trafficOpen)),
  "opponent-lap-completed": supported(opponentLaps),
  "multiclass-traffic": noData(multiclassTraffic),
  "driver-changed": notBuilt("no-game-branch", "driver swaps are only read for ACC"),
  "proximity-spotter": supported(proximityPositions),
};
