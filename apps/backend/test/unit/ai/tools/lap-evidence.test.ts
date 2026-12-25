import { expect, test } from "bun:test";
import { RequestContext } from "@mastra/core/request-context";
import { projectRacingLinePacket } from "@raceiq/analysis-core/racing/analysis/laps/insights/driving-advanced";
import { allowReferenceLap, bindLapScope, resolveScopedLap } from "@raceiq/assistant/mastra/tools/lap-scope";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const line = Array.from({ length: 64 }, (_, i) => ({ x: 100 + i, z: 50 }));
const at = (x: number, z: number) => projectRacingLinePacket({ PositionX: x, PositionZ: z } as TelemetryPacket, line, -1);

test("straight reference retains lateral metres without creating an overshoot finding", () => {
  expect(at(130.5, 50).signedLateral).toBe(0);
  expect(at(130.5, 52)).toMatchObject({ signedLateral: 2, direction: 0, offset: undefined });
  expect(at(130.5, 48).signedLateral).toBe(-2);
  expect(at(130.5, 65).signedLateral).toBeUndefined();
  expect(at(NaN, 50).signedLateral).toBeUndefined();
});

test("model-provided context cannot authorize laps or guess a comparison side", () => {
  const context = new RequestContext();
  context.set("lapIds", [99]);
  expect(() => resolveScopedLap(context, 99)).toThrow("No laps");
  bindLapScope(context, [4, 5]);
  expect(() => resolveScopedLap(context)).toThrow("Specify lapId");
  expect(() => resolveScopedLap(context, 99)).toThrow("outside this request");
  expect(resolveScopedLap(context, 5)).toBe(5);
  expect(resolveScopedLap(bindLapScope(undefined, [4, 4]))).toBe(4);
});

test("a tool-resolved reference lap is readable without becoming the default lap", () => {
  const context = bindLapScope(undefined, [4]);
  allowReferenceLap(context, 9);
  expect(resolveScopedLap(context, 9)).toBe(9);
  expect(resolveScopedLap(context)).toBe(4);
  expect(() => resolveScopedLap(context, 10)).toThrow("outside this request");
  bindLapScope(context, [4]);
  expect(() => resolveScopedLap(context, 9)).toThrow("outside this request");
});
