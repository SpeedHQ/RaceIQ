import type { Page } from "@playwright/test";
import { RADIO_AUDIO_CHANNELS, RADIO_AUDIO_PACKET_BYTES, RADIO_AUDIO_SAMPLE_RATE } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";

export interface AudioPacket {
  at: number;
  samples: Buffer;
}

/** Records the radio audio this page is sent. */
export function recordAudio(page: Page): AudioPacket[] {
  const packets: AudioPacket[] = [];
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    if (typeof payload !== "string" && payload.byteLength === RADIO_AUDIO_PACKET_BYTES) packets.push({ at: Date.now(), samples: payload });
  }));
  return packets;
}

/** Null when the packet is silent. */
function pitchOf(samples: Buffer): number | null {
  const left = (frame: number): number => samples.readInt16LE(frame * RADIO_AUDIO_CHANNELS * 2);
  const frames = samples.byteLength / (RADIO_AUDIO_CHANNELS * 2);
  let first: number | null = null;
  let last = 0;
  let waves = 0;
  for (let frame = 1; frame < frames; frame++) {
    const before = left(frame - 1);
    const after = left(frame);
    if (before >= 0 || after < 0) continue;
    const crossing = frame - 1 + before / (before - after);
    if (first === null) first = crossing;
    else waves++;
    last = crossing;
  }
  return first === null || waves === 0 ? null : (waves * RADIO_AUDIO_SAMPLE_RATE) / (last - first);
}

export const isAudible = ({ samples }: AudioPacket): boolean => pitchOf(samples) !== null;
