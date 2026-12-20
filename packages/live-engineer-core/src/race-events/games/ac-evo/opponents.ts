import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { outOfPits } from "../../status";
import {
  INCIDENT_CRASH_AND_PILEUP, battleAheadHandler, lapPaceNeighbourHandler, gapTrendHandler, hazardHandler, heavyTrafficHandler, riskyDriverHandler, incidentHandler, multiclassTraffic, opponentLaps, proximityPositions, type GateContext, type OkFrame,
} from "../../detectors/opponents";
import { notBuilt, noData, supported, type AreaCallouts } from "../../types";

const GAP_EVIDENCE: readonly TelemetryVariableId[] = ["timing.gap-ahead-ms", "timing.gap-behind-ms"];

const timingOpen = (frame: OkFrame<"session.session-type" | "race.flag-status" | "race.pit-status">, context: GateContext): boolean =>
  !context.spectating && frame.ok("session.session-type") === "race" && frame.ok("race.flag-status") !== undefined && outOfPits(frame.ok("race.pit-status")) && !context.caution;

const trafficOpen = (frame: OkFrame<"race.flag-status" | "race.pit-status">, context: GateContext): boolean =>
  !context.spectating && !context.pit && frame.ok("race.flag-status") !== undefined && outOfPits(frame.ok("race.pit-status"));

const timing = { evidence: GAP_EVIDENCE, open: timingOpen };
const TIMING_IDS = {
  requires: ["session.session-type", "race.flag-status", "race.pit-status"],
  readiness: ["motion.speed"],
} as const;

const TRAFFIC_IDS = {
  requires: ["motion.speed", "race.flag-status", "race.pit-status"],
  readiness: ["session.session-type"],
} as const;

export const acEvoOpponents: AreaCallouts<"ac-evo", "opponents"> = {
  "gap-trend": supported(gapTrendHandler(TIMING_IDS, timing)),
  "battle-ahead": supported(battleAheadHandler(TIMING_IDS, timing)),
  "lap-pace-neighbour": supported(lapPaceNeighbourHandler(TIMING_IDS, timing)),
  incident: supported(incidentHandler({
    requires: ["race.flag-status", "race.pit-status"],
    readiness: ["motion.speed", "session.session-type"],
  }, trafficOpen, INCIDENT_CRASH_AND_PILEUP)),
  hazard: supported(hazardHandler(TRAFFIC_IDS, trafficOpen)),
  "heavy-traffic-ahead": supported(heavyTrafficHandler(TRAFFIC_IDS, trafficOpen)),
  "risky-driver-near": supported(riskyDriverHandler(TRAFFIC_IDS, trafficOpen)),
  "opponent-lap-completed": noData(opponentLaps),
  "multiclass-traffic": noData(multiclassTraffic),
  "driver-changed": notBuilt("no-game-branch", "driver swaps are only read for ACC"),
  "proximity-spotter": supported(proximityPositions),
};
