import { afterAll, beforeAll, expect, test } from "bun:test";
import { compareChannelsTool } from "@raceiq/assistant/mastra/tools/compare-channels";
import { lapEvidenceTools } from "@raceiq/assistant/mastra/tools/lap-evidence";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";
import { prepareCapture } from "../../support/session-capture/prepared-captures";
import type { RecordedCapture } from "../../support/session-capture/record-capture";

interface Channel { id: string; order?: string[]; target: Record<string, number | number[]> | null; reference?: Record<string, number | number[]> | null; meanDifference?: number | number[] }
interface Result { channels: Channel[] }

let capture: RecordedCapture;
let ids: number[];
beforeAll(async () => {
  initGameAdapters({ gt7: true });
  initServerGameAdapters();
  capture = await prepareCapture("f1-2025-2026-04-22T11-42-43-029Z");
  ids = capture.laps.map((lap) => lap.lapId);
}, 90_000);
afterAll(() => capture.dispose());

const call = async <T>(tool: { execute?: unknown }, input: object, scope = ids) => (tool.execute as (input: object, context: object) => Promise<T>)(input, { requestContext: bindLapScope(undefined, scope, "f1-2025") });
const run = (input: object, scope = ids) => call<Result>(compareChannelsTool, input, scope);
const mean = (packets: readonly TelemetryPacket[], read: (packet: TelemetryPacket) => number) => packets.reduce((sum, packet) => sum + read(packet), 0) / packets.length;
const channel = (result: Result, id: string) => result.channels.find((entry) => entry.id === id)!;

test("compared channels match the recorded packets of both laps", async () => {
  const [lapId, referenceLapId] = ids;
  const result = await run({ lapId, referenceLapId, channels: ["brakes.brake-temp", "aero.drs-activated"] });
  const target = (await getLapById(lapId!))!.telemetry, reference = (await getLapById(referenceLapId!))!.telemetry;
  const brakes = channel(result, "brakes.brake-temp");
  expect(brakes.order).toEqual(["FL", "FR", "RL", "RR"]);
  expect((brakes.target!.mean as number[])[0]).toBeCloseTo(mean(target, (p) => p.BrakeTempFrontLeft!), 0);
  expect((brakes.target!.mean as number[])[3]).toBeCloseTo(mean(target, (p) => p.BrakeTempRearRight!), 0);
  expect((brakes.meanDifference as number[])[0]).toBeCloseTo(mean(target, (p) => p.BrakeTempFrontLeft!) - mean(reference, (p) => p.BrakeTempFrontLeft!), 0);
  const drs = channel(result, "aero.drs-activated");
  expect(drs.target!.shareOfPacketsOn).toBe(0);
  expect(drs.reference!.shareOfPacketsOn as number).toBeGreaterThan(0.05);
});

test("gears and codes report time at each value, never a mean", async () => {
  const [lapId, referenceLapId] = ids;
  const result = await run({ lapId, referenceLapId, channels: ["inputs.gear", "tires.actual-tyre-compound"] });
  const packets = (await getLapById(lapId!))!.telemetry;
  const gear = channel(result, "inputs.gear") as unknown as { target: { shareOfPacketsByValue: Record<string, number> } };
  expect(gear.target.shareOfPacketsByValue["8"]).toBeCloseTo(mean(packets, (p) => Number(p.Gear === 8)), 3);
  for (const { target, reference, meanDifference } of result.channels) {
    expect(target).not.toHaveProperty("mean");
    expect(reference).not.toHaveProperty("mean");
    expect(meanDifference).toBeUndefined();
  }
});

test("a count channel with fractional readings keeps its mean", async () => {
  const [lapId, referenceLapId] = ids;
  const fuel = channel(await run({ lapId, referenceLapId, channels: ["fuel.laps-remaining"] }), "fuel.laps-remaining");
  expect(fuel.target).toHaveProperty("mean");
  expect(typeof fuel.meanDifference).toBe("number");
});

test("a range that crosses the line covers the rest of the lap", async () => {
  const lapId = ids[0], channels = ["motion.speed"];
  const range = async (start: number, end: number) => channel(await run({ lapId, channels, range: { start, end } }), "motion.speed").target as { min: number; max: number };
  const [whole, middle, wrapped] = [channel(await run({ lapId, channels }), "motion.speed").target as { min: number; max: number }, await range(0.1, 0.9), await range(0.9, 0.1)];
  expect(Math.min(middle.min, wrapped.min)).toBe(whole.min);
  expect(Math.max(middle.max, wrapped.max)).toBe(whole.max);
  expect(wrapped).not.toEqual(middle);
});

test("every listed channel can be read from a lap window", async () => {
  const lapId = ids[0];
  const { channels } = await call<{ channels: Record<string, string> }>(lapEvidenceTools.list_channels, { lapId });
  expect(channels["brakes.brake-temp"]).toBe("°C, FL/FR/RL/RR");
  expect(Object.keys(channels).filter((id) => id.includes("competitor"))).toEqual([]);
  const listed = Object.keys(channels), packet = (await getLapById(lapId!))!.telemetry[2000]!;
  const read: Record<string, unknown> = {};
  for (let start = 0; start < listed.length; start += 12) {
    const batch = listed.slice(start, start + 12);
    const { samples } = await call<{ samples: { values: unknown[] }[] }>(lapEvidenceTools.get_lap_window, { lapId, packet: 2000, fromPacket: 0, channels: batch });
    batch.forEach((id, index) => { read[id] = samples[0]!.values[index]; });
  }
  expect(read["motion.speed"]).toBeCloseTo(packet.Speed, 3);
  expect(read["brakes.brake-temp"]).toEqual([packet.BrakeTempFrontLeft, packet.BrakeTempFrontRight, packet.BrakeTempRearLeft, packet.BrakeTempRearRight]);
  expect(read["aero.drs-activated"]).toBe(packet.f1!.drsActivated as never);
});

test("a channel the game does not record is refused, not read as zero", async () => {
  const channels = ["motion.speed", "suspension.norm-suspension-travel"];
  await expect(run({ lapId: ids[0], channels })).rejects.toThrow("suspension.norm-suspension-travel");
  await expect(call(lapEvidenceTools.get_lap_window, { lapId: ids[0], packet: 0, fromPacket: 0, channels })).rejects.toThrow("suspension.norm-suspension-travel");
});

test("laps outside the chat cannot be read", async () => {
  await expect(run({ lapId: ids[1], channels: ["motion.speed"] }, [ids[0]!])).rejects.toThrow();
});
