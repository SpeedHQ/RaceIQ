import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { RaceEngineerTriggerDraftV1, RaceEngineerTriggerInputV1 } from "../contracts";
import type { LiveTrackIncident } from "@raceiq/shared/telemetry/live/gap-trend";
import type { GameId } from "@raceiq/shared/games/ids";
import { outOfPits } from "../status";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

type TrafficGate = (input: RaceEngineerTriggerInputV1) => boolean;

const onPitRoadFalse: TrafficGate = ({ frame }) => frame.ok("race.on-pit-road") === false;

const TRAFFIC_GATES: Partial<Record<GameId, TrafficGate>> = {
  acc: ({ frame }) => outOfPits(frame.ok("race.pit-status")),
  "ac-evo": ({ frame }) => frame.ok("race.flag-status") !== undefined && outOfPits(frame.ok("race.pit-status")),
  "f1-2025": ({ frame }) => frame.ok("race.safety-car-status") !== undefined && frame.ok("race.pit-status") !== undefined,
  iracing: onPitRoadFalse,
  lmu: onPitRoadFalse,
};

const trafficContextOpen = (input: RaceEngineerTriggerInputV1): boolean => {
  const { context } = input;
  if (context.spectating || context.pit) return false;
  return TRAFFIC_GATES[context.simulator as GameId]?.(input) ?? false;
};

type IncidentKind = "crash" | "pileup";
export type IncidentState = { observedAt: number; announced: Map<string, IncidentKind>; lastKind: Map<string, IncidentKind>; groupSince: Map<string, number>; lastCallAt: number; lastCrashCallAt: number };
const INCIDENT_MAX_AGE_MS = 10_000;
const INCIDENT_MIN_SPACING_MS = 8_000;
const CRASH_SETTLE_MS = 3_000;
const CRASH_COOLDOWN_MS = 45_000;
const INCIDENT_NEAR_LAP_FRACTION = 0.15;
const INCIDENT_EVIDENCE: TelemetryVariableId[] = ["motion.competitor.position-x", "motion.competitor.position-z"];

export const triggerIncidents = (input: RaceEngineerTriggerInputV1, state: IncidentState): RaceEngineerTriggerDraftV1 | null => {
  const { context } = input;
  const now = input.sessionTimeMs;
  const incidents = context.gapTrend?.incidents;
  if (!finite(now) || !incidents || !trafficContextOpen(input)) return null;
  if (now < state.observedAt) { state.announced.clear(); state.lastKind.clear(); state.groupSince.clear(); state.lastCallAt = Number.NEGATIVE_INFINITY; state.lastCrashCallAt = Number.NEGATIVE_INFINITY; }
  state.observedAt = now;
  for (const id of state.announced.keys()) if (!incidents.some(incident => incident.id === id)) state.announced.delete(id);
  for (const id of state.lastKind.keys()) if (!incidents.some(incident => incident.id === id)) { state.lastKind.delete(id); state.groupSince.delete(id); }
  for (const incident of incidents) {
    // An upgrade from a crash is fresh news now; a group first seen as a group is as old as its first stop.
    if (incident.kind === "pileup" && !state.groupSince.has(incident.id)) state.groupSince.set(incident.id, state.lastKind.get(incident.id) === "crash" ? now : incident.startedAtMs);
    state.lastKind.set(incident.id, incident.kind);
  }
  if (now - state.lastCallAt < INCIDENT_MIN_SPACING_MS) return null;
  const playerFraction = input.frame.ok("timing.lap-fraction");
  const lapsAhead = (incident: LiveTrackIncident): number =>
    incident.lapFraction === null || !finite(playerFraction) ? Number.POSITIVE_INFINITY : (((incident.lapFraction - playerFraction) % 1) + 1) % 1;
  let next: LiveTrackIncident | undefined;
  let nextAhead = Number.POSITIVE_INFINITY;
  for (const incident of incidents) {
    const age = now - (incident.kind === "pileup" ? state.groupSince.get(incident.id)! : incident.startedAtMs);
    if (age > INCIDENT_MAX_AGE_MS || !incident.cornerLabel) continue;
    // A lone crash waits briefly so a clump that forms around it is called once as a group.
    if (incident.kind === "crash" && (state.announced.has(incident.id) || age < CRASH_SETTLE_MS)) continue;
    if (incident.kind === "pileup" && state.announced.get(incident.id) === "pileup") continue;
    const ahead = lapsAhead(incident);
    if (!next || ahead < nextAhead || (ahead === nextAhead && incident.kind === "pileup" && next.kind === "crash")) { next = incident; nextAhead = ahead; }
  }
  if (!next) return null;
  const near = nextAhead <= INCIDENT_NEAR_LAP_FRACTION;
  state.announced.set(next.id, next.kind);
  if (next.kind === "crash" && !near && now - state.lastCrashCallAt < CRASH_COOLDOWN_MS) return null;
  if (next.kind === "crash") state.lastCrashCallAt = now;
  state.lastCallAt = now;
  return {
    eventKey: `incident-${next.kind}`, severity: "warning", subjectId: `incident:${next.id}`,
    payload: { carCount: next.carCount, corner: next.cornerLabel, afterCorner: next.afterCorner, ahead: near },
    evidenceSemanticIds: INCIDENT_EVIDENCE,
  };
};

type HazardKind = "stopped" | "slow";
export type HazardState = { observedAt: number; calls: Map<string, { kind: HazardKind; at: number }>; lastSlowCallAt: number };
const HAZARD_MIN_PLAYER_SPEED_MPS = 20;
const HAZARD_STOPPED_RANGE_M = 400;
const HAZARD_SLOW_RANGE_M = 300;
const HAZARD_COOLDOWN_MS = 30_000;
const HAZARD_EVIDENCE: TelemetryVariableId[] = ["motion.speed", "motion.competitor.position-x", "motion.competitor.position-z"];

export const triggerTrafficHazards = (input: RaceEngineerTriggerInputV1, state: HazardState): RaceEngineerTriggerDraftV1 | null => {
  const { context } = input;
  const now = input.sessionTimeMs;
  const speed = input.frame.ok("motion.speed");
  if (!finite(now) || !finite(speed) || speed < HAZARD_MIN_PLAYER_SPEED_MPS || !context.gapTrend || !trafficContextOpen(input)) return null;
  if (now < state.observedAt) { state.calls.clear(); state.lastSlowCallAt = Number.NEGATIVE_INFINITY; }
  state.observedAt = now;
  const stopped = context.gapTrend.trafficAhead.filter(car => car.kind === "stopped" && car.distanceM <= HAZARD_STOPPED_RANGE_M);
  const hazards = stopped.length ? stopped : context.gapTrend.trafficAhead.filter(car => car.kind === "slow" && car.distanceM <= HAZARD_SLOW_RANGE_M);
  const nearest = hazards[0];
  if (!nearest) return null;
  const kind: HazardKind = stopped.length ? "stopped" : "slow";
  const due = hazards.some(car => {
    const last = state.calls.get(car.carId ?? "unknown");
    return !last || now - last.at >= HAZARD_COOLDOWN_MS || (last.kind === "slow" && kind === "stopped");
  });
  if (!due) return null;
  for (const car of hazards) state.calls.set(car.carId ?? "unknown", { kind, at: now });
  // Each new slow car would otherwise earn its own call; one per cooldown is enough warning.
  if (kind === "slow" && now - state.lastSlowCallAt < HAZARD_COOLDOWN_MS) return null;
  if (kind === "slow") state.lastSlowCallAt = now;
  return {
    eventKey: `hazard-${kind}-ahead`, severity: "warning", subjectId: `hazard:${nearest.carId ?? "unknown"}`,
    payload: { carCount: hazards.length, distanceM: nearest.distanceM },
    evidenceSemanticIds: HAZARD_EVIDENCE,
  };
};
