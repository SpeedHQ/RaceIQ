import type { StintForecast } from "./race-plan-projection";

export const wheels = ["FL", "FR", "RL", "RR"] as const;

export type StintStatus = "ok" | "warning" | "danger";

export interface PlanOverview {
  stops: number;
  totalLaps: number | null;
  fuelTotal: number | null;
  lowestFuel: { value: number; stint: number } | null;
  worstTire: { health: number; wheel: string; stint: number } | null;
}

export function stintAlerts(forecast: StintForecast) {
  const known = forecast.tires.filter((tire) => tire.health != null);
  return {
    lowFuel: forecast.fuelWarning,
    tireDead: known.some((tire) => tire.health! <= tire.deadPct),
    tireCliff: known.some((tire) => tire.health! <= tire.cliffPct),
  };
}

export function stintStatus(forecast: StintForecast): StintStatus {
  const { lowFuel, tireDead, tireCliff } = stintAlerts(forecast);
  if (lowFuel || tireDead) return "danger";
  return tireCliff ? "warning" : "ok";
}

export function worstTireOf(forecast: StintForecast): { health: number; wheel: string } | null {
  let worst: { health: number; wheel: string } | null = null;
  forecast.tires.forEach((tire, index) => {
    if (tire.health != null && (worst == null || tire.health < worst.health)) worst = { health: tire.health, wheel: wheels[index]! };
  });
  return worst;
}

export function derivePlanOverview(forecasts: readonly StintForecast[], totalLaps: number | null): PlanOverview {
  const allConsumed = forecasts.length > 0 && forecasts.every((forecast) => forecast.consumed != null);
  let lowestFuel: PlanOverview["lowestFuel"] = null;
  let worstTire: PlanOverview["worstTire"] = null;
  forecasts.forEach((forecast, index) => {
    if (forecast.fuelEnd != null && (lowestFuel == null || forecast.fuelEnd < lowestFuel.value)) lowestFuel = { value: forecast.fuelEnd, stint: index + 1 };
    const tire = worstTireOf(forecast);
    if (tire && (worstTire == null || tire.health < worstTire.health)) worstTire = { ...tire, stint: index + 1 };
  });
  return {
    stops: Math.max(0, forecasts.length - 1),
    totalLaps,
    fuelTotal: allConsumed ? forecasts.reduce((sum, forecast) => sum + forecast.consumed!, 0) : null,
    lowestFuel,
    worstTire,
  };
}
