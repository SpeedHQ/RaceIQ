import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import { buildLiveTelemetryView } from "../../src/live-telemetry-view";

const TEMPERATURES = { TireCarcassTempMiddleFL: 42, TireCarcassTempMiddleFR: 42, TireCarcassTempMiddleRL: 42, TireCarcassTempMiddleRR: 42 };
const WEAR = { TireWearFL: 0.1, TireWearFR: 0.11, TireWearRL: 0.12, TireWearRR: 0.13 };
const NO_WEAR = { TireWearFL: Number.NaN, TireWearFR: Number.NaN, TireWearRL: Number.NaN, TireWearRR: Number.NaN };
const WEAR_WHEELS = { fl: 0.1, fr: 0.11, rl: 0.12, rr: 0.13 };
const warm = { fl: 42, fr: 42, rl: 42, rr: 42 };

/** Sends iRacing packets through the live projection and returns the view a dashboard receives. */
function liveFeed() {
  const projector = new LiveTelemetryProjector();
  let schema: LiveTelemetrySchemaMessageV1 | undefined;
  return (atMs: number, values: Partial<TelemetryPacket>, sessionId: number | null = 1) => {
    const packet = { gameId: "iracing", carId: "10", sessionUID: "1:1:0", TimestampMS: atMs, Speed: 50, ...NO_WEAR, ...values } as TelemetryPacket;
    const projection = projector.project({ packet, sessionId, receivedAtMs: atMs });
    schema = projection.schema ?? schema;
    return buildLiveTelemetryView(schema!, projection.frame!)!;
  };
}

describe("last-pit tire readings on the live feed", () => {
  test("unchanged readings stay available with their age while the live wear channel expires", () => {
    const send = liveFeed();
    for (const atMs of [0, 30_000, 30_001, 120_000]) {
      const view = send(atMs, { ...TEMPERATURES, ...WEAR });
      expect(view.lastPitTires).toEqual({
        carcassMiddleC: { wheels: warm, unchangedForMs: atMs },
        wear: { wheels: WEAR_WHEELS, unchangedForMs: atMs },
      });
      expect(view.motion.speedMps).toBe(50);
      expect(view.statusBySemanticId["motion.speed"]).toEqual({ resolution: "ok", freshness: "fresh" });
      expect(view.tires.wear).toEqual(atMs <= 30_000 ? WEAR_WHEELS : undefined);
    }

    expect(send(120_001, { ...TEMPERATURES, TireCarcassTempMiddleFL: 50, ...WEAR }).lastPitTires).toEqual({
      carcassMiddleC: { wheels: { ...warm, fl: 50 }, unchangedForMs: 0 },
      wear: { wheels: WEAR_WHEELS, unchangedForMs: 120_001 },
    });
  });

  test("a session without a pit reading has none, and a reading that goes away is not kept", () => {
    const send = liveFeed();
    expect(send(0, { TireTempFL: 0 }).lastPitTires).toEqual({});
    expect(send(1_000, TEMPERATURES).lastPitTires?.carcassMiddleC?.wheels).toEqual(warm);
    expect(send(2_000, {}).lastPitTires).toEqual({});
  });

  test("a tire without a valid value does not hide the others", () => {
    const readings = liveFeed()(0, { ...TEMPERATURES, TireCarcassTempMiddleFR: undefined, ...WEAR, TireWearRL: 1.5 }).lastPitTires;
    expect(readings?.carcassMiddleC?.wheels).toEqual({ ...warm, fr: null });
    expect(readings?.wear?.wheels).toEqual({ ...WEAR_WHEELS, rl: null });
  });

  test.each([
    ["car", { carId: "11" }, 1],
    ["iRacing session", { sessionUID: "1:1:1" }, 1],
    ["RaceIQ session", {}, 2],
  ] as const)("a new %s withholds the previous readings until iRacing reports new ones", (_change, identity, sessionId) => {
    const send = liveFeed();
    send(0, { ...TEMPERATURES, ...WEAR });
    expect(send(1_000, { ...TEMPERATURES, ...WEAR, ...identity }, sessionId).lastPitTires).toEqual({});
    expect(send(2_000, { ...identity }, sessionId).lastPitTires).toEqual({});
    expect(send(3_000, { ...TEMPERATURES, ...WEAR, ...identity }, sessionId).lastPitTires).toEqual({});
    expect(send(4_000, { ...TEMPERATURES, TireCarcassTempMiddleFL: 60, ...WEAR, ...identity }, sessionId).lastPitTires).toEqual({
      carcassMiddleC: { wheels: { ...warm, fl: 60 }, unchangedForMs: 0 },
      wear: { wheels: WEAR_WHEELS, unchangedForMs: 0 },
    });
  });

  test("a session ID assigned after the packets that started the session keeps their readings", () => {
    const send = liveFeed();
    send(0, TEMPERATURES, null);
    expect(send(1_000, TEMPERATURES, 1).lastPitTires?.carcassMiddleC).toEqual({ wheels: warm, unchangedForMs: 1_000 });

    const nextCar = { ...TEMPERATURES, TireCarcassTempMiddleFL: 60, carId: "11" };
    send(2_000, nextCar, 1);
    expect(send(3_000, nextCar, 2).lastPitTires?.carcassMiddleC).toEqual({ wheels: { ...warm, fl: 60 }, unchangedForMs: 1_000 });
  });

  test("games with live tire channels carry no last-pit readings", () => {
    const packet = { gameId: "acc", TimestampMS: 0, ...TEMPERATURES, ...WEAR } as TelemetryPacket;
    const { frame } = new LiveTelemetryProjector().project({ packet, sessionId: 1, receivedAtMs: 0 });
    expect(frame?.context.lastPitTires).toBeUndefined();
  });
});
