import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";

/** F1 25 damage channels, all native percentages. */
export type OpenWheelDamage = { variant: "open-wheel" } & LiveTelemetryView["damage"];

/**
 * Kunos (ACC, AC Evo) `carDamage` channels. Values are native unitless
 * magnitudes with an undocumented scale, so they are never shown as percentages.
 */
export interface ClosedWheelDamage {
  variant: "closed-wheel";
  front?: number;
  rear?: number;
  left?: number;
  right?: number;
  centre?: number;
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

export function hasDamageReading(damage: CarDamage): boolean {
  return readings(damage).some((value) => value !== undefined);
}

export function isUndamaged(damage: CarDamage): boolean {
  const values = readings(damage);
  return values.some((value) => value !== undefined) && !values.some((value) => value !== undefined && value > 0);
}
