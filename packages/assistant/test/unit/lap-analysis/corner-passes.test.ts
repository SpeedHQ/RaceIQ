import { expect, test } from "bun:test";
import { cornerPassRange, measureCornerPass, type ComparedCorner } from "@raceiq/assistant/ai/corner-passes";
import type { LapRangeResult } from "@raceiq/backend-core/db/lap-range-queries";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const LAP_METRES = 2000;
const corner: ComparedCorner = { label: "T1", unit: "fraction", start: 0.5, end: 0.55 };
const params = { gameId: "iracing", trackId: "1", corner, speedUnit: "kmh", assumedLapMetres: LAP_METRES } as const;

/** One packet every metre at 50 m/s, from the start of the lap. */
function drive(change: (packet: TelemetryPacket, metre: number) => Partial<TelemetryPacket> = () => ({})): TelemetryPacket[] {
  return Array.from({ length: LAP_METRES + 1 }, (_, metre) => {
    const packet = {
      gameId: "iracing", DistanceTraveled: 700 + metre, CurrentLap: metre / 50, Speed: 50, VelocityX: 50, VelocityY: 0, VelocityZ: 0, Gear: 4, Brake: 0, Accel: 255,
      TireSlipAngleFL: 0, TireSlipAngleFR: 0, TireSlipAngleRL: 0, TireSlipAngleRR: 0, iracing: { onPitRoad: false },
    } as unknown as TelemetryPacket;
    return Object.assign(packet, change(packet, metre));
  });
}

function measure(lapPackets: TelemetryPacket[], selectedCorner = corner) {
  const reads: number[] = [];
  const read = async ({ start, end }: { start: number; end: number }) => {
    reads.push(start);
    const inside = lapPackets.map(({ DistanceTraveled }) => (DistanceTraveled - 700) / LAP_METRES).map((share) => share >= start && share <= end);
    const first = Math.max(0, inside.indexOf(true) - 1), last = Math.min(lapPackets.length - 1, inside.lastIndexOf(true) + 1);
    const packets = lapPackets.slice(first, last + 1);
    return {
      lap: { id: 1, lapNumber: 3, lapTime: 40, gameId: "iracing", trackId: "1" }, packets, firstPacketIndex: first, runs: [{ firstPacketIndex: first, packetCount: packets.length }],
      facts: { packetCount: lapPackets.length, firstDistance: 700, lastDistance: 700 + LAP_METRES, carriedFrames: null }, axisAvailable: true, source: "slices",
    } as unknown as LapRangeResult;
  };
  return read(cornerPassRange(selectedCorner, LAP_METRES)).then((lap) => measureCornerPass(lap, { ...params, corner: selectedCorner }, read)).then((pass) => ({ pass, reads }));
}

test("a clean pass has its values and no flags", async () => {
  const { pass, reads } = await measure(drive((_, metre) => ({
    Brake: metre >= 950 && metre < 990 ? 200 : 0,
    Accel: metre >= 950 && metre < 1060 ? 0 : 255,
    VelocityX: metre === 1040 ? 20 : 50,
    Speed: metre === 1040 ? 20 : 50,
  })));
  expect(pass).toMatchObject({ seconds: 2, entrySpeed: 180, minSpeed: 72, exitSpeed: 180, brakingPointM: 50, throttlePointM: 60, unclean: [], missing: {} });
  expect(reads).toHaveLength(1);
});

test("braking that began before the first read is followed back to where it began", async () => {
  const { pass, reads } = await measure(drive((_, metre) => ({ Brake: metre >= 420 && metre < 990 ? 200 : 0 })));
  expect(pass.brakingPointM).toBe(580);
  expect(reads.length).toBeGreaterThan(1);
});

test("a flat-out corner does not inherit an earlier brake zone by widening the read", async () => {
  const { pass, reads } = await measure(drive((_, metre) => ({ Brake: metre >= 600 && metre < 690 ? 200 : 0 })), { ...corner, previousEnd: 0.35 });
  expect(pass.brakingPointM).toBeNull();
  expect(reads).toHaveLength(1);
});

test("an approach clipped by the initial read is widened if the zone reaches the corner past the preceding end", async () => {
  const { pass, reads } = await measure(drive((_, metre) => ({ Brake: metre >= 600 && metre < 1040 ? 200 : 0 })), { ...corner, previousEnd: 0.5 });
  expect(pass.brakingPointM).toBe(400);
  expect(reads.length).toBeGreaterThan(1);
});

test("missing values are null with a reason", async () => {
  const { pass } = await measure(drive((packet, metre) => ({ Accel: 0, CurrentLap: metre > 1000 ? packet.CurrentLap + 5 : packet.CurrentLap })).filter((_, metre) => metre !== 1000));
  expect(pass).toMatchObject({ seconds: null, brakingPointM: null, throttlePointM: null });
  expect(pass.missing).toEqual({
    seconds: "recording gap at the corner boundary",
    brakingPointM: "no significant brake onset observed in the recorded approach or corner",
    throttlePointM: "throttle stayed at or below 50% after the slowest point",
  });
});

test.each([
  ["reversing", (_: TelemetryPacket, metre: number) => (metre === 1050 ? { Gear: 0, Speed: 3 } : {})],
  ["reversing", (packet: TelemetryPacket, metre: number) => (metre > 1040 && metre < 1050 ? { DistanceTraveled: packet.DistanceTraveled - 2 * (metre - 1040) } : {})],
  ["stationary", (_: TelemetryPacket, metre: number) => (metre === 1050 ? { Speed: 0.1 } : {})],
  ["pit", (_: TelemetryPacket, metre: number) => (metre === 1050 ? { iracing: { onPitRoad: true } as never } : {})],
] as const)("a %s pass is flagged", async (reason, change) => {
  expect((await measure(drive(change))).pass.unclean).toEqual([reason]);
});

test("a stop elsewhere on the lap does not flag this corner", async () => {
  expect((await measure(drive((_, metre) => (metre === 900 || metre === 1300 ? { Speed: 0, Gear: 0 } : {})))).pass.unclean).toEqual([]);
});

test("a measured zero and a late brake onset remain distinct from missing data", async () => {
  const atEntry = await measure(drive((_, metre) => ({ Brake: metre >= 1000 && metre < 1040 ? 200 : 0 })));
  expect(atEntry.pass.brakingPointM).toBe(0);
  expect(atEntry.pass.missing.brakingPointM).toBeUndefined();
  const afterEntry = await measure(drive((_, metre) => ({ Brake: metre >= 1020 && metre < 1050 ? 200 : 0 })));
  expect(afterEntry.pass.brakingPointM).toBe(-20);
});

test("separate corner reads assign a shared brake zone to just one entry", async () => {
  const first: ComparedCorner = { ...corner, start: 0.4, end: 0.5, touchesNext: true };
  const second: ComparedCorner = { ...corner, label: "T2", previousStart: first.start, previousEnd: first.end };
  for (const [onset, expected] of [[990, [null, 10]], [790, [10, null]]] as const) {
    const packets = drive((_, metre) => ({ Brake: metre >= onset && metre <= 1060 ? 150 : 0 }));
    const results = await Promise.all([measure(packets, first), measure(packets, second)]);
    expect(results.map(({ pass }) => pass.brakingPointM)).toEqual([...expected]);
  }
});
