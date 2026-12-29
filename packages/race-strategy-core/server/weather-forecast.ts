import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { LMU_FORECAST_NODES, type LmuForecast } from "@raceiq/shared/telemetry/lmu-rest-channels";
import type { ForecastSample, WetnessBucket } from "@raceiq/shared/racing/strategy/race-time-strategy";

const LMU_NODE_FRACTION: Record<(typeof LMU_FORECAST_NODES)[number], number> = {
  START: 0,
  NODE_25: 0.25,
  NODE_50: 0.5,
  NODE_75: 0.75,
  FINISH: 1,
};

function normalizedRainFraction(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  return value > 1 ? Math.min(1, value / 100) : value;
}

function f1ForecastBucket(weather: number, rainPercentage: number): WetnessBucket {
  if (!Number.isFinite(weather) || weather < 0 || weather > 5) return "unknown";
  if (weather <= 2) return "dry";
  const rain = normalizedRainFraction(rainPercentage) ?? 0;
  if (weather === 3) return rain >= 0.35 ? "wet" : "damp";
  if (weather === 4) return rain >= 0.7 ? "very-wet" : "wet";
  return "very-wet";
}

function accForecastBucket(code: number): WetnessBucket {
  if (!Number.isFinite(code) || code < 0) return "unknown";
  if (code === 0) return "dry";
  if (code <= 1) return "damp";
  if (code <= 3) return "wet";
  return "very-wet";
}

function lmuForecastBucket(rainChance: number): WetnessBucket {
  const chance = normalizedRainFraction(rainChance);
  if (chance === null) return "unknown";
  if (chance === 0) return "dry";
  if (chance <= 0.25) return "damp";
  if (chance <= 0.6) return "wet";
  return "very-wet";
}

function f1Forecast(packet: TelemetryPacket): ForecastSample[] {
  const samples = packet.f1?.weatherForecastSamples;
  if (!samples || samples.length === 0) return [];
  const byMinute = new Map<number, ForecastSample>();
  for (const sample of samples) {
    if (!Number.isFinite(sample.timeOffsetMinutes) || sample.timeOffsetMinutes < 0) continue;
    const wetness = f1ForecastBucket(sample.weather, sample.rainPercentage);
    if (wetness === "unknown") continue;
    const minutes = sample.timeOffsetMinutes;
    if (!byMinute.has(minutes)) byMinute.set(minutes, { minutesFromNow: minutes, wetness });
  }
  return [...byMinute.values()].sort((a, b) => a.minutesFromNow - b.minutesFromNow);
}

function accForecast(packet: TelemetryPacket): ForecastSample[] {
  if (packet.gameId !== "acc" || !packet.acc) return [];
  const samples: ForecastSample[] = [];
  const tenMinute = packet.acc.rainIntensityIn10min;
  if (tenMinute != null) {
    const wetness = accForecastBucket(tenMinute);
    if (wetness !== "unknown") samples.push({ minutesFromNow: 10, wetness });
  }
  const thirtyMinute = packet.acc.rainIntensityIn30min;
  if (thirtyMinute != null) {
    const wetness = accForecastBucket(thirtyMinute);
    if (wetness !== "unknown") samples.push({ minutesFromNow: 30, wetness });
  }
  return samples.sort((a, b) => a.minutesFromNow - b.minutesFromNow);
}

// LMU forecast nodes are points through the session, not clock offsets, so they need the race length.
function lmuForecast(forecast: LmuForecast, raceSeconds: number, elapsedSeconds: number): ForecastSample[] {
  const samples: ForecastSample[] = [];
  for (const node of LMU_FORECAST_NODES) {
    const value = forecast[node];
    if (!value) continue;
    const wetness = lmuForecastBucket(value.rainChance);
    if (wetness === "unknown") continue;
    const secondsFromNow = LMU_NODE_FRACTION[node] * raceSeconds - elapsedSeconds;
    if (secondsFromNow < 0) continue;
    samples.push({ minutesFromNow: secondsFromNow / 60, wetness });
  }
  return samples.sort((a, b) => a.minutesFromNow - b.minutesFromNow);
}

export function normalizeForecast(packet: TelemetryPacket, raceSeconds: number | null = null): ForecastSample[] {
  if (packet.gameId === "f1-2025" || packet.f1) return f1Forecast(packet);
  if (packet.gameId === "acc") return accForecast(packet);
  if (packet.gameId === "lmu") {
    const race = packet.lmu?.weatherForecast?.race;
    if (!race || raceSeconds === null || !(raceSeconds > 0)) return [];
    return lmuForecast(race, raceSeconds, Math.max(0, packet.lmu?.scoringElapsedTime ?? 0));
  }
  return [];
}

export function forecastForPacket(packet: TelemetryPacket, raceSeconds: number | null = null): { forecast: ForecastSample[]; source: "game" | "none" } {
  const forecast = normalizeForecast(packet, raceSeconds);
  return { forecast, source: forecast.length > 0 ? "game" : "none" };
}

const liveSessionForecastPackets = new Map<number, TelemetryPacket>();

function hasNativeForecast(packet: TelemetryPacket): boolean {
  return (packet.f1?.weatherForecastSamples?.length ?? 0) > 0
    || packet.acc?.rainIntensityIn10min != null
    || packet.acc?.rainIntensityIn30min != null
    || packet.lmu?.weatherForecast?.race != null;
}

export function rememberSessionForecast(sessionId: number, packet: TelemetryPacket): void {
  if (hasNativeForecast(packet)) liveSessionForecastPackets.set(sessionId, packet);
}

export function getSessionForecast(sessionId: number, raceSeconds: number | null = null): ForecastSample[] {
  const packet = liveSessionForecastPackets.get(sessionId);
  return packet ? normalizeForecast(packet, raceSeconds) : [];
}

export function clearSessionForecast(sessionId?: number): void {
  if (sessionId === undefined) liveSessionForecastPackets.clear();
  else liveSessionForecastPackets.delete(sessionId);
}
