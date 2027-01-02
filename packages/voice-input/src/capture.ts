import { VOICE_CHAT_SAMPLE_RATE } from "@raceiq/shared/platform/voice-chat/protocol";
import { chosenMicrophone } from "./microphone-choice";
import { Resampler } from "./resampler";

export type MicrophoneError = "insecure" | "denied" | "no-mic" | "mic-lost" | "mic-failed";

export interface CaptureFrame { pcm: Int16Array<ArrayBuffer>; rms: number; durationMs: number }
export interface Capture { setEnabled(enabled: boolean): void; close(): void }

export function microphoneSupported(): boolean {
  return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== "undefined";
}

export function microphoneError(error: unknown): MicrophoneError {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "no-mic";
  return "mic-failed";
}

interface MicrophoneClaim { signal: AbortSignal; onTaken: () => void }

let owner: MicrophoneClaim | null = null;
const ownerListeners = new Set<() => void>();

const notifyOwnerChanged = () => { for (const listener of ownerListeners) listener(); };

/** Runs the listener when a feature takes the microphone or gives it back. */
export function subscribeMicrophoneUse(listener: () => void): () => void {
  ownerListeners.add(listener);
  return () => { ownerListeners.delete(listener); };
}

export const isMicrophoneInUse = () => owner !== null && !owner.signal.aborted;

function claimMicrophone(claim: MicrophoneClaim): void {
  const previous = owner;
  owner = claim;
  // An aborted claim can still be waiting for permission; its feature may already be opening this one.
  if (previous && !previous.signal.aborted) previous.onTaken();
  notifyOwnerChanged();
}

function releaseMicrophone(claim: MicrophoneClaim): void {
  if (owner !== claim) return;
  owner = null;
  notifyOwnerChanged();
}

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };

async function openMicrophone(): Promise<MediaStream> {
  const deviceId = chosenMicrophone();
  if (!deviceId) return navigator.mediaDevices.getUserMedia({ audio: AUDIO });
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { ...AUDIO, deviceId: { exact: deviceId } } });
  } catch (error) {
    if (microphoneError(error) !== "no-mic") throw error;
    return navigator.mediaDevices.getUserMedia({ audio: AUDIO });
  }
}

/** Only one capture is open at a time across features; opening one takes the microphone from the other. */
export async function openCapture({ workletUrl, signal, onFrame, onEnded, onTaken }: {
  workletUrl: string;
  signal: AbortSignal;
  onFrame: (frame: CaptureFrame) => void;
  onEnded: () => void;
  /** Another feature took the microphone; stop and abort `signal`. */
  onTaken: () => void;
}): Promise<Capture> {
  const claim = { signal, onTaken };
  claimMicrophone(claim);
  let stream: MediaStream;
  try {
    stream = await openMicrophone();
  } catch (error) {
    releaseMicrophone(claim);
    throw error;
  }
  let context: AudioContext | undefined;
  const close = () => {
    releaseMicrophone(claim);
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
