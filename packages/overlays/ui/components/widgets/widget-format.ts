import type { TireTemperatureReading } from "@raceiq/scene-3d/tire-temperature-profile";
import type { OverlayConfig } from "../../lib/streaming-config";
import type { OverlayCorner, OverlayData, OverlayPressure } from "../../lib/streaming-data";
import { formatSignedSeconds } from "../../lib/overlay-widgets/timing-common";

const LITRES_PER_US_GALLON = 3.785411784;

export function formatPressureValue({ value, unit }: OverlayPressure): string {
  return value.toFixed(unit === "psi" ? 1 : 0);
}

type OverlayTireWheel = NonNullable<OverlayData["tires"]>["wheels"][OverlayCorner];

/** Only bands the game reports, in the order they are drawn; the single carcass reading is dropped when a left/middle/right split exists. */
export function temperatureReadings(wheel: OverlayTireWheel, outerSide: "left" | "right"): TireTemperatureReading[] {
  const readings: TireTemperatureReading[] = [];
  if (wheel.surfaceProfileC) {
    const { inner, middle, outer } = wheel.surfaceProfileC;
    const outerFirst: TireTemperatureReading[] = [{ kind: "outer", value: outer }, { kind: "middle", value: middle }, { kind: "inner", value: inner }];
    readings.push(...(outerSide === "left" ? outerFirst : outerFirst.reverse()));
  } else if (wheel.tempC !== undefined) readings.push({ kind: "surface", value: wheel.tempC });
  if (wheel.coreTempC !== undefined) readings.push({ kind: "core", value: wheel.coreTempC });
  if (wheel.carcassBandsC === undefined && wheel.carcassTempC !== undefined) readings.push({ kind: "carcass", value: wheel.carcassTempC });
  return readings.length > 0 || wheel.carcassBandsC !== undefined ? readings : [{ kind: "surface", value: null }];
}

type OverlayFuelData = NonNullable<OverlayData["fuel"]>;
export type DisplayFuel = Omit<OverlayFuelData, "unit"> & { unit: OverlayFuelData["unit"] | "gal"; capacity?: number; capacityUnit: "L" | "gal" };

/** Litres convert to US gallons for imperial; percentage readings keep their native unit. */
export function fuelAmountForDisplay(amount: number, nativeUnit: OverlayFuelData["unit"], unit: OverlayConfig["unit"]): { amount: number; unit: DisplayFuel["unit"] } {
  return nativeUnit === "L" && unit === "imperial" ? { amount: amount / LITRES_PER_US_GALLON, unit: "gal" } : { amount, unit: nativeUnit };
}

export function fuelForDisplay(fuel: OverlayFuelData, unit: OverlayConfig["unit"]): DisplayFuel {
  const imperial = unit === "imperial";
  const toDisplay = (litres: number | undefined) => litres === undefined || !imperial ? litres : litres / LITRES_PER_US_GALLON;
  const capacity = { capacity: toDisplay(fuel.capacityL), capacityUnit: imperial ? "gal" as const : "L" as const };
  if (fuel.unit !== "L" || !imperial) return { ...fuel, ...capacity };
  return { ...fuel, ...capacity, amount: fuel.amount / LITRES_PER_US_GALLON, perLap: toDisplay(fuel.perLap), unit: "gal" };
}

export function formatFuelCapacity(fuel: DisplayFuel): string | undefined {
  return fuel.capacity === undefined ? undefined : `${fuel.capacity.toFixed(1)} ${fuel.capacityUnit}`;
}

export function sessionLapText(lapNumber: number | undefined, totalLaps: number | undefined): string {
  if (lapNumber !== undefined) return totalLaps !== undefined ? `${lapNumber} / ${totalLaps}` : String(lapNumber);
  return totalLaps !== undefined ? `— / ${totalLaps}` : "—";
}

export function relativeGapText(isPlayer: boolean, gapS: number | undefined): string {
  return isPlayer ? "" : `${formatSignedSeconds(gapS)}${gapS === undefined ? "" : "s"}`;
}
