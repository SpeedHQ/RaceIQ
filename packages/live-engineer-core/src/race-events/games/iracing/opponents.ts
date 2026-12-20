import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import {
  INCIDENT_CRASH_AND_PILEUP, battleAheadHandler, lapPaceNeighbourHandler, gapTrendHandler, hazardHandler, heavyTrafficHandler, riskyDriverHandler, incidentHandler, multiclassTraffic, opponentLaps, proximityNativeSide, type GateContext, type OkFrame,
} from "../../detectors/opponents";
import { notBuilt, noData, supported, type AreaCallouts } from "../../types";

const GAP_EVIDENCE: readonly TelemetryVariableId[] = ["timing.competitor.relative-gap"];

const IRACING_RACING_STATE = 4;
const IRACING_FLAG_GREEN = 0x4;
const IRACING_FLAGS_NOT_GREEN = 0x8 | 0x10 | 0x100 | 0x200 | 0x4000 | 0x8000;

const timingOpen = (frame: OkFrame<"session.session-type" | "session.session-state" | "session.session-flags" | "race.on-pit-road">, context: GateContext): boolean => {
  if (context.spectating || frame.ok("session.session-type") !== "race") return false;
  const flags = frame.ok("session.session-flags");
  return frame.ok("session.session-state") === IRACING_RACING_STATE && typeof flags === "number" && Number.isFinite(flags) &&
    (flags & IRACING_FLAG_GREEN) !== 0 && (flags & IRACING_FLAGS_NOT_GREEN) === 0 && frame.ok("race.on-pit-road") === false;
};

const trafficOpen = (frame: OkFrame<"race.on-pit-road">, context: GateContext): boolean =>
  !context.spectating && !context.pit && frame.ok("race.on-pit-road") === false;

const timing = { evidence: GAP_EVIDENCE, open: timingOpen };
const TIMING_IDS = {
  requires: ["session.session-type", "session.session-state", "session.session-flags", "race.on-pit-road"],
  readiness: ["motion.speed"],
} as const;

const TRAFFIC_IDS = {
  requires: ["motion.speed", "race.on-pit-road"],
  readiness: ["session.session-type", "session.session-state", "session.session-flags"],
} as const;

export const iracingOpponents: AreaCallouts<"iracing", "opponents"> = {
  "gap-trend": supported(gapTrendHandler(TIMING_IDS, timing)),
  "battle-ahead": supported(battleAheadHandler(TIMING_IDS, timing)),
  "lap-pace-neighbour": supported(lapPaceNeighbourHandler(TIMING_IDS, timing)),
  incident: supported(incidentHandler({
    requires: ["race.on-pit-road"],
    readiness: ["motion.speed", "session.session-type", "session.session-state", "session.session-flags"],
  }, trafficOpen, INCIDENT_CRASH_AND_PILEUP)),
  hazard: supported(hazardHandler(TRAFFIC_IDS, trafficOpen)),
  "heavy-traffic-ahead": supported(heavyTrafficHandler(TRAFFIC_IDS, trafficOpen)),
  "risky-driver-near": supported(riskyDriverHandler(TRAFFIC_IDS, trafficOpen)),
  "opponent-lap-completed": supported(opponentLaps),
  "multiclass-traffic": noData(multiclassTraffic),
  "driver-changed": notBuilt("no-game-branch", "driver swaps are only read for ACC"),
  "proximity-spotter": supported(proximityNativeSide),
};
