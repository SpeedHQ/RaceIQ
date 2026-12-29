import { encodeFrameLength } from "@raceiq/capture-formats/session/framing";

export function fmFrame(tick: number): Buffer {
  const frame = Buffer.alloc(324);
  frame.writeUInt32LE(tick, 4);
  return frame;
}
export function records(frames: Buffer[], times?: Array<number | undefined>) {
  return async function* () {
    let offset = 0;
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i]!;
      const endOffset = offset + encodeFrameLength(frame.length).length + frame.length;
      yield times?.[i] === undefined ? { kind: "frame" as const, offset, endOffset, frame } : { kind: "frame" as const, offset, endOffset, frame, frameTimeMs: times[i]! };
      offset = endOffset;
    }
  };
}
export const parser = () => ({ parse: () => true, reset: () => {} });
