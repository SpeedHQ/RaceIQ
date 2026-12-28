export const RADIO_AUDIO_PROTOCOL_VERSION = 1;
export const RADIO_AUDIO_SAMPLE_RATE = 48_000;
export const RADIO_AUDIO_CHANNELS = 2;
export const RADIO_AUDIO_PACKET_MS = 20;
export const RADIO_AUDIO_PACKET_FRAMES = (RADIO_AUDIO_SAMPLE_RATE * RADIO_AUDIO_PACKET_MS) / 1000;
export const RADIO_AUDIO_PACKET_BYTES = RADIO_AUDIO_PACKET_FRAMES * RADIO_AUDIO_CHANNELS * 2;
export const RADIO_AUDIO_SERVER_LEAD_MS = 40;
export const RADIO_AUDIO_CLIENT_TARGET_MS = 40;
export const RADIO_AUDIO_CLIENT_MAX_MS = 120;
export const RADIO_AUDIO_MAX_UNSENT_MS = 100;
export const RADIO_AUDIO_DIRECT_TIMEOUT_MS = 1_000;
export const RADIO_AUDIO_MAIN_PATH = "/api/live-engineer/audio";
export const RADIO_AUDIO_DIRECT_PATH = "/audio";

export type RadioAudioClient = "desktop" | "browser";
export interface RadioAudioEndpointMessageV1 { type: "audio-endpoint"; protocolVersion: 1; port: number | null }
export interface RadioAudioFormatMessageV1 { type: "audio-format"; protocolVersion: 1; sampleRate: 48000; channels: 2; encoding: "s16le"; packetMs: 20 }
export interface RadioAudioReadyMessageV1 { type: "audio-ready"; ready: boolean }
export interface LiveEngineerRadioStateMessageV1 { type: "live-engineer-radio-state"; speaking: boolean }

export const RADIO_AUDIO_FORMAT_MESSAGE: RadioAudioFormatMessageV1 = {
  type: "audio-format",
  protocolVersion: RADIO_AUDIO_PROTOCOL_VERSION,
  sampleRate: RADIO_AUDIO_SAMPLE_RATE,
  channels: RADIO_AUDIO_CHANNELS,
  encoding: "s16le",
  packetMs: RADIO_AUDIO_PACKET_MS,
};

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? value as Record<string, unknown> : null;

export const isRadioAudioClient = (value: unknown): value is RadioAudioClient => value === "desktop" || value === "browser";

export function isRadioAudioEndpointMessageV1(value: unknown): value is RadioAudioEndpointMessageV1 {
  const message = record(value);
  return message?.type === "audio-endpoint" && message.protocolVersion === RADIO_AUDIO_PROTOCOL_VERSION
    && (message.port === null || typeof message.port === "number");
}

export function isRadioAudioFormatMessageV1(value: unknown): value is RadioAudioFormatMessageV1 {
  const message = record(value);
  return message?.type === "audio-format" && message.protocolVersion === RADIO_AUDIO_PROTOCOL_VERSION
    && message.sampleRate === RADIO_AUDIO_SAMPLE_RATE && message.channels === RADIO_AUDIO_CHANNELS
    && message.encoding === "s16le" && message.packetMs === RADIO_AUDIO_PACKET_MS;
}

export function isRadioAudioReadyMessageV1(value: unknown): value is RadioAudioReadyMessageV1 {
  const message = record(value);
  return message?.type === "audio-ready" && typeof message.ready === "boolean";
}

export function isLiveEngineerRadioStateMessageV1(value: unknown): value is LiveEngineerRadioStateMessageV1 {
  const message = record(value);
  return message?.type === "live-engineer-radio-state" && typeof message.speaking === "boolean";
}
