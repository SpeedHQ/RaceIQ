import { resolve } from "node:path";
import { F1_HEADER_SIZE, F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { f1FrameRange } from "@raceiq/test-support/recordings/f1-frame-range";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import type { DatagramRange, UdpRecording } from "./udp-feed";

const recordingPath = (name: string) => resolve(import.meta.dirname, "../../../../packages/test-fixtures/artifacts/sessions", name);

/** The frame number that rewinds with a flashback, and the one that does not. */
const FRAME_IDENTIFIER_OFFSETS = [19, 23];

/** The player's lap data, read straight from the game's bytes. */
interface RawLapData {
  currentLapS: number;
  lap: number;
}

interface RawFrame {
  /** Index of the lap data datagram in the recording. */
  index: number;
  player: number;
}

export class F1Recording implements UdpRecording {
  readonly datagrams: readonly Buffer[];
  /** One entry per game frame, at its lap data datagram. */
  readonly frames: readonly RawFrame[];

  constructor(name: string) {
    this.datagrams = readUdpDump(recordingPath(name));
    this.frames = this.datagrams.flatMap((datagram, index) => datagram.readUInt8(6) !== F1_PACKET_IDS.LAP_DATA ? [] : [{
      index, player: datagram.readUInt8(27),
    }]);
  }

  lapData(frame: RawFrame): RawLapData {
    const bytes = this.datagrams[frame.index]!;
    const at = F1_HEADER_SIZE + 57 * frame.player;
    return { currentLapS: bytes.readUInt32LE(at + 4) / 1000, lap: bytes.readUInt8(at + 33) };
  }

  timeS(datagram: Buffer): number {
    return datagram.readFloatLE(15);
  }

  framesLater(datagram: Buffer, frames: number): Buffer {
    if (frames === 0) return datagram;
    const later = Buffer.from(datagram);
    for (const offset of FRAME_IDENTIFIER_OFFSETS) later.writeUInt32LE(datagram.readUInt32LE(offset) + frames, offset);
    return later;
  }

  /** Every datagram the game sent for this frame. */
  range({ index }: RawFrame): DatagramRange {
    return f1FrameRange(this.datagrams, index);
  }

  find(matches: (data: RawLapData) => boolean): RawFrame {
    const found = this.frames.find((frame) => matches(this.lapData(frame)));
    if (!found) throw new Error("The recording has no such frame");
    return found;
  }
}
