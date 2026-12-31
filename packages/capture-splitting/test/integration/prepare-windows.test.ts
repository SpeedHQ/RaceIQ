import { expect, test } from "bun:test";
import { PARSER_BOOTSTRAP_VERSION, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { prepareSplitWindows, type DetectedLapWindow } from "../../src/prepare";

const frame = (offset: number, value: number): SessionCaptureRecord =>
  ({ kind: "frame", offset, endOffset: offset + 10, frame: Buffer.from([value]) });
const lap = (lapNumber: number, startByteOffset: number, frameCount: number): DetectedLapWindow =>
  ({ lapId: `lap-${lapNumber}`, lapNumber, startByteOffset, frameCount });
const bootstrap = (offset: number, gameId: "gt7" | "iracing", total: number): SessionCaptureRecord =>
  ({ kind: "parser-bootstrap", offset, endOffset: offset + 10, gameId, formatVersion: PARSER_BOOTSTRAP_VERSION, payload: Buffer.from([total]) });

/** The parser adds up frame values; frames outside a context segment count tenfold. */
function prepare(records: readonly SessionCaptureRecord[], windows: readonly DetectedLapWindow[]) {
  return prepareSplitWindows<{ total: number }>({
    windows,
    source: async function* () { yield* records; },
    bootstrapVersion: PARSER_BOOTSTRAP_VERSION,
    codec: {
      gameId: "gt7",
      appendsDelayedFinishFrame: false,
      createState: () => ({ total: 0 }),
      captureCheckpoint: (state) => Uint8Array.of(state.total),
      restoreCheckpoint: (_state, payload) => ({ total: payload[0]! }),
      parseFrame: (bytes, state) => { state.total += bytes[0]!; },
      primeFrame: (bytes, state) => { state.total += bytes[0]! * 10; },
    },
  });
}

test("a lap checkpoint follows session boundaries, stored parser state and context segments", async () => {
  const [afterBoundary, afterBootstrap] = await prepare([
    frame(0, 9),
    { kind: "segment-boundary", offset: 10, endOffset: 20 },
    frame(20, 2),
    frame(30, 3),
    bootstrap(40, "gt7", 100),
    { kind: "segment-context", offset: 50, endOffset: 60 },
    frame(60, 4),
    { kind: "segment-context-end", offset: 70, endOffset: 80 },
    frame(80, 5),
    frame(90, 6),
  ], [lap(1, 30, 1), lap(2, 90, 1)]);
  expect(afterBoundary?.parserCheckpoint).toEqual(Uint8Array.of(20));
  expect(afterBootstrap?.parserCheckpoint).toEqual(Uint8Array.of(154));
});

const invalidPreparations: [string, readonly SessionCaptureRecord[], readonly DetectedLapWindow[], string][] = [
  ["the same lap twice", [frame(0, 1)], [lap(1, 0, 1), lap(1, 10, 1)], "unique identities"],
  ["a lap that starts between frames", [frame(0, 1), frame(10, 2)], [lap(1, 5, 1)], "Lap window lap-1 start is not aligned"],
  ["laps that share two frames", [frame(0, 1), frame(10, 2)], [lap(1, 0, 3), lap(2, 10, 1)], "overlap beyond one shared frame at lap-2"],
  ["a lap that starts after the capture", [frame(0, 1)], [lap(1, 50, 1)], "Capture ended before parser checkpoint for lap-1"],
  ["parser state from another game", [bootstrap(0, "iracing", 1), frame(10, 1)], [lap(1, 10, 1)], "Parser bootstrap does not match split game"],
];
for (const [name, records, windows, message] of invalidPreparations) {
  test(`refuses to prepare ${name}`, async () => {
    await expect(prepare(records, windows)).rejects.toThrow(message);
  });
}
