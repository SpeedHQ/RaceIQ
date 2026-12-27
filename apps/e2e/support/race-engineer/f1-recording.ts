import { resolve } from "node:path";
import { F1_HEADER_SIZE, F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import type { DatagramRange, UdpRecording } from "./udp-feed";

export const recordingPath = (name: string) => resolve(import.meta.dirname, "../../../../packages/test-fixtures/artifacts/sessions", name);

/** One car's lap data, read straight from the game's bytes so results can be checked without the app's own parser. */
interface RawLapData {
  lastLapS: number;
  currentLapS: number;
  sector1S: number;
  sector2S: number;
  gapToAheadS: number;
  lapDistanceM: number;
  position: number;
  lap: number;
  inPit: boolean;
  invalid: boolean;
}

export interface RawFrame {
  /** Index of the lap data datagram in the recording. */
  index: number;
  sessionUid: bigint;
  timeS: number;
  player: number;
}

export class F1Recording implements UdpRecording {
  readonly datagrams: readonly Buffer[];
  /** One entry per game frame, at its lap data datagram. */
  readonly frames: readonly RawFrame[];

  constructor(name: string) {
    this.datagrams = readUdpDump(recordingPath(name));
    this.frames = this.datagrams.flatMap((datagram, index) => datagram.readUInt8(6) !== F1_PACKET_IDS.LAP_DATA ? [] : [{
      index, sessionUid: datagram.readBigUInt64LE(7), timeS: datagram.readFloatLE(15), player: datagram.readUInt8(27),
    }]);
  }

  lapData(frame: RawFrame, car = frame.player): RawLapData {
    const bytes = this.datagrams[frame.index]!;
    const at = F1_HEADER_SIZE + 57 * car;
    const sector = (offset: number) => bytes.readUInt16LE(at + offset) / 1000 + bytes.readUInt8(at + offset + 2) * 60;
    return {
      lastLapS: bytes.readUInt32LE(at) / 1000,
      currentLapS: bytes.readUInt32LE(at + 4) / 1000,
      sector1S: sector(8),
      sector2S: sector(11),
      gapToAheadS: sector(14),
      lapDistanceM: bytes.readFloatLE(at + 20),
      position: bytes.readUInt8(at + 32),
      lap: bytes.readUInt8(at + 33),
      inPit: bytes.readUInt8(at + 34) !== 0,
      invalid: bytes.readUInt8(at + 37) !== 0,
    };
  }

  /** The car in this position, or null. */
  carAt(frame: RawFrame, position: number): { car: number; data: RawLapData } | null {
    for (let car = 0; car < 22; car++) {
      const data = this.lapData(frame, car);
      if (data.position === position) return { car, data };
    }
    return null;
  }

  /** The newest datagram of one type at a frame, which can be older than the frame itself. */
  latest(frame: RawFrame, packetId: number): Buffer {
    for (let index = this.range(frame)[1]; index >= 0; index--) if (this.datagrams[index]!.readUInt8(6) === packetId) return this.datagrams[index]!;
    throw new Error(`No F1 packet ${packetId} before frame ${frame.index}`);
  }

  /** Bytes of one car in the newest datagram of one type. */
  carBytes(frame: RawFrame, packetId: number, bytesPerCar: number, car = frame.player): Buffer {
    const at = F1_HEADER_SIZE + bytesPerCar * car;
    return this.latest(frame, packetId).subarray(at, at + bytesPerCar);
  }

  timeS(datagram: Buffer): number {
    return datagram.readFloatLE(15);
  }

  /** Every datagram the game sent for this frame. */
  range({ index }: RawFrame): DatagramRange {
    const id = this.datagrams[index]!.readUInt32LE(19);
    let [start, end] = [index, index];
    while (this.datagrams[start - 1]?.readUInt32LE(19) === id) start--;
    while (this.datagrams[end + 1]?.readUInt32LE(19) === id) end++;
    return [start, end];
  }

  find(matches: (data: RawLapData, frame: RawFrame) => boolean, after: RawFrame | null = null): RawFrame {
    const found = this.frames.find((frame) => (after === null || frame.index > after.index) && matches(this.lapData(frame), frame));
    if (!found) throw new Error("The recording has no such frame");
    return found;
  }

  /** Seconds between the player and a car ahead: the sum of the gaps in between. */
  gapToCarAheadS(frame: RawFrame, position: number): number {
    let gap = 0;
    for (let at = this.lapData(frame).position; at > position; at--) gap += this.carAt(frame, at)!.data.gapToAheadS;
    return gap;
  }

  /** One car's frames of one lap, in order; the player's unless another car is given. */
  lapFrames(uid: bigint, lap: number, car?: number): RawFrame[] {
    return this.frames.filter((frame) => frame.sessionUid === uid && this.lapData(frame, car).lap === lap);
  }
}
