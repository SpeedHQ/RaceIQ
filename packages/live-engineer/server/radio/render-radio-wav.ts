import { RADIO_AUDIO_CHANNELS, RADIO_AUDIO_SAMPLE_RATE } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { RadioMixer } from "./mixer";
import { RadioVoice } from "./voice";
import { decodeWav, encodePcm16Wav } from "./wav";

/** Renders a whole line as the station would play it at full volume. */
export function renderRadioWav(wav: ArrayBuffer, options: { radioStatic: boolean }): ArrayBuffer {
  const mixer = new RadioMixer();
  mixer.addVoice(new RadioVoice(decodeWav(wav), { keyup: options.radioStatic, release: options.radioStatic }, 1));
  const packets: Uint8Array[] = [];
  while (mixer.active) packets.push(mixer.renderPacket());
  return encodePcm16Wav(packets, RADIO_AUDIO_SAMPLE_RATE, RADIO_AUDIO_CHANNELS);
}
