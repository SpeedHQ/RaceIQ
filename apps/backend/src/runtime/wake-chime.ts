import { RADIO_AUDIO_SAMPLE_RATE } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";

const NOTES_HZ = [880, 1_174.66];
const NOTE_FRAMES = (90 * RADIO_AUDIO_SAMPLE_RATE) / 1_000;
const ATTACK_FRAMES = (10 * RADIO_AUDIO_SAMPLE_RATE) / 1_000;
const RELEASE_FRAMES = (50 * RADIO_AUDIO_SAMPLE_RATE) / 1_000;
/** The radio's voice effect raises quiet input several times over. */
const PEAK = 0.1;
const HEADER_BYTES = 44;
const SAMPLE_BYTES = 2;
const PCM_FORMAT = 1;
const CHANNELS = 1;
/** Chunk names as little-endian words, like every other header field. */
const RIFF = 0x46464952;
const WAVE = 0x45564157;
const FMT = 0x20746d66;
const DATA = 0x61746164;

const headerWords = (dataBytes: number): number[] => [
  RIFF, HEADER_BYTES - 8 + dataBytes, WAVE,
  FMT, 16, PCM_FORMAT | (CHANNELS << 16), RADIO_AUDIO_SAMPLE_RATE, RADIO_AUDIO_SAMPLE_RATE * SAMPLE_BYTES, SAMPLE_BYTES | ((SAMPLE_BYTES * 8) << 16),
  DATA, dataBytes,
];

const ease = (progress: number): number => (1 - Math.cos(Math.PI * Math.min(1, progress))) / 2;

function createWakeChime(): ArrayBuffer {
  const dataBytes = NOTES_HZ.length * NOTE_FRAMES * SAMPLE_BYTES;
  const wav = new ArrayBuffer(HEADER_BYTES + dataBytes);
  const view = new DataView(wav);
  headerWords(dataBytes).forEach((word, index) => view.setUint32(index * 4, word, true));
  let offset = HEADER_BYTES;
  for (const frequency of NOTES_HZ) {
    for (let frame = 0; frame < NOTE_FRAMES; frame += 1) {
      const envelope = ease(frame / ATTACK_FRAMES) * ease((NOTE_FRAMES - frame) / RELEASE_FRAMES);
      const sample = Math.sin((2 * Math.PI * frequency * frame) / RADIO_AUDIO_SAMPLE_RATE) * envelope * PEAK;
      view.setInt16(offset, Math.round(sample * 32_767), true);
      offset += SAMPLE_BYTES;
    }
  }
  return wav;
}

/** Tells the driver that the wake phrase was heard. 16-bit mono PCM at the radio's own rate. */
export const WAKE_CHIME: ArrayBuffer = createWakeChime();
