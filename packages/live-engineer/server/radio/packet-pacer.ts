import { RADIO_AUDIO_PACKET_MS, RADIO_AUDIO_SERVER_LEAD_MS } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";

const MAX_CATCH_UP_MS = 200;

/** Tracks when each packet should play, so late timers catch up and sleep does not cause a burst. */
export class PacketPacer {
  private nextPlaysAt = -Infinity;

  /** Earliest time the next packet may be sent. */
  get nextDueAt(): number {
    return this.nextPlaysAt + RADIO_AUDIO_PACKET_MS - RADIO_AUDIO_SERVER_LEAD_MS;
  }

  /** Begins a new run of packets after silence, behind any audio already sent. */
  resume(now: number): void {
    this.nextPlaysAt = Math.max(this.nextPlaysAt, now);
  }

  skipGap(now: number): void {
    if (now - this.nextPlaysAt > MAX_CATCH_UP_MS) this.nextPlaysAt = now;
  }

  advance(): void {
    this.nextPlaysAt += RADIO_AUDIO_PACKET_MS;
  }
}
