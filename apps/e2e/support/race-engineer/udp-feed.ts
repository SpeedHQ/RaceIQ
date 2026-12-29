import { createSocket, type Socket } from "node:dgram";
import { setTimeout as delay } from "node:timers/promises";

const HOLD_INTERVAL_MS = 25;
const MAX_LAG_MS = 10;

/** First and last datagram, both included. */
export type DatagramRange = readonly [start: number, end: number];

export interface UdpRecording {
  datagrams: readonly Buffer[];
  timeS: (datagram: Buffer) => number;
  /** The same datagram, as the game would send it this many frames later. */
  framesLater: (datagram: Buffer, frames: number) => Buffer;
}

/** Sends a recording to the app's UDP port as the game would, and can hold the car still between questions. */
export class UdpFeed {
  private readonly socket: Socket = createSocket("udp4");
  private readonly recording: UdpRecording;
  private readonly port: number;
  private next = 0;
  private holding: NodeJS.Timeout | null = null;
  private heldFrames = 0;

  constructor(recording: UdpRecording, port: number) {
    this.recording = recording;
    this.port = port;
  }

  /** Plays up to the end of these datagrams, then repeats them so the session stays live. */
  async driveTo([start, end]: DatagramRange, speed = 1): Promise<void> {
    this.release();
    const { datagrams, timeS } = this.recording;
    let startedAt = performance.now();
    let elapsedS = 0;
    let previous = timeS(datagrams[this.next]!);
    for (; this.next <= end; this.next++) {
      const datagram = datagrams[this.next]!;
      const time = timeS(datagram);
      // The game's clock starts again with a new session.
      elapsedS += Math.min(1, Math.max(0, time - previous));
      previous = time;
      const waitMs = (elapsedS * 1000) / speed - (performance.now() - startedAt);
      if (waitMs > 2) await delay(waitMs);
      // On a busy machine, run late instead of sending a burst that overflows the app's socket.
      else if (waitMs < -MAX_LAG_MS) startedAt -= waitMs;
      await this.send(datagram);
    }
    const repeated = datagrams.slice(start, end + 1);
    this.holding = setInterval(() => {
      this.heldFrames++;
      for (const datagram of repeated) void this.send(datagram);
    }, HOLD_INTERVAL_MS);
  }

  close(): void {
    this.release();
    this.socket.close();
  }

  private release(): void {
    if (this.holding) clearInterval(this.holding);
    this.holding = null;
  }

  private send(datagram: Buffer): Promise<void> {
    const sent = Promise.withResolvers<void>();
    this.socket.send(this.recording.framesLater(datagram, this.heldFrames), this.port, "127.0.0.1", (error) => error ? sent.reject(error) : sent.resolve());
    return sent.promise;
  }
}
