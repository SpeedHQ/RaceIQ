import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { outOfPits } from "../../status";
import {
  battleAheadHandler, lapPaceNeighbourHandler, driverSwaps, gapTrendHandler, heavyTrafficHandler, multiclassTraffic, opponentLaps, proximityPositions, type GateContext, type OkFrame,
} from "../../detectors/opponents";
import { notBuilt, supported, type AreaCallouts } from "../../types";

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

const TRAFFIC_IDS = {
  requires: ["motion.speed", "race.pit-status"],
  readiness: ["session.session-type", "session.session-state", ...COMPETITOR_READINESS],
} as const;

const unfedTraffic = notBuilt("no-game-branch", "no incident or hazard source feeds this game");

export const accOpponents: AreaCallouts<"acc", "opponents"> = {
  "gap-trend": supported(gapTrendHandler(TIMING_IDS, timing)),
  "battle-ahead": supported(battleAheadHandler(TIMING_IDS, timing)),
  "lap-pace-neighbour": supported(lapPaceNeighbourHandler(TIMING_IDS, timing)),
  incident: unfedTraffic,
  hazard: unfedTraffic,
  "heavy-traffic-ahead": supported(heavyTrafficHandler(TRAFFIC_IDS, trafficOpen)),
  "risky-driver-near": unfedTraffic,
  "opponent-lap-completed": supported(opponentLaps),
  "multiclass-traffic": supported(multiclassTraffic),
  "driver-changed": supported(driverSwaps),
  "proximity-spotter": supported(proximityPositions),
};
