import { VOICE_CHAT_SAMPLE_RATE } from "@raceiq/shared/platform/voice-chat/protocol";
import { Resampler } from "./resampler";
import type { VoiceError } from "./turn-machine";

export interface CaptureFrame { pcm: Int16Array<ArrayBuffer>; rms: number; durationMs: number }
export interface Capture { setEnabled(enabled: boolean): void; close(): void }

export function microphoneSupported(): boolean {
  return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== "undefined";
}

export function microphoneError(error: unknown): VoiceError {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "no-mic";
  return "mic-failed";
}

export async function openCapture({ workletUrl, signal, onFrame, onEnded }: {
  workletUrl: string;
  signal: AbortSignal;
  onFrame: (frame: CaptureFrame) => void;
  onEnded: () => void;
}): Promise<Capture> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  let context: AudioContext | undefined;
  const close = () => {
    for (const track of stream.getTracks()) {
      track.onended = null;
      track.stop();
    }
    if (context && context.state !== "closed") void context.close().catch(() => {});
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    context = new AudioContext();
    await context.audioWorklet.addModule(workletUrl);
    signal.throwIfAborted();
    const node = new AudioWorkletNode(context, "raceiq-voice-capture", { channelCount: 1, channelCountMode: "explicit" });
    const resampler = new Resampler(context.sampleRate, VOICE_CHAT_SAMPLE_RATE);
    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      let energy = 0;
      for (const sample of data) energy += sample * sample;
      onFrame({ pcm: resampler.push(data), rms: Math.sqrt(energy / data.length), durationMs: (data.length / context!.sampleRate) * 1000 });
    };
    context.createMediaStreamSource(stream).connect(node);
    node.connect(context.destination);
    for (const track of stream.getAudioTracks()) track.onended = onEnded;
    await context.resume();
  } catch (error) {
    close();
    throw error;
  }
  return {
    setEnabled: (enabled) => { for (const track of stream.getAudioTracks()) track.enabled = enabled; },
    close,
  };
}
