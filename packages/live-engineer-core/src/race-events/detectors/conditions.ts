import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { enumCode } from "../common";
import { defineHandler, type Emit } from "../types";

const RAIN_SAMPLE_INTERVAL_MS = 10000;

interface RainState { sampled?: number; bucket?: string }
interface RainReading { intensity: number; bucket: string }

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const createRainState = (): RainState => ({});

function stepRain(
  state: RainState,
  sessionTimeMs: number,
  emit: Emit<"rain-changed", "rain-changed">,
  id: TelemetryVariableId,
  read: () => RainReading | null,
): void {
  if (state.sampled !== undefined && sessionTimeMs - state.sampled < RAIN_SAMPLE_INTERVAL_MS) return;
  const reading = read();
  if (!reading) return;
  const old = state.bucket;
  state.sampled = sessionTimeMs;
  state.bucket = reading.bucket;
  if (old && old !== reading.bucket) emit("rain-changed", { intensity: reading.intensity, bucket: reading.bucket }, [id]);
}

export const rainChangedFromWeatherType = defineHandler({
  event: "rain-changed", method: "weather type bucket",
  requires: ["weather.weather-type"], readiness: [], optional: [],
  emits: ["rain-changed"],
  createState: createRainState,
  run({ frame, sessionTimeMs }, state, emit) {
    const raw = frame.ok("weather.weather-type");
    stepRain(state, sessionTimeMs, emit, "weather.weather-type", () => {
      if (typeof raw !== "string" || !/^[0-5]$/.test(raw)) return null;
      const weather = Number(raw);
      return { intensity: weather, bucket: weather <= 2 ? "clear" : weather === 3 ? "light" : "heavy" };
    });
  },
});

export const rainChangedFromRainCode = defineHandler({
  event: "rain-changed", method: "rain intensity code bucket",
  requires: ["weather.rain-intensity-code"], readiness: [], optional: [],
  emits: ["rain-changed"],
  createState: createRainState,
  run({ frame, sessionTimeMs }, state, emit) {
    const raw = enumCode(frame.ok("weather.rain-intensity-code"));
    stepRain(state, sessionTimeMs, emit, "weather.rain-intensity-code", () => {
      if (raw === undefined || raw < 0 || raw > 5) return null;
      return { intensity: raw, bucket: raw === 0 ? "clear" : raw <= 2 ? "light" : "heavy" };
    });
  },
});

export const rainChangedFromRainIntensity = defineHandler({
  event: "rain-changed", method: "rain intensity bucket",
  requires: ["weather.rain-intensity"], readiness: [], optional: [],
  emits: ["rain-changed"],
  createState: createRainState,
  run({ frame, sessionTimeMs }, state, emit) {
    const raw = frame.ok("weather.rain-intensity");
    stepRain(state, sessionTimeMs, emit, "weather.rain-intensity", () => {
      if (!finite(raw)) return null;
      return { intensity: raw, bucket: raw <= 0 ? "clear" : raw < 0.5 ? "light" : "heavy" };
    });
  },
});

const RAIN_START_PERCENT = 2;
const HEAVY_RAIN_PERCENT = 50;
const HEAVY_RAIN_EASED_PERCENT = 45;

/** Leaving a bucket takes a lower value than entering it, so rain hovering at a boundary is called once. */
const rainPercentBucket = (percent: number, previous: string | undefined): string => {
  if (percent >= (previous === "heavy" ? HEAVY_RAIN_EASED_PERCENT : HEAVY_RAIN_PERCENT)) return "heavy";
  const raining = previous === "light" || previous === "heavy" ? percent > 0 : percent >= RAIN_START_PERCENT;
  return raining ? "light" : "clear";
};

export const rainChangedFromRainPercent = defineHandler({
  event: "rain-changed", method: "rain percentage bucket with separate enter and leave thresholds",
  requires: ["weather.rain-percent"], readiness: [], optional: [],
  emits: ["rain-changed"],
  createState: createRainState,
  run({ frame, sessionTimeMs }, state, emit) {
    const percent = frame.ok("weather.rain-percent");
    stepRain(state, sessionTimeMs, emit, "weather.rain-percent", () =>
      finite(percent) && percent >= 0 && percent <= 100 ? { intensity: percent, bucket: rainPercentBucket(percent, state.bucket) } : null);
  },
});
