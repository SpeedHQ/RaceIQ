import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import {
  INCIDENT_CRASH_ONLY, battleAheadHandler, gapTrendHandler, hazardHandler, incidentHandler, opponentLaps, type GateContext, type OkFrame,
} from "../../blocks/opponents";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const GAP_EVIDENCE: readonly TelemetryVariableId[] = ["timing.gap.car-ahead", "timing.gap.car-behind"];

const timingOpen = (frame: OkFrame<"session.session-type" | "race.on-pit-road">, context: GateContext): boolean =>
  !context.spectating && frame.ok("session.session-type") === "race" && frame.ok("race.on-pit-road") === false && !context.caution;

const trafficOpen = (frame: OkFrame<"race.on-pit-road">, context: GateContext): boolean =>
  !context.spectating && !context.pit && frame.ok("race.on-pit-road") === false;

const timing = { evidence: GAP_EVIDENCE, open: timingOpen };
const TIMING_IDS = {
  requires: ["session.session-type", "race.on-pit-road"],
  readiness: ["motion.speed", "timing.gap.car-ahead", "timing.gap.car-behind"],
} as const;

export const lmuOpponents: AreaCallouts<"lmu", "opponents"> = {
  "gap-trend": supported(gapTrendHandler(TIMING_IDS, timing)),
  "battle-ahead": supported(battleAheadHandler(TIMING_IDS, timing)),
  incident: supported(incidentHandler({
    requires: ["race.on-pit-road"],
    readiness: ["motion.speed", "session.session-type", "timing.gap.car-ahead", "timing.gap.car-behind"],
  }, trafficOpen, INCIDENT_CRASH_ONLY), {
    "incident-pileup": notBuilt("no-game-branch", "gap source sees one car ahead"),
  }),
  hazard: supported(hazardHandler({
    requires: ["motion.speed", "race.on-pit-road"],
    readiness: ["session.session-type", "timing.gap.car-ahead", "timing.gap.car-behind"],
  }, trafficOpen)),
  "opponent-lap-completed": supported(opponentLaps),
  "multiclass-traffic": notBuilt("no-game-branch", "multiclass traffic has no LMU gate"),
  "driver-changed": notBuilt("no-game-branch", "driver swaps are only read for ACC"),
  "proximity-spotter": notBuilt("no-game-branch", "radar returns nothing for LMU"),
  "spotter-position": notBuilt("no-game-branch", "no native side-by-side reading gate for LMU"),
};
