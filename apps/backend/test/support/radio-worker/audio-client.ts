import {
  isRadioAudioEndpointMessageV1,
  isRadioAudioFormatMessageV1,
  type RadioAudioClient,
  type RadioAudioEndpointMessageV1,
} from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";

export class AudioClient {
  readonly packets: Uint8Array[] = [];
  /** When each packet arrived. */
  readonly arrivals: number[] = [];
  readonly messages: unknown[] = [];
  readonly closed: Promise<void>;
  private readonly socket: WebSocket;
  private waiting: { matches(): boolean; resolve(): void }[] = [];

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.binaryType = "arraybuffer";
    this.closed = new Promise((resolve) => this.socket.addEventListener("close", () => resolve(), { once: true }));
    this.socket.addEventListener("message", ({ data }) => {
      if (typeof data === "string") this.messages.push(JSON.parse(data));
      else {
        this.packets.push(new Uint8Array(data));
        this.arrivals.push(performance.now());
      }
      const met = this.waiting.filter((entry) => entry.matches());
      this.waiting = this.waiting.filter((entry) => !met.includes(entry));
      for (const entry of met) entry.resolve();
    });
  }

  until(matches: () => boolean): Promise<void> {
    if (matches()) return Promise.resolve();
    return new Promise((resolve) => this.waiting.push({ matches, resolve }));
  }

  // Called on an instance that radio-harness.ts gets from an untyped local, which fallow does not follow.
  // fallow-ignore-next-line unused-class-member
  async endpoint(): Promise<RadioAudioEndpointMessageV1> {
    await this.until(() => this.messages.some(isRadioAudioEndpointMessageV1));
    return this.messages.find(isRadioAudioEndpointMessageV1)!;
  }

  format(): Promise<void> {
    return this.until(() => this.messages.some(isRadioAudioFormatMessageV1));
  }

  setReady(ready: boolean): void {
    this.send(JSON.stringify({ type: "audio-ready", ready }));
  }

  send(message: string): void {
    this.socket.send(message);
  }

  async close(): Promise<void> {
    this.socket.close();
    await this.closed;
  }
}

export function audioUrl(port: number, path: string, client: RadioAudioClient): string {
  return `ws://127.0.0.1:${port}${path}?client=${client}`;
}
