import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import {
  battleAheadHandler, lapDistanceMulticlassTraffic, lapPaceNeighbourHandler, gapTrendHandler, opponentLaps, proximityNativeSide, type GateContext, type OkFrame,
} from "../../detectors/opponents";
import { isCautionStatus } from "../../status";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const GAP_EVIDENCE: readonly TelemetryVariableId[] = ["timing.competitor.relative-gap"];

const IRACING_RACING_STATE = 4;
const timingOpen = (frame: OkFrame<"session.session-type" | "session.session-state" | "session.session-flags" | "race.on-pit-road">, context: GateContext): boolean => {
  if (context.spectating || frame.ok("session.session-type") !== "race") return false;
  const flags = frame.ok("session.session-flags");
  return frame.ok("session.session-state") === IRACING_RACING_STATE && typeof flags === "number" && Number.isFinite(flags) &&
    !isCautionStatus("session.session-flags", flags) && frame.ok("race.on-pit-road") === false;
};

const timing = { evidence: GAP_EVIDENCE, open: timingOpen };
const TIMING_IDS = {
  requires: ["session.session-type", "session.session-state", "session.session-flags", "race.on-pit-road"],
  readiness: ["motion.speed"],
} as const;

const trafficOpen = (frame: OkFrame<"session.session-state" | "race.on-pit-road" | "race.is-race-on">, context: GateContext): boolean =>
  !context.spectating && !context.caution && frame.ok("session.session-state") === IRACING_RACING_STATE &&
  frame.ok("race.on-pit-road") === false && frame.ok("race.is-race-on") === true;

const NO_POSITIONS = notBuilt("detector-not-implemented", "gap trends are never fed: iracing publishes no opponent positions");

export const iracingOpponents: AreaCallouts<"iracing", "opponents"> = {
  "gap-trend": supported(gapTrendHandler(TIMING_IDS, timing)),
  "battle-ahead": supported(battleAheadHandler(TIMING_IDS, timing)),
  "lap-pace-neighbour": supported(lapPaceNeighbourHandler(TIMING_IDS, timing)),
  incident: NO_POSITIONS,
  hazard: NO_POSITIONS,
  "heavy-traffic-ahead": NO_POSITIONS,
  "risky-driver-near": NO_POSITIONS,
  "opponent-lap-completed": supported(opponentLaps),
  "multiclass-traffic": supported(lapDistanceMulticlassTraffic(trafficOpen)),
  "driver-changed": notBuilt("no-game-branch", "driver swaps are only read for ACC"),
  "proximity-spotter": supported(proximityNativeSide),
};
