import { and, desc, eq, sql } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import type { FuelCalculatorBaseline, FuelCalculatorRecorded } from "@raceiq/shared/racing/fuel-calculator";
import { readDb } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { deriveFuelPerLap, deriveTyreWear } from "@raceiq/game-sdk/lap-analysis/lap-fuel-tyre";
import { getLapsByIds } from "./lap-read-queries";
import { setLapMetrics } from "./lap-mutation-queries";

const BASELINE_LAPS = 10;
const CANDIDATE_LAPS = 30;
const OUTLIER_FRACTION = 0.25;

export const NO_LIVE_FUEL_BASELINE: FuelCalculatorBaseline = {
  live: false,
  carOrdinal: null,
  trackOrdinal: null,
  recorded: null,
  unit: null,
};

export interface FuelLapSample {
  fuelPerLap: number;
  lapTimeSeconds: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function summarizeFuelSamples(samples: readonly FuelLapSample[]): FuelCalculatorRecorded | null {
  if (samples.length === 0) return null;
  const mid = median(samples.map((sample) => sample.fuelPerLap));
  const kept = samples.filter((sample) => Math.abs(sample.fuelPerLap - mid) <= mid * OUTLIER_FRACTION);
  if (kept.length === 0) return null;
  const mean = (pick: (sample: FuelLapSample) => number) => kept.reduce((sum, sample) => sum + pick(sample), 0) / kept.length;
  return {
    fuelPerLap: round(mean((sample) => sample.fuelPerLap), 4),
    avgLapTimeMs: Math.round(mean((sample) => sample.lapTimeSeconds) * 1000),
    sampleLaps: kept.length,
  };
}

export function fuelUnitForGame(gameId: GameId): "L" | "%" {
  return tryGetServerGame(gameId)?.telemetry.fuel.packetUnit === "fraction" ? "%" : "L";
}

/** Newest valid pace laps of one game/car/track, fuel derived lazily like /lap-metrics. */
export async function getRecordedFuelBaseline(gameId: GameId, carId: string, trackId: string): Promise<{ recorded: FuelCalculatorRecorded | null; unit: "L" | "%" }> {
  const unit = fuelUnitForGame(gameId);
  const candidates = await readDb
    .select({ id: laps.id, lapTime: laps.lapTime, fuelPerLap: laps.fuelPerLap, tyreWear: laps.tyreWear })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(
      eq(sessions.gameId, gameId),
      eq(sessions.carId, carId),
      eq(sessions.trackId, trackId),
      sql`COALESCE(${sessions.ownership}, 'mine') != 'others'`,
      eq(laps.isValid, true),
      sql`${laps.lapTime} > 0`,
      sql`(${laps.classification} IS NULL OR ${laps.classification} = 'pace')`,
    ))
    .orderBy(desc(laps.id))
    .limit(CANDIDATE_LAPS)
    .all();

  const missIds = candidates.filter((lap) => lap.fuelPerLap == null && lap.tyreWear == null).map((lap) => lap.id);
  const telemetryById = new Map((await getLapsByIds(missIds)).map((lap) => [lap.id, lap.telemetry]));

  const samples: FuelLapSample[] = [];
  for (const lap of candidates) {
    if (samples.length >= BASELINE_LAPS) break;
    let fuel = lap.fuelPerLap ?? undefined;
    const telemetry = telemetryById.get(lap.id);
    if (telemetry) {
      fuel = deriveFuelPerLap(telemetry);
      await setLapMetrics(lap.id, fuel ?? null, deriveTyreWear(telemetry) ?? null);
    }
    if (fuel == null || !(fuel > 0)) continue;
    samples.push({ fuelPerLap: unit === "%" ? fuel * 100 : fuel, lapTimeSeconds: lap.lapTime });
  }
  return { recorded: summarizeFuelSamples(samples), unit };
}
