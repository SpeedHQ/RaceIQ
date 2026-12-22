import type { LiveTelemetryView } from "./live-telemetry-view";

/** F1 25 damage channels, all native percentages. */
export type OpenWheelDamage = { variant: "open-wheel" } & LiveTelemetryView["damage"];

/**
 * Kunos (ACC, AC Evo) `carDamage` channels. Values are native unitless
 * magnitudes with an undocumented scale, so they are never shown as percentages.
 */
export type ClosedWheelState = "ok" | "flat" | "detached";
export type WheelKey = "fl" | "fr" | "rl" | "rr";

export interface ClosedWheelDamage {
  variant: "closed-wheel";
  front?: number;
  rear?: number;
  left?: number;
  right?: number;
  centre?: number;
  wheels?: Partial<Record<WheelKey, ClosedWheelState>>;
}

export type CarDamage = OpenWheelDamage | ClosedWheelDamage;

function readings(damage: CarDamage): (number | undefined)[] {
  if (damage.variant === "closed-wheel") return [damage.front, damage.rear, damage.left, damage.right, damage.centre];
  const wheels = (values: OpenWheelDamage["tyresPct"]) => values ? [values.fl, values.fr, values.rl, values.rr] : [];
  return [
    damage.frontLeftWingPct, damage.frontRightWingPct, damage.rearWingPct, damage.floorPct, damage.diffuserPct, damage.sidepodPct,
    damage.enginePct, damage.drsFault, damage.ersFault, ...wheels(damage.tyresPct), ...wheels(damage.brakesPct),
  ];
}

const zone = (value: number | undefined) => value !== undefined && value >= 0 ? value : undefined;

function maxDent(values: readonly (number | undefined)[], indices: readonly number[]): number | undefined {
  let result: number | undefined;
  for (const index of indices) {
    const value = values[index];
    if (value !== undefined && value >= 0 && (result === undefined || value > result)) result = value;
  }
  return result;
}

const WHEEL_KEYS: readonly WheelKey[] = ["fl", "fr", "rl", "rr"];

function lmuWheels(view: LiveTelemetryView): Partial<Record<WheelKey, ClosedWheelState>> | undefined {
  const flat = view.valuesBySemanticId["tires.wheel-flat"];
  const detached = view.valuesBySemanticId["tires.wheel-detached"];
  if (!Array.isArray(flat) && !Array.isArray(detached)) return undefined;
  const wheels: Partial<Record<WheelKey, ClosedWheelState>> = {};
  WHEEL_KEYS.forEach((key, index) => {
    const detachedValue = Array.isArray(detached) ? detached[index] : undefined;
    const flatValue = Array.isArray(flat) ? flat[index] : undefined;
    if (detachedValue === 1 || detachedValue === true) wheels[key] = "detached";
    else if (flatValue === 1 || flatValue === true) wheels[key] = "flat";
    else if (detachedValue === 0 || detachedValue === false || flatValue === 0 || flatValue === false) wheels[key] = "ok";
  });
  return Object.keys(wheels).length > 0 ? wheels : undefined;
}

function lmuDamage(view: LiveTelemetryView): ClosedWheelDamage | undefined {
  const hasDent = Object.hasOwn(view.valuesBySemanticId, "damage.dent-severity");
  const wheels = lmuWheels(view);
  if (!hasDent && wheels === undefined) return undefined;
  const raw = view.valuesBySemanticId["damage.dent-severity"];
  if (!Array.isArray(raw) || raw.length < 8) return { variant: "closed-wheel", ...(wheels ? { wheels } : {}) };
  const values = raw.map((value) => typeof value === "number" && Number.isFinite(value) ? value : undefined);
  // LMU dentSeverity order: front, front-left, left, rear-left, rear, rear-right, right, front-right.
  return {
    variant: "closed-wheel",
    front: maxDent(values, [0]),
    rear: maxDent(values, [4]),
    left: maxDent(values, [1, 2, 3]),
    right: maxDent(values, [5, 6, 7]),
    ...(wheels ? { wheels } : {}),
  };
}

/** Damage the diagram can draw for this simulator, or undefined when the game reports none. */
export function carDamageFromView(view: LiveTelemetryView): CarDamage | undefined {
  if (view.simulator === "f1-2025") return { variant: "open-wheel", ...view.damage };
  if (view.simulator === "lmu") return lmuDamage(view);
  if (view.simulator !== "acc" && view.simulator !== "ac-evo") return undefined;
  const zones = view.damage.carDamage;
  return {
    variant: "closed-wheel",
    front: zone(zones?.front), rear: zone(zones?.rear), left: zone(zones?.left), right: zone(zones?.right), centre: zone(zones?.centre),
  };
}

function knownWheelStates(damage: CarDamage): ClosedWheelState[] {
  if (damage.variant !== "closed-wheel" || !damage.wheels) return [];
  return Object.values(damage.wheels).filter((state): state is ClosedWheelState => state !== undefined);
}

export function hasDamageReading(damage: CarDamage): boolean {
  return readings(damage).some((value) => value !== undefined) || knownWheelStates(damage).length > 0;
}

export function isUndamaged(damage: CarDamage): boolean {
  const values = readings(damage);
  const wheels = knownWheelStates(damage);
  const hasReading = values.some((value) => value !== undefined) || wheels.length > 0;
  return hasReading && !values.some((value) => value !== undefined && value > 0) && !wheels.some((state) => state !== "ok");
}
