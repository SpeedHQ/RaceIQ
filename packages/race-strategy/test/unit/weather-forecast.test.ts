import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import {
  clearSessionForecast,
  forecastForPacket,
  getSessionForecast,
  normalizeForecast,
  rememberSessionForecast,
} from "@raceiq/race-strategy-core/server/weather-forecast";

function f1Packet(samples: { timeOffsetMinutes: number; weather: number; rainPercentage: number }[]): TelemetryPacket {
  return {
    gameId: "f1-2025",
    f1: { weatherForecastSamples: samples },
  } as unknown as TelemetryPacket;
}

function accPacket(forecast: { rainIntensityIn10min?: number | null; rainIntensityIn30min?: number | null }): TelemetryPacket {
  return { gameId: "acc", acc: forecast } as unknown as TelemetryPacket;
}

function lmuPacket(race: Record<string, { sky: number; temperatureC: number; rainChance: number }>): TelemetryPacket {
  return { gameId: "lmu", lmu: { weatherForecast: { race } } } as unknown as TelemetryPacket;
}

describe("normalizeForecast", () => {
  test("maps F1 forecast samples to wetness buckets, deduplicating minutes and sorting", () => {
    const forecast = normalizeForecast(f1Packet([
      { timeOffsetMinutes: 30, weather: 3, rainPercentage: 50 },
      { timeOffsetMinutes: 0, weather: 0, rainPercentage: 0 },
      { timeOffsetMinutes: 10, weather: 2, rainPercentage: 0 },
      { timeOffsetMinutes: 20, weather: 3, rainPercentage: 20 },
      { timeOffsetMinutes: 40, weather: 4, rainPercentage: 80 },
      { timeOffsetMinutes: 50, weather: 5, rainPercentage: 100 },
      { timeOffsetMinutes: 0, weather: 4, rainPercentage: 100 },
    ]));
    expect(forecast).toEqual([
      { minutesFromNow: 0, wetness: "dry" },
      { minutesFromNow: 10, wetness: "dry" },
      { minutesFromNow: 20, wetness: "damp" },
      { minutesFromNow: 30, wetness: "wet" },
      { minutesFromNow: 40, wetness: "very-wet" },
      { minutesFromNow: 50, wetness: "very-wet" },
    ]);
  });

  test("maps ACC 10- and 30-minute rain intensity and omits absent legacy channels", () => {
    expect(normalizeForecast(accPacket({ rainIntensityIn10min: 1, rainIntensityIn30min: 4 }))).toEqual([
      { minutesFromNow: 10, wetness: "damp" },
      { minutesFromNow: 30, wetness: "very-wet" },
    ]);
    expect(normalizeForecast(accPacket({ rainIntensityIn10min: 0, rainIntensityIn30min: 2 }))).toEqual([
      { minutesFromNow: 10, wetness: "dry" },
      { minutesFromNow: 30, wetness: "wet" },
    ]);
    expect(normalizeForecast(accPacket({}))).toEqual([]);
  });

  test("maps LMU race forecast nodes to minutes and wetness buckets", () => {
    const forecast = normalizeForecast(lmuPacket({
      START: { sky: 0, temperatureC: 22, rainChance: 0 },
      NODE_25: { sky: 1, temperatureC: 21.5, rainChance: 0.25 },
      NODE_50: { sky: 2, temperatureC: 20, rainChance: 0.5 },
      NODE_75: { sky: 3, temperatureC: 19, rainChance: 0.75 },
      FINISH: { sky: 4, temperatureC: 18, rainChance: 1 },
    }), 6000);
    expect(forecast).toEqual([
      { minutesFromNow: 0, wetness: "dry" },
      { minutesFromNow: 25, wetness: "damp" },
      { minutesFromNow: 50, wetness: "wet" },
      { minutesFromNow: 75, wetness: "very-wet" },
      { minutesFromNow: 100, wetness: "very-wet" },
    ]);
    expect(normalizeForecast(lmuPacket({ START: { sky: 4, temperatureC: 18, rainChance: 1 } }))).toEqual([]);
    expect(normalizeForecast({ gameId: "lmu", lmu: {} } as unknown as TelemetryPacket, 6000)).toEqual([]);
  });

  test("returns no forecast for sims without native forecast channels", () => {
    expect(normalizeForecast({ gameId: "iracing" } as unknown as TelemetryPacket)).toEqual([]);
    expect(normalizeForecast({ gameId: "fm-2023" } as unknown as TelemetryPacket)).toEqual([]);
    expect(normalizeForecast({ gameId: "ac-evo" } as unknown as TelemetryPacket)).toEqual([]);
    expect(forecastForPacket({ gameId: "iracing" } as unknown as TelemetryPacket)).toEqual({ forecast: [], source: "none" });
    expect(forecastForPacket(f1Packet([{ timeOffsetMinutes: 0, weather: 0, rainPercentage: 0 }])).source).toBe("game");
  });
});

describe("live session forecast cache", () => {
  test("remembers, reads, and clears the forecast for a session", () => {
    const sessionId = 987654;
    clearSessionForecast(sessionId);
    expect(getSessionForecast(sessionId)).toEqual([]);
    rememberSessionForecast(sessionId, f1Packet([{ timeOffsetMinutes: 0, weather: 0, rainPercentage: 0 }]));
    expect(getSessionForecast(sessionId)).toEqual([{ minutesFromNow: 0, wetness: "dry" }]);
    clearSessionForecast(sessionId);
    expect(getSessionForecast(sessionId)).toEqual([]);
  });
});
