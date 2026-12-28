import type { LoadedReplayPart, ReplayPartsSource } from "@raceiq/lap-replay-contracts";

export interface LapOverviewStats {
  wear: readonly (number | null)[];
  temperatures: readonly { id: string; min: number | null; max: number | null }[];
  deployed: number | null;
  recovered: number | null;
  topSpeed: number | null;
  startingFuel: number | null;
  fuelUsed: number | null;
}

interface CompleteReplay extends ReplayPartsSource {
  parts: readonly LoadedReplayPart[];
}

const TEMPERATURE_IDS = [
  "tire.temperature.surface.representative",
  "tire.temperature.core",
  "tire.temperature.carcass.representative",
  "tire.temperature.surface.inner",
  "tire.temperature.surface.middle",
  "tire.temperature.surface.outer",
  "tire.temperature.carcass.left",
  "tire.temperature.carcass.middle",
  "tire.temperature.carcass.right",
  "brakes.brake-temp",
] as const;
const WHEELS = ["FL", "FR", "RL", "RR"] as const;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const wheelValue = (value: unknown, index: number): unknown => Array.isArray(value)
  ? value[index]
  : value && typeof value === "object" ? (value as Record<string, unknown>)[WHEELS[index]!] : undefined;

export function isReplayComplete(source: ReplayPartsSource | null | undefined): source is CompleteReplay {
  return source != null && source.parts.every((part) => part !== null);
}

/** Visits a channel's valid value in every frame of the lap, including frames that repeat the previous one. */
function visitReadings(parts: readonly LoadedReplayPart[], semanticId: string, visit: (value: unknown) => void): void {
  for (const { data } of parts) {
    const channel = data.channels.get(semanticId);
    if (!channel) continue;
    const { numbers } = channel;
    for (let frame = 0; frame < data.frameCount; frame++) {
      const { state, freshness } = channel.qualityAt(frame);
      if ((state != null && state !== "ok") || (freshness != null && freshness !== "fresh")) continue;
      visit(numbers ? numbers[frame] : channel.valueAt(frame));
    }
  }
}

/** Native ERS counters already mean "this lap", so resets and corrections are legitimate and the final valid reading is authoritative. */
function finalCounter(parts: readonly LoadedReplayPart[], semanticId: string): number | null {
  let final: number | null = null;
  visitReadings(parts, semanticId, (value) => {
    if (finite(value) && value >= 0) final = value;
  });
  return final;
}

/** Stays empty until every part of the lap has arrived, so partial totals never show. */
export function summarizeLapOverview(source: ReplayPartsSource | null | undefined): LapOverviewStats {
  const parts = isReplayComplete(source) ? source.parts : [];
  const temperatures = TEMPERATURE_IDS.map((id) => ({ id, min: null as number | null, max: null as number | null }));
  const wear = WHEELS.map(() => ({ first: null as number | null, last: null as number | null, count: 0, reset: false }));
  const fuel = { first: null as number | null, last: null as number | null, count: 0, increased: false };
  const speed = { top: null as number | null };

  visitReadings(parts, "motion.speed", (value) => {
    if (finite(value) && value >= 0) speed.top = Math.max(speed.top ?? value, value);
  });
  visitReadings(parts, "tires.tire-wear", (value) => {
    for (let index = 0; index < WHEELS.length; index++) {
      const current = wheelValue(value, index), wheel = wear[index]!;
      if (!finite(current) || current < 0 || current > 1) continue;
      if (wheel.last !== null && current < wheel.last) wheel.reset = true;
      wheel.first ??= current;
      wheel.last = current;
      wheel.count++;
    }
  });
  visitReadings(parts, "fuel.fuel", (value) => {
    if (!finite(value) || value < 0) return;
    if (fuel.last !== null && value > fuel.last) fuel.increased = true;
    fuel.first ??= value;
    fuel.last = value;
    fuel.count++;
  });
  for (const temperature of temperatures) {
    visitReadings(parts, temperature.id, (value) => {
      for (let index = 0; index < WHEELS.length; index++) {
        const current = wheelValue(value, index);
        if (!finite(current)) continue;
        temperature.min = Math.min(temperature.min ?? current, current);
        temperature.max = Math.max(temperature.max ?? current, current);
      }
    });
  }
  return {
    wear: wear.map((wheel) => wheel.count < 2 || wheel.reset ? null : wheel.last! - wheel.first!),
    temperatures,
    deployed: finalCounter(parts, "fuel.ers-deployed"),
    recovered: finalCounter(parts, "fuel.ers-harvested"),
    topSpeed: speed.top,
    startingFuel: fuel.first,
    fuelUsed: fuel.count >= 2 && !fuel.increased ? fuel.first! - fuel.last! : null,
  };
}
