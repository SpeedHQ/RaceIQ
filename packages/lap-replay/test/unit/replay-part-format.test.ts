import { describe, expect, test } from "bun:test";
import { decodeReplayPart, encodeReplayPart, type ReplayPartSamples, type SemanticReplayFrame } from "@raceiq/lap-replay-contracts";

const samples: ReplayPartSamples = {
  frame: Uint32Array.of(1, 2), time: Float64Array.of(0, 0.1), distance: Float64Array.of(0, Number.NaN),
  run: Uint32Array.of(0, 1), motion: Uint8Array.of(1, 0), continuesRun: true,
};

function frames(columns: Record<string, unknown[]>, extra: (frame: number) => Partial<SemanticReplayFrame["values"][number]> = () => ({ state: "ok", freshness: "fresh" })): SemanticReplayFrame[] {
  const count = Object.values(columns)[0]!.length;
  return Array.from({ length: count }, (_, frame) => ({
    sequence: 10 + frame,
    observedAt: { domain: "wall-clock", milliseconds: 1_700_000_000_000.5 + frame },
    receivedAt: { domain: "wall-clock", milliseconds: 1_700_000_000_001 + frame },
    simulator: "f1-2025",
    values: Object.entries(columns).map(([semanticId, values]) => ({ semanticId, unit: "m", value: values[frame], ...extra(frame) })),
  }));
}

function roundTrip(input: SemanticReplayFrame[]) {
  const part = decodeReplayPart(encodeReplayPart(400, input, samples).buffer);
  return input.map((frame, index) => ({
    ...frame,
    sequence: part.sequence[index]!,
    observedAt: { domain: part.clockDomains.observed, milliseconds: part.observedAt[index]! },
    receivedAt: { domain: part.clockDomains.received, milliseconds: part.receivedAt[index]! },
    simulator: part.simulator,
    values: [...part.channels.values()].map((channel) => ({ semanticId: channel.semanticId, unit: channel.unit!, value: channel.valueAt(index), ...channel.qualityAt(index) })),
  }));
}

describe("replay part format", () => {
  test("returns every value of every frame exactly", () => {
    const input = frames({
      "changes.each-frame": [0.1 + 0.2, -0, 1e-300],
      "holds.its-value": [5, 5, 6],
      "sometimes.missing": [null, 0, null],
      "always.missing": [null, null, null],
      "is.boolean": [true, false, true],
      "is.text": ["dry", "wet", "dry"],
      "per.wheel": [{ fl: 1, fr: 2 }, { fl: 1, fr: null }, null],
      "per.wheel-list": [[1, 2, 3, 4], [1, 2, 3, 4], [0, null, 3, 4]],
      "changes.shape": [1, [1, 2], { a: 1 }],
      "is.nested": [{ a: [1, 2] }, { a: [1, 2] }, { a: [] }],
    });
    expect(roundTrip(input)).toEqual(input);
    expect(Object.is(roundTrip(input)[1]!.values[0]!.value, -0)).toBe(true);
  });

  test("keeps the quality of each value apart from the value", () => {
    const input = frames({ "motion.speed": [0, 0, 0] }, (frame) => frame === 1 ? { state: "unavailable", freshness: "stale" } : { state: "ok", freshness: "fresh" });
    expect(roundTrip(input)).toEqual(input);
  });

  test("returns the samples and gives numeric channels without objects", () => {
    const part = decodeReplayPart(encodeReplayPart(400, frames({ speed: [1, 1, null], wheels: [[1], [2], [3]] }), samples).buffer);
    const plain = ({ frame, time, distance, run, motion, continuesRun }: ReplayPartSamples) => ({ frame: [...frame], time: [...time], distance: [...distance], run: [...run], motion: [...motion], continuesRun });
    expect(plain(part.samples)).toEqual(plain(samples));
    expect(part.firstFrame).toBe(400);
    expect([...part.channels.get("speed")!.numbers!]).toEqual([1, 1, Number.NaN]);
    expect(part.channels.get("wheels")!.numbers).toBeNull();
  });

  test("returns the LMU context of each frame", () => {
    const input = frames({ speed: [1, 2, 3] });
    const contexts = [undefined, { status: "ok", playerVehicleId: 7, supplemental: [] }, { status: "ok", playerVehicleId: 8, note: "é", supplemental: [] }];
    input.forEach((frame, index) => { if (contexts[index]) frame.lmu = contexts[index] as never; });
    const part = decodeReplayPart(encodeReplayPart(0, input, samples).buffer);
    expect(contexts.map((_, frame) => part.lmuAt(frame) as unknown)).toEqual(contexts);
  });

  test("stores a repeated LMU observation once and keeps every change", () => {
    const steady = { semanticId: "tires.compound", value: "médium", padding: "x".repeat(2_000) };
    const contexts = Array.from({ length: 200 }, (_, frame) => ({
      status: "ok", captureSequence: frame,
      // The order changes too: every frame has to get its own list back.
      supplemental: frame % 2 === 0 ? [steady, { semanticId: "fuel.level", value: 50 - Math.floor(frame / 50) }] : [{ semanticId: "fuel.level", value: null }, steady],
    }));
    const input = frames({ speed: contexts.map((_, frame) => frame) });
    input.forEach((frame, index) => { frame.lmu = contexts[index] as never; });
    const bytes = encodeReplayPart(0, input, samples);
    const part = decodeReplayPart(bytes.buffer);
    expect(contexts.map((_, frame) => part.lmuAt(frame) as unknown)).toEqual(contexts);
    expect(bytes.byteLength).toBeLessThan(40_000);
  });

  test("rejects bytes that are not a replay part", () => {
    expect(() => decodeReplayPart(new TextEncoder().encode("{\"error\":1}").buffer as ArrayBuffer)).toThrow("Invalid replay part");
  });
});
