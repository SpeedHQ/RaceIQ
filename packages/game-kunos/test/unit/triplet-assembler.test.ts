import { describe, expect, spyOn, test } from "bun:test";
import { TripletAssembler } from "../../src/triplet-assembler";

interface AssemblerInternals {
  _poll(): void;
}

function page(packetId: number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeInt32LE(packetId, 0);
  return buf;
}

describe("TripletAssembler source tracing", () => {
  test("a late poll and skipped source packets are traced with their packet deltas", async () => {
    let now = 0;
    let latest: { physics: Buffer; graphics: Buffer; staticData: Buffer | null } = { physics: page(100), graphics: page(200), staticData: page(0) };
    const traces: Record<string, unknown>[] = [];
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    const timer = spyOn(globalThis, "setInterval").mockImplementation((() => 0) as never);
    const reader = { getLatestBuffers: () => latest, start: () => {}, stop: async () => {} };
    const assembler = new TripletAssembler(reader as never, false, "Test", { trace: (fields) => traces.push(fields) });
    const processed: Buffer[] = [];
    try {
      assembler.start(async (triplet) => { processed.push(triplet.physics); });
      const { _poll } = assembler as unknown as AssemblerInternals;
      now = 10;
      _poll.call(assembler);
      expect(traces).toEqual([]);

      latest = { physics: page(141), graphics: page(215), staticData: page(0) };
      now = 110;
      _poll.call(assembler);
      expect(traces).toMatchObject([
        { event: "assembler-gap", game: "Test", intervalMs: 100, physicsPacketDelta: 41, graphicsPacketDelta: 15 },
        { event: "source-gap", game: "Test", physicsPacketId: 141, physicsPacketDelta: 41, graphicsPacketId: 215, graphicsPacketDelta: 15 },
      ]);

      latest = { physics: page(500), graphics: page(600), staticData: null };
      now = 210;
      _poll.call(assembler);
      expect(traces).toHaveLength(2);

      await assembler.stop();
      expect(processed.map((physics) => physics.readInt32LE(0))).toEqual([100, 141]);
    } finally {
      clock.mockRestore();
      timer.mockRestore();
    }
  });
});

describe("TripletAssembler metrics", () => {
  test("slow callbacks are counted in each metrics window instead of logged one by one", async () => {
    let now = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    const ticks: (() => void)[] = [];
    const timer = spyOn(globalThis, "setInterval").mockImplementation(((tick: () => void) => ticks.push(tick)) as never);
    const log = spyOn(console, "log").mockImplementation(() => {});
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const reader = { getLatestBuffers: () => ({ physics: page(1), graphics: page(1), staticData: page(0) }) };
    const assembler = new TripletAssembler(reader as never, true, "Test");
    const metricsLines = () => log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("Metrics"));
    const capture = async (callbackMs: number) => {
      durationMs = callbackMs;
      now += 20;
      poll();
      await Bun.sleep(0);
    };
    let durationMs = 0;
    let poll = () => {};
    try {
      assembler.start(async () => { now += durationMs; });
      const [pollTick, metricsTick] = ticks;
      poll = pollTick!;
      await capture(8);
      await capture(12);
      await capture(1);
      metricsTick!();
      expect(warn).not.toHaveBeenCalled();
      expect(metricsLines()[0]).toContain("(3 polls): triplets 3 ok / 0 incomplete, callback avg 7.00ms / max 12.00ms / 2 over 5ms");

      await capture(1);
      metricsTick!();
      expect(metricsLines()[1]).toContain("(1 polls): triplets 1 ok / 0 incomplete, callback avg 1.00ms / max 1.00ms / 0 over 5ms");
      await assembler.stop();
    } finally {
      for (const spy of [clock, timer, log, warn]) spy.mockRestore();
    }
  });
});
