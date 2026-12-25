import { expect, test } from "bun:test";
import { StreamingSpeechPlayer } from "../../../ui/audio/streaming-speech-player";

const RATE = 24_000;

function wav(seconds: number): Uint8Array {
  const bytes = new Uint8Array(44 + seconds * RATE * 2);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  tag(0, "RIFF");
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  return bytes;
}

test("a sentence retried after its stream broke still follows the one playing", async () => {
  const starts: number[] = [];
  const context = {
    currentTime: 0,
    state: "running",
    destination: {},
    createBuffer: (_channels: number, length: number, rate: number) => ({ duration: length / rate, copyToChannel() {} }),
    createBufferSource: () => ({ connect() {}, stop() {}, start: (at: number) => starts.push(at), buffer: null, onended: null }),
  } as unknown as AudioContext;
  const player = new StreamingSpeechPlayer(context);
  const body = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } });

  await player.play(body(wav(5))).received;
  const broken = player.play(body(wav(1)));
  await broken.received;
  broken.cancel();
  await player.play(body(wav(1))).received;
  expect(starts[2]).toBe(starts[1]);
  expect(starts[2]).toBeGreaterThanOrEqual(starts[0] + 5);

  player.stop();
  await player.play(body(wav(1))).received;
  expect(starts[3]).toBeLessThan(1);
});
