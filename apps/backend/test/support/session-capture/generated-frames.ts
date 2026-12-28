import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseIRacingSessionInfo } from "@raceiq/capture-formats/iracing/session-info";
import { IRacingSourceFrameEncoder, type IRacingSessionSnapshot } from "@raceiq/capture-formats/iracing/source-frame";
import { decryptGT7Datagram } from "@raceiq/game-gt7/parser";
import { IRacingIbtReader } from "@raceiq/game-iracing/ibt-reader";
import type { CaptureFrame } from "./record-capture";

const ROOT = resolve(import.meta.dir, "../../../../..");
const GT7_PACKET = join(ROOT, "packages/game-gt7/test/fixtures/gt7-format-c-packet.udp");
const FRAME_MS = 1000 / 60;
const START_MS = 1_800_000_000_000;

const GT7 = { x: 0x04, z: 0x0c, speed: 0x4c, lap: 0x74, lastLapMs: 0x7c, lapMs: 0x15c } as const;

/** Laps of a circular track as encrypted GT7 packets, with a speed that never repeats exactly. */
export function* gt7Frames({ laps, framesPerLap }: { laps: number; framesPerLap: number }): Generator<CaptureFrame> {
  const encrypted = readFileSync(GT7_PACKET);
  const plain = decryptGT7Datagram(encrypted);
  if (!plain) throw new Error("GT7 packet fixture does not decrypt");
  const keyStream = Buffer.from(encrypted.map((byte, index) => byte ^ plain[index]!));
  for (let index = 0; index < laps * framesPerLap; index++) {
    const lap = Math.floor(index / framesPerLap);
    const lapFrame = index % framesPerLap;
    const angle = (2 * Math.PI * lapFrame) / framesPerLap;
    const raw = Buffer.from(plain);
    raw.writeFloatLE(500 * Math.cos(angle), GT7.x);
    raw.writeFloatLE(500 * Math.sin(angle), GT7.z);
    raw.writeFloatLE(50 + 10 * Math.sin(3 * angle) + index / 10_000, GT7.speed);
    raw.writeUInt16LE(lap + 1, GT7.lap);
    raw.writeInt32LE(lap === 0 ? -1 : Math.round(framesPerLap * FRAME_MS), GT7.lastLapMs);
    raw.writeInt32LE(Math.round(lapFrame * FRAME_MS), GT7.lapMs);
    yield { frame: Buffer.from(raw.map((byte, offset) => byte ^ keyStream[offset]!)), frameTimeMs: START_MS + Math.round(index * FRAME_MS) };
  }
}

/** A 60 Hz iRacing disk recording, encoded as the frames RaceIQ captures live. */
export function* iracingFramesFromIbt(path: string, movePosition: (fraction: number) => number = (fraction) => fraction): Generator<CaptureFrame> {
  const reader = new IRacingIbtReader(join(ROOT, path));
  reader.start();
  try {
    const encoder = new IRacingSourceFrameEncoder();
    const sessions = new Map<number, IRacingSessionSnapshot>();
    const { recordCount, tickRate } = reader.metadata!;
    for (let index = 0; index < recordCount; index++) {
      const { values, sessionInfo, sessionInfoUpdate } = reader.readLatest()!;
      const sessionNumber = Number(values.SessionNum ?? 0);
      let session = sessions.get(sessionNumber);
      if (!session) sessions.set(sessionNumber, session = parseIRacingSessionInfo(sessionInfo, sessionNumber));
      const { LapDistPct: fraction, LapDist: metres } = values as { LapDistPct?: number; LapDist?: number };
      const moved = fraction === undefined ? undefined : movePosition(fraction);
      const placed = moved === fraction ? values : { ...values, LapDistPct: moved, LapDist: metres! * (moved! / fraction!) } as typeof values;
      const frame = encoder.encode({ schemaVersion: 3, session, values: placed, sessionInfo, sessionInfoUpdate });
      yield { frame, frameTimeMs: START_MS + Math.round((index * 1000) / tickRate) };
    }
  } finally {
    void reader.stop();
  }
}

const FORZA_TIMESTAMP_OFFSET = 4;
const FORZA_DISTANCE_OFFSET = 280;
const FORZA_LAP_TIMER_OFFSET = 292;
const FORZA_LAP_NUMBER_OFFSET = 300;

/** The frames of a Forza recording around one lap: all of it, and enough of the next for a finish. */
async function forzaLapFrames(frames: AsyncIterable<CaptureFrame>, lapNumber: number): Promise<{ lap: CaptureFrame[]; after: CaptureFrame[] }> {
  const lap: CaptureFrame[] = [];
  const after: CaptureFrame[] = [];
  for await (const { frame, frameTimeMs } of frames) {
    const number = frame.readUInt16LE(FORZA_LAP_NUMBER_OFFSET);
    if (number === lapNumber) lap.push({ frame: Buffer.from(frame), frameTimeMs });
    else if (lap.length > 0 && after.push({ frame: Buffer.from(frame), frameTimeMs }) === 300) break;
  }
  return { lap, after };
}

/** One real Forza lap whose distance is moved, as `movePosition` says, within the lap. */
export async function forzaLapWithPositions(frames: AsyncIterable<CaptureFrame>, lapNumber: number, movePosition: (fraction: number) => number): Promise<CaptureFrame[]> {
  const { lap, after } = await forzaLapFrames(frames, lapNumber);
  const start = lap[0]!.frame.readFloatLE(FORZA_DISTANCE_OFFSET);
  const length = lap.at(-1)!.frame.readFloatLE(FORZA_DISTANCE_OFFSET) - start;
  for (const { frame } of lap) {
    const fraction = (frame.readFloatLE(FORZA_DISTANCE_OFFSET) - start) / length;
    frame.writeFloatLE(start + movePosition(fraction) * length, FORZA_DISTANCE_OFFSET);
  }
  return [...lap, ...after];
}

/** One real Forza lap driven `times` slower: every frame is repeated with a clock that keeps running. */
export async function slowForzaLap(frames: AsyncIterable<CaptureFrame>, lapNumber: number, times: number): Promise<CaptureFrame[]> {
  const { lap, after } = await forzaLapFrames(frames, lapNumber);
  const startTimestamp = lap[0]!.frame.readUInt32LE(FORZA_TIMESTAMP_OFFSET);
  const startTimer = lap[0]!.frame.readFloatLE(FORZA_LAP_TIMER_OFFSET);
  const slowed = [...lap.flatMap((item) => Array.from({ length: times }, () => item)), ...after].map(({ frame }, index) => {
    const copy = Buffer.from(frame);
    const elapsedMs = Math.round(index * FRAME_MS);
    copy.writeUInt32LE((startTimestamp + elapsedMs) >>> 0, FORZA_TIMESTAMP_OFFSET);
    if (index < lap.length * times) copy.writeFloatLE(startTimer + elapsedMs / 1000, FORZA_LAP_TIMER_OFFSET);
    return { frame: copy, frameTimeMs: START_MS + elapsedMs };
  });
  return slowed;
}
