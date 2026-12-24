import type { LiveEngineerDeliveryStatusV3, LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { LiveTtsAudioPort } from "./live-tts-player";

type VoiceLine = LiveEngineerVoiceLineMessageV3 & { playbackDeadlineMs?: number; chained?: boolean };
type FailureReason = "expired" | "tts-unavailable" | "audio-blocked" | "decode-failed";

export interface LiveTtsCallbacks {
  enqueueControl(message: LiveEngineerDeliveryStatusV3): void;
  finishVoiceLine(deliveryId: string): void;
  setPlayback(playback: "idle" | "playing" | "failed"): void;
  setTestLine?(playing: boolean): void;
}

export type LiveTtsSynthesize = (text: string, signal: AbortSignal) => Promise<ArrayBuffer>;

export class LiveTtsPlaybackSession {
  private generation = 0;
  private activeDeliveryId: string | null = null;
  private abort: AbortController | null = null;
  private testLinePlaying = false;
  private releaseHeld = false;
  private readonly audio: LiveTtsAudioPort;
  private readonly callbacks: LiveTtsCallbacks;
  private readonly synthesize: LiveTtsSynthesize;
  private readonly now: () => number;

  constructor(audio: LiveTtsAudioPort, callbacks: LiveTtsCallbacks, synthesize: LiveTtsSynthesize, now: () => number = () => performance.now()) {
    this.audio = audio;
    this.callbacks = callbacks;
    this.synthesize = synthesize;
    this.now = now;
  }

  start(line: VoiceLine, enabled: boolean, volume: number, radioStatic: boolean): void {
    this.cancel();
    const generation = ++this.generation;
    this.releaseHeld = false;
    const deliveryId = line.deliveryId;
    const text = line.text;
    this.activeDeliveryId = deliveryId;
    const current = () => generation === this.generation && this.activeDeliveryId === deliveryId;
    const status = (value: { status: LiveEngineerDeliveryStatusV3["status"]; reason?: LiveEngineerDeliveryStatusV3["reason"] }) => this.callbacks.enqueueControl({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId, ...value } as LiveEngineerDeliveryStatusV3);
    const fail = (reason: FailureReason) => {
      status({ status: "failed", reason });
      this.callbacks.finishVoiceLine(deliveryId);
      this.callbacks.setPlayback("failed");
      this.activeDeliveryId = null;
    };
    const expired = () => (line.playbackDeadlineMs ?? line.expiresSessionTimeMs) <= this.now();
    if (!enabled) {
      status({ status: "muted", reason: "radio-disabled" });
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
    void (async () => {
      let buffer: AudioBuffer;
      try {
        buffer = await this.audio.decode(await this.synthesize(text, abort.signal));
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : null;
        if (current()) fail(code === "decode-failed" ? "decode-failed" : "tts-unavailable");
        return;
      }
      if (!current()) return;
      if (expired()) return fail("expired");
      status({ status: "started" });
      try {
        const radio = radioStatic && line.family !== "spotter";
        await this.audio.play(buffer, { keyup: radio && !line.chained, release: radio && !this.releaseHeld, chained: line.chained });
      } catch (error) {
        if (!current()) return;
        const code = error && typeof error === "object" && "code" in error ? error.code : null;
        return fail(code === "audio-blocked" ? "audio-blocked" : "decode-failed");
      }
      if (!current()) return;
      status({ status: "completed" });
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
    this.setTestLinePlaying(false);
  }

  private setTestLinePlaying(playing: boolean): void {
    this.testLinePlaying = playing;
    this.callbacks.setTestLine?.(playing);
  }

  /** A line is queued behind the active one, so skip its closing radio click. */
  holdChannelOpen(): void {
    if (this.activeDeliveryId === null) return;
    this.releaseHeld = true;
    this.audio.cancelRelease();
  }

  /** Speaks `text` at `volume` so the driver hears a volume change; a live callout keeps priority. */
  playTestLine(text: string, volume: number): void {
    this.audio.setVolume(volume);
    if (this.activeDeliveryId !== null) return;
    if (this.testLinePlaying) this.cancel();
    const generation = ++this.generation;
    this.setTestLinePlaying(true);
    const abort = new AbortController();
    this.abort = abort;
    const done = () => { if (generation === this.generation) this.setTestLinePlaying(false); };
    void (async () => {
      try {
        const buffer = await this.audio.decode(await this.synthesize(text, abort.signal));
        if (generation === this.generation) await this.audio.play(buffer, { keyup: true, release: true });
      } catch {
        return;
      } finally {
        done();
      }
    })();
  }

  dispose(): void {
    this.cancel();
    this.audio.dispose();
  }

  setVolume(volume: number): void {
    this.audio.setVolume(volume);
  }
}
