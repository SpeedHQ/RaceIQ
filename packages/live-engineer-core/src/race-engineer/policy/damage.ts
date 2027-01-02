import damageCallouts from "../../../contracts/damage-callouts.json";
import type { GameId } from "@raceiq/shared/games/ids";
import { raceEventSource, type RaceEventBatchV1, type RaceEventV1 } from "../../race-events/contracts";
import { settledEventId } from "./event-id";
import type { CalloutFilter, FilterEmission } from "./types";

type DamageSignal = (typeof damageCallouts)[number];
interface DamageZone { reported: number; reportedValue: number; current: number | null; value: number; pending?: number; since?: number }
type DamageZones = Record<string, DamageZone>;
interface DamagePick { signal: DamageSignal; priority: number }
interface DamageState { zones: DamageZones }

const damageSignalsByGame = (game: GameId): readonly DamageSignal[] =>
  damageCallouts.filter((signal) => signal.simulators.includes(game));

/** Damage points on the 0-100 bodywork scale that count as a new hit even on an already damaged zone. */
const BODYWORK_REPEAT_POINTS = 10;

const resetPending = (zone: DamageZone): void => {
  zone.pending = undefined;
  zone.since = undefined;
};

const zoneBlocked = (signal: DamageSignal, zones: DamageZones): boolean => {
  const detached = signal.component.endsWith("-tyre-flat") && zones[signal.component.replace("-tyre-flat", "-wheel-detached")]?.current === 1;
  const engineFailure = signal.component === "engine" && (zones["engine-blown"]?.current === 1 || zones["engine-seized"]?.current === 1);
  return detached || engineFailure;
};

const needsReport = (signal: DamageSignal, zone: DamageZone, current: number): boolean => {
  if (current === 0) return false;
  if (signal.kind === "bodywork") {
    return zone.reported === 0 || zone.value >= zone.reportedValue * 2 || zone.value - zone.reportedValue >= BODYWORK_REPEAT_POINTS;
  }
  return current > zone.reported;
};

const settleZone = (signal: DamageSignal, zones: DamageZones, zone: DamageZone, now: number, settleMs: number): boolean => {
  const current = zone.current;
  if (current === 0) {
    zone.reported = 0;
    zone.reportedValue = 0;
  }
  if (current === null || !needsReport(signal, zone, current) || zoneBlocked(signal, zones)) {
    resetPending(zone);
    return false;
  }
  if (zone.pending !== current) {
    zone.pending = current;
    zone.since = now;
  }
  return !(now - zone.since! < settleMs);
};

const signalPriority = (signal: DamageSignal, wheelDetachedRank: number): number =>
  signal.component.endsWith("-wheel-detached") ? wheelDetachedRank : signal.kind === "bodywork" ? -1 : Number(signal.critical ?? false);

const winsTie = (signal: DamageSignal, zone: DamageZone, other: DamagePick, otherZone: DamageZone): boolean =>
  zone.pending! > otherZone.pending! ||
  (zone.pending === otherZone.pending && signal.kind === "percentage" && other.signal.kind === "percentage" && zone.value > otherZone.value);

const outranks = (signal: DamageSignal, priority: number, zone: DamageZone, pick: DamagePick | undefined, zones: DamageZones): boolean => {
  if (!pick) return true;
  if (priority !== pick.priority) return priority > pick.priority;
  return winsTie(signal, zone, pick, zones[pick.signal.component]!);
};

const selectDamage = (signals: readonly DamageSignal[], zones: DamageZones, now: number, settleMs: number, wheelDetachedRank: number): DamagePick | undefined => {
  let pick: DamagePick | undefined;
  for (const signal of signals) {
    const zone = zones[signal.component]!;
    if (!settleZone(signal, zones, zone, now, settleMs)) continue;
    const priority = signalPriority(signal, wheelDetachedRank);
    if (outranks(signal, priority, zone, pick, zones)) pick = { signal, priority };
  }
  return pick;
};

const groups = (signal: DamageSignal): boolean => signal.kind === "bodywork" || ("part" in signal && Boolean(signal.part));

/** Zones hurt in the same crash as the pick, or undefined while some of them have yet to settle. */
const crashGroup = (signals: readonly DamageSignal[], zones: DamageZones, pick: DamageSignal, now: number, settleMs: number): DamageSignal[] | undefined => {
  if (!groups(pick)) return [pick];
  const settled: DamageSignal[] = [pick];
  let settling = false;
  for (const signal of signals) {
    const { since } = zones[signal.component]!;
    if (signal === pick || since === undefined || !groups(signal)) continue;
    if (now - since < settleMs) settling = true;
    else settled.push(signal);
  }
  return settling && now - zones[pick.component]!.since! < settleMs * 2 ? undefined : settled;
};

const markReported = (group: readonly DamageSignal[], zones: DamageZones): void => {
  for (const { component } of group) {
    const zone = zones[component]!;
    zone.reported = zone.pending!;
    zone.reportedValue = zone.value;
    resetPending(zone);
  }
};

const HEAVY_DAMAGE = 2;
const suspensionStops = (group: readonly DamageSignal[], zones: DamageZones): string[] =>
  group.filter(({ component }) => component.endsWith("-suspension") && zones[component]!.reported >= HEAVY_DAMAGE).map(({ component }) => component);

const spokenEvent = (batch: RaceEventBatchV1, group: readonly DamageSignal[], zones: DamageZones, stopFor: readonly string[]): RaceEventV1 => ({
  eventKey: "damage-reported",
  payload: {
    component: group[0]!.component,
    level: Math.max(...group.map((signal) => zones[signal.component]!.reported)),
    value: zones[group[0]!.component]!.value,
    ...(stopFor.length > 0 ? { stopFor } : {}),
    ...(group.length > 1 ? { others: group.slice(1).map((signal) => signal.component) } : {}),
  },
  evidenceSemanticIds: [...new Set(group.map((signal) => signal.semanticId as RaceEventV1["evidenceSemanticIds"][number]))],
  family: "DamageReporting",
  eventId: settledEventId(batch, "DamageReporting", "damage-reported"),
  sessionId: batch.sessionId,
  timelineEpoch: batch.timelineEpoch,
  sourceSequence: batch.sourceSequence,
  sessionTimeMs: batch.sessionTimeMs,
  source: raceEventSource("DamageReporting"),
});

const applyReading = (zones: DamageZones, event: RaceEventV1): void => {
  const zone = zones[String(event.payload.component)];
  if (!zone) return;
  const { level, value } = event.payload;
  zone.current = typeof level === "number" ? level : null;
  zone.value = typeof value === "number" ? value : 0;
};

export const damageFilter: CalloutFilter<DamageState> = {
  family: "DamageReporting",
  placement: "family",
  createState: () => ({ zones: {} }),
  step({ rule, events, batch, nowMs }, state) {
    const signals = damageSignalsByGame(batch.context.simulator);
    const zones = state.zones;
    for (const signal of signals) zones[signal.component] ??= { reported: 0, reportedValue: 0, current: 0, value: 0 };
    for (const event of events) applyReading(zones, event);
    const pick = selectDamage(signals, zones, nowMs, rule.settleMs!, rule.wheelDetachedRank!);
    if (!pick) return [];
    const group = crashGroup(signals, zones, pick.signal, nowMs, rule.settleMs!);
    if (!group) return [];
    markReported(group, zones);
    const stopFor = suspensionStops(group, zones);
    const emission: FilterEmission = {
      event: spokenEvent(batch, group, zones, stopFor),
      priority: pick.signal.critical || stopFor.length > 0 ? "high" : "normal",
    };
    return [emission];
  },
};
