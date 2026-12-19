import damageCallouts from "../../../contracts/damage-callouts.json";
import type { GameId } from "@raceiq/shared/games/ids";
import { raceEventSource, type RaceEventBatchV1, type RaceEventV1 } from "../../race-events/contracts";
import { RACE_EVENT_DETECTORS } from "../../race-events/detector";
import type { CalloutFilter, FilterEmission } from "./types";

type DamageSignal = (typeof damageCallouts)[number];
interface DamageZone { reported: number; current: number | null; value: number; pending?: number; since?: number }
type DamageZones = Record<string, DamageZone>;
interface DamagePick { signal: DamageSignal; priority: number }
interface DamageState { zones: DamageZones }

const damageSignalsByGame = (game: GameId): readonly DamageSignal[] =>
  damageCallouts.filter((signal) => signal.simulators.includes(game));

const resetPending = (zone: DamageZone): void => {
  zone.pending = undefined;
  zone.since = undefined;
};

const suppressedBodywork = (signal: DamageSignal, zone: DamageZone, mechanicalDamage: boolean): boolean =>
  signal.kind === "bodywork" && mechanicalDamage && zone.current !== null && zone.current > zone.reported;

const zoneBlocked = (signal: DamageSignal, zones: DamageZones): boolean => {
  const detached = signal.component.endsWith("-tyre-flat") && zones[signal.component.replace("-tyre-flat", "-wheel-detached")]?.current === 1;
  const engineFailure = signal.component === "engine" && (zones["engine-blown"]?.current === 1 || zones["engine-seized"]?.current === 1);
  return detached || engineFailure;
};

const settleZone = (signal: DamageSignal, zones: DamageZones, zone: DamageZone, now: number, settleMs: number): boolean => {
  if (zone.current === 0) zone.reported = 0;
  if (zone.current === null || zone.current <= zone.reported || zoneBlocked(signal, zones)) {
    resetPending(zone);
    return false;
  }
  if (zone.pending !== zone.current) {
    zone.pending = zone.current;
    zone.since = now;
  }
  return !(now - zone.since! < settleMs);
};

const confirmZone = (signal: DamageSignal, zones: DamageZones, zone: DamageZone, now: number, mechanicalDamage: boolean, settleMs: number): boolean => {
  if (suppressedBodywork(signal, zone, mechanicalDamage)) {
    zone.reported = zone.current!;
    resetPending(zone);
    return false;
  }
  return settleZone(signal, zones, zone, now, settleMs);
};

const signalPriority = (signal: DamageSignal, wheelDetachedRank: number): number =>
  signal.component.endsWith("-wheel-detached") ? wheelDetachedRank : Number(signal.critical ?? false);

const winsTie = (signal: DamageSignal, zone: DamageZone, other: DamagePick, otherZone: DamageZone): boolean =>
  zone.pending! > otherZone.pending! ||
  (zone.pending === otherZone.pending && signal.kind === "percentage" && other.signal.kind === "percentage" && zone.value > otherZone.value);

const outranks = (signal: DamageSignal, priority: number, zone: DamageZone, pick: DamagePick | undefined, zones: DamageZones): boolean => {
  if (!pick) return true;
  if (priority !== pick.priority) return priority > pick.priority;
  return winsTie(signal, zone, pick, zones[pick.signal.component]!);
};

const selectDamage = (signals: readonly DamageSignal[], zones: DamageZones, now: number, settleMs: number, wheelDetachedRank: number): DamagePick | undefined => {
  const mechanicalDamage = signals.some((signal) => signal.kind !== "bodywork" && (zones[signal.component]!.current ?? 0) > 0);
  let pick: DamagePick | undefined;
  for (const signal of signals) {
    const zone = zones[signal.component]!;
    if (!confirmZone(signal, zones, zone, now, mechanicalDamage, settleMs)) continue;
    const priority = signalPriority(signal, wheelDetachedRank);
    if (outranks(signal, priority, zone, pick, zones)) pick = { signal, priority };
  }
  return pick;
};

const FAMILY_ORDER = new Map<string, number>(RACE_EVENT_DETECTORS.map((descriptor, index) => [descriptor.family, index]));
const DAMAGE_ORDER = FAMILY_ORDER.get("DamageReporting")!;
const precedingEventCount = (batch: RaceEventBatchV1): number =>
  batch.events.filter((event) => (FAMILY_ORDER.get(event.family) ?? Infinity) < DAMAGE_ORDER).length;

const spokenEvent = (batch: RaceEventBatchV1, signal: DamageSignal, zone: DamageZone): RaceEventV1 => ({
  eventKey: "damage-reported",
  payload: { component: signal.component, level: zone.reported, value: zone.value },
  evidenceSemanticIds: [signal.semanticId as RaceEventV1["evidenceSemanticIds"][number]],
  family: "DamageReporting",
  eventId: `${batch.streamId}/${batch.timelineEpoch}/${batch.sourceSequence}/DamageReporting/damage-reported/${precedingEventCount(batch)}`,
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
    for (const signal of signals) zones[signal.component] ??= { reported: 0, current: 0, value: 0 };
    for (const event of events) applyReading(zones, event);
    if (!signals.length) return [];
    const pick = selectDamage(signals, zones, nowMs, rule.settleMs!, rule.wheelDetachedRank!);
    if (!pick) return [];
    const zone = zones[pick.signal.component]!;
    zone.reported = zone.pending!;
    resetPending(zone);
    const emission: FilterEmission = { event: spokenEvent(batch, pick.signal, zone), priority: pick.signal.critical ? "high" : "normal" };
    return [emission];
  },
};
