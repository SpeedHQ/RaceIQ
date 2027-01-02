import type { VoiceChatErrorCode, VoiceChatMode, VoiceChatServerMessage } from "@raceiq/shared/platform/voice-chat/protocol";
import { type CaptureFrame, type InputLevelSource, type InputListener, type MicrophoneError, microphoneError, microphoneSupported, openCapture, type VoiceCaptureSource } from "@raceiq/voice-input";

const AUDIBLE_RMS = 0.03;
const SILENCE = { rms: 0, speech: false };

export type EngineerVoiceError = MicrophoneError | VoiceChatErrorCode | "connection";

export interface EngineerMicSnapshot {
  phase: "off" | "starting" | "on";
  mode: VoiceChatMode;
  talking: boolean;
  partial: string;
  /** The last finished sentence. */
  heard: string;
  error: EngineerVoiceError | null;
}

/** Sends microphone audio to the server, which recognises it and asks the question itself. */
export class EngineerMic implements InputLevelSource {
  private snapshot: EngineerMicSnapshot = { phase: "off", mode: "auto", talking: false, partial: "", heard: "", error: null };
  private readonly listeners = new Set<() => void>();
  private readonly inputListeners = new Set<InputListener>();
  private controller: AbortController | null = null;
  private socket: WebSocket | null = null;
  private readonly host: VoiceCaptureSource;
  private readonly asks: boolean;

  /** Without `asks`, speech is only recognised and never reaches the Race Engineer. */
  constructor(host: VoiceCaptureSource, asks = true) {
    this.host = host;
    this.asks = asks;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  subscribeInput(listener: InputListener): () => void {
    this.inputListeners.add(listener);
    return () => { this.inputListeners.delete(listener); };
  }

  getSnapshot = () => this.snapshot;

  start(): void {
    if (this.snapshot.phase !== "off") return;
    if (!microphoneSupported()) return this.update({ error: "insecure" });
    const controller = new AbortController();
    this.controller = controller;
    // A refused slot stays known until the server grants it, so a quiet retry can stay quiet.
    this.update({ phase: "starting", heard: "", error: this.snapshot.error === "busy" ? "busy" : null });
    void this.connect(controller.signal);
  }

  stop(): void {
    this.end(null);
  }

  /** The server reads the mode once per connection, so a change while listening reconnects. */
  setMode(mode: VoiceChatMode): void {
    if (mode === this.snapshot.mode) return;
    const active = this.snapshot.phase !== "off";
    if (active) this.stop();
    this.update({ mode });
    if (active) this.start();
  }

  setTalking(talking: boolean): void {
    const { mode, phase } = this.snapshot;
    if (mode !== "push-to-talk" || phase !== "on" || talking === this.snapshot.talking) return;
    this.update({ talking });
    if (!talking) this.send(JSON.stringify({ type: "end" }));
  }

  private async connect(signal: AbortSignal): Promise<void> {
    try {
      const capture = await openCapture({
        workletUrl: this.host.workletUrl,
        signal,
        onFrame: (frame) => this.readFrame(frame),
        onEnded: () => this.end("mic-lost"),
        onTaken: () => this.stop(),
      });
      if (signal.aborted) return capture.close();
    } catch (error) {
      if (!signal.aborted) this.end(microphoneError(error));
      return;
    }
    const socket = new WebSocket(this.host.listenUrl());
    this.socket = socket;
    socket.onopen = () => this.send(JSON.stringify({ type: "start", mode: this.snapshot.mode, keyTerms: [], ...(this.asks && { purpose: "race-engineer" }) }));
    socket.onmessage = ({ data }) => { if (!signal.aborted) this.readMessage(JSON.parse(String(data))); };
    socket.onclose = () => { if (!signal.aborted) this.end("connection"); };
  }

  private readMessage(message: VoiceChatServerMessage): void {
    switch (message.type) {
      case "ready": return this.update({ phase: "on", error: null });
      case "error": return this.end(message.code);
      case "talk": return this.setTalking(message.held);
      case "partial": return this.update({ partial: message.text });
      case "speech-start": return this.update({ partial: "" });
      case "final": return this.update({ partial: "", heard: message.text });
    }
  }

  private readFrame({ pcm, rms, durationMs }: CaptureFrame): void {
    const { phase, mode, talking } = this.snapshot;
    const sending = phase === "on" && (mode === "auto" || talking);
    if (sending && pcm.length) this.send(pcm);
    const level = sending ? { rms, speech: rms >= AUDIBLE_RMS } : SILENCE;
    for (const listener of this.inputListeners) listener(level, durationMs);
  }

  private send(data: string | CaptureFrame["pcm"]): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(data);
  }

  private end(error: EngineerVoiceError | null): void {
    this.controller?.abort();
    this.controller = null;
    this.socket?.close();
    this.socket = null;
    this.update({ phase: "off", talking: false, partial: "", error });
  }

  private update(patch: Partial<EngineerMicSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}
