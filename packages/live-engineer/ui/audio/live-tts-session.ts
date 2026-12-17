import type { LiveEngineerDeliveryStatusV3, LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { LiveTtsAudioPort } from "./live-tts-player";

type VoiceLine = LiveEngineerVoiceLineMessageV3 & { playbackDeadlineMs?: number };
type FailureReason = "expired" | "tts-unavailable" | "audio-blocked" | "decode-failed";

export interface LiveTtsCallbacks {
  enqueueControl(message: LiveEngineerDeliveryStatusV3): void;
  finishVoiceLine(deliveryId: string): void;
  setPlayback(playback: "idle" | "playing" | "failed"): void;
}

/** Plays the line with recorded clips; used when live synthesis fails and the voice pack is installed. */
export interface LiveTtsClipFallback {
  start(line: VoiceLine, volume: number, radioStatic: boolean): void;
  cancel(): void;
}

export type LiveTtsSynthesize = (text: string, signal: AbortSignal) => Promise<ArrayBuffer>;

export class LiveTtsPlaybackSession {
  private generation = 0;
  private activeDeliveryId: string | null = null;
  private abort: AbortController | null = null;
  private fallbackActive = false;
  private readonly audio: LiveTtsAudioPort;
  private readonly callbacks: LiveTtsCallbacks;
  private readonly synthesize: LiveTtsSynthesize;
  private readonly fallback: LiveTtsClipFallback;
  private readonly now: () => number;

  constructor(audio: LiveTtsAudioPort, callbacks: LiveTtsCallbacks, synthesize: LiveTtsSynthesize, fallback: LiveTtsClipFallback, now: () => number = () => performance.now()) {
    this.audio = audio;
    this.callbacks = callbacks;
    this.synthesize = synthesize;
    this.fallback = fallback;
    this.now = now;
  }

  start(line: VoiceLine, enabled: boolean, volume: number, radioStatic: boolean, packReady: boolean): void {
    this.cancel();
    const generation = ++this.generation;
    const deliveryId = line.deliveryId;
    const text = line.text;
    this.activeDeliveryId = deliveryId;
    const current = () => generation === this.generation && this.activeDeliveryId === deliveryId;
    const status = (value: Omit<Extract<LiveEngineerDeliveryStatusV3, { deliveryId: string }>, "type" | "protocolVersion" | "deliveryId">) => this.callbacks.enqueueControl({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId, ...value } as LiveEngineerDeliveryStatusV3);
    const fail = (reason: FailureReason) => {
      status({ status: "failed", reason } as never);
      this.callbacks.finishVoiceLine(deliveryId);
      this.callbacks.setPlayback("failed");
      this.activeDeliveryId = null;
    };
    const expired = () => (line.playbackDeadlineMs ?? line.expiresSessionTimeMs) <= this.now();
    if (!enabled) {
      status({ status: "muted", reason: "radio-disabled" } as never);
      this.callbacks.finishVoiceLine(deliveryId);
      this.activeDeliveryId = null;
      return;
    }
    if (expired()) return fail("expired");
    if (!text) return fail("tts-unavailable");
    this.audio.setVolume(volume);
    this.callbacks.setPlayback("playing");
    const abort = new AbortController();
    this.abort = abort;
    const handOff = () => {
      if (!packReady) return fail("tts-unavailable");
      this.fallbackActive = true;
      this.activeDeliveryId = null;
      this.fallback.start(line, volume, radioStatic);
    };
    void (async () => {
      let buffer: AudioBuffer;
      try {
        buffer = await this.audio.decode(await this.synthesize(text, abort.signal));
      } catch {
        if (current()) handOff();
        return;
      }
      if (!current()) return;
      if (expired()) return fail("expired");
      status({ status: "started" } as never);
      try {
        await this.audio.play(buffer, radioStatic && line.family !== "spotter");
      } catch (error) {
        if (!current()) return;
        const code = error && typeof error === "object" && "code" in error ? error.code : null;
        return fail(code === "audio-blocked" ? "audio-blocked" : "decode-failed");
      }
      if (!current()) return;
      status({ status: "completed" } as never);
      this.callbacks.finishVoiceLine(deliveryId);
      this.callbacks.setPlayback("idle");
      this.activeDeliveryId = null;
    })();
  }

  cancel(): void {
    this.generation += 1;
    this.abort?.abort();
    this.abort = null;
    if (this.activeDeliveryId !== null) this.audio.stop();
    this.activeDeliveryId = null;
    if (this.fallbackActive) this.fallback.cancel();
    this.fallbackActive = false;
  }

  dispose(): void {
    this.cancel();
    this.audio.dispose();
  }

  setVolume(volume: number): void {
    this.audio.setVolume(volume);
  }
}
