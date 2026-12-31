import { getLapsOfVersion } from "@raceiq/db/experiment-run-queries";
import { deriveFuelPerLap } from "@raceiq/game-sdk/lap-analysis/lap-fuel-tyre";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import type { ExperimentVersionSummary, VersionCornerSummary } from "@raceiq/shared/racing/experiments/summary";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getLapById } from "../db/lap-read-queries";
import { isCountedLap } from "./lap-rules";

type Corner = keyof ExperimentVersionSummary["corners"];
type VersionLap = Awaited<ReturnType<typeof getLapsOfVersion>>[number];

interface LapMeasures {
  /** Changes when the lap is cut from its recording again. */
  frameCount: number | null;
  fuelPerLap: number | null;
  topSpeedMps: number | null;
  corners: Record<Corner, VersionCornerSummary>;
}

const CHANNELS = {
  FL: { wear: "TireWearFL", core: "TireCarcassTempFL", pressure: "TirePressureFrontLeft", brake: "BrakeTempFrontLeft" },
  FR: { wear: "TireWearFR", core: "TireCarcassTempFR", pressure: "TirePressureFrontRight", brake: "BrakeTempFrontRight" },
  RL: { wear: "TireWearRL", core: "TireCarcassTempRL", pressure: "TirePressureRearLeft", brake: "BrakeTempRearLeft" },
  RR: { wear: "TireWearRR", core: "TireCarcassTempRR", pressure: "TirePressureRearRight", brake: "BrakeTempRearRight" },
} as const satisfies Record<Corner, Record<string, keyof TelemetryPacket>>;

const MAX_CACHED_LAPS = 500;
const measuredLaps = new Map<number, LapMeasures>();

function average(values: readonly (number | null)[]): number | null {
  let sum = 0;
  let count = 0;
  for (const value of values) {
    if (value === null) continue;
    sum += value;
    count++;
  }
  return count ? sum / count : null;
}

/** Games leave a channel they do not send at zero, below it, or without a number. */
function sent(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

interface Total {
  sum: number;
  count: number;
}

function addSent(total: Total, value: number | undefined): void {
  if (!sent(value)) return;
  total.sum += value;
  total.count++;
}

const mean = ({ sum, count }: Total): number | null => (count ? sum / count : null);

function wearOver(packets: readonly TelemetryPacket[], field: "TireWearFL" | "TireWearFR" | "TireWearRL" | "TireWearRR"): number | null {
  const known = (packet: TelemetryPacket) => Number.isFinite(packet[field]) && packet[field] >= 0;
  const first = packets.find(known);
  const last = packets.findLast(known);
  if (!first || !last || first === last || last[field] < first[field]) return null;
  return (last[field] - first[field]) * 100;
}

function measureCorner(packets: readonly TelemetryPacket[], corner: Corner, sendsWear: boolean): VersionCornerSummary {
  const { wear, core, pressure, brake } = CHANNELS[corner];
  const coreTemps: Total = { sum: 0, count: 0 };
  const pressures: Total = { sum: 0, count: 0 };
  let peakBrake = 0;
  for (const packet of packets) {
    const brakeTemp = packet[brake];
    addSent(coreTemps, packet[core]);
    addSent(pressures, packet[pressure]);
    if (sent(brakeTemp) && brakeTemp > peakBrake) peakBrake = brakeTemp;
  }
  return {
    wearPerLap: sendsWear ? wearOver(packets, wear) : null,
    coreTempC: mean(coreTemps),
    pressurePsi: mean(pressures),
    peakBrakeTempC: peakBrake || null,
  };
}

function perCorner<T>(read: (corner: Corner) => T): Record<Corner, T> {
  return { FL: read("FL"), FR: read("FR"), RL: read("RL"), RR: read("RR") };
}

function measure(packets: TelemetryPacket[], gameId: string, frameCount: number | null): LapMeasures {
  const sendsWear = resolveAnalysisTelemetry(tryGetServerGame(gameId)).tireWearRate.source !== "unavailable";
  let topSpeed = 0;
  for (const packet of packets) if (sent(packet.Speed) && packet.Speed > topSpeed) topSpeed = packet.Speed;
  return {
    frameCount,
    fuelPerLap: deriveFuelPerLap(packets) ?? null,
    topSpeedMps: topSpeed || null,
    corners: perCorner((corner) => measureCorner(packets, corner, sendsWear)),
  };
}

async function measuresOf(lap: VersionLap, gameId: string): Promise<LapMeasures | null> {
  const cached = measuredLaps.get(lap.id);
  if (cached && cached.frameCount === lap.rawFrameCount) return cached;
  const telemetry = (await getLapById(lap.id))?.telemetry;
  if (!telemetry?.length) return null;
  const measures = measure(telemetry, gameId, lap.rawFrameCount);
  measuredLaps.delete(lap.id);
  if (measuredLaps.size >= MAX_CACHED_LAPS) measuredLaps.delete(measuredLaps.keys().next().value!);
  measuredLaps.set(lap.id, measures);
  return measures;
}

function averageSectors(laps: readonly VersionLap[]): number[] | null {
  const timed = laps.flatMap(({ sectorTimes }) => sectorTimes?.length && sectorTimes.every((time) => time > 0) ? [sectorTimes] : []);
  const [first] = timed;
  if (!first || timed.some((sectors) => sectors.length !== first.length)) return null;
  return first.map((_, sector) => average(timed.map((sectors) => sectors[sector]!))!);
}

export async function summarizeVersion(versionId: number, gameId: string): Promise<ExperimentVersionSummary> {
  const laps = (await getLapsOfVersion(versionId)).filter(isCountedLap);
  const measures: (LapMeasures | null)[] = [];
  for (const lap of laps) measures.push(await measuresOf(lap, gameId));
  const measured = measures.filter((lap) => lap !== null);
  const cornerAverage = (corner: Corner, value: keyof VersionCornerSummary) => average(measured.map((lap) => lap.corners[corner][value]));
  return {
    versionId,
    lapIds: laps.map((lap) => lap.id),
    bestLapSec: laps.length ? Math.min(...laps.map((lap) => lap.lapTime)) : null,
    averageLapSec: average(laps.map((lap) => lap.lapTime)),
    sectorAveragesSec: averageSectors(laps),
    fuelPerLap: average(laps.map((lap, index) => lap.fuelPerLap ?? measures[index]?.fuelPerLap ?? null)),
    topSpeedMps: average(measured.map((lap) => lap.topSpeedMps)),
    corners: perCorner((corner) => ({
      wearPerLap: cornerAverage(corner, "wearPerLap"),
      coreTempC: cornerAverage(corner, "coreTempC"),
      pressurePsi: cornerAverage(corner, "pressurePsi"),
      peakBrakeTempC: cornerAverage(corner, "peakBrakeTempC"),
    })),
  };
}
