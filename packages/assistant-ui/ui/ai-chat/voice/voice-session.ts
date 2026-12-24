import type { AssistantRuntime } from "@assistant-ui/react";
import { VOICE_CHAT_MAX_KEY_TERMS, type VoiceChatClientMessage, type VoiceChatMode, type VoiceChatServerMessage } from "@raceiq/shared/platform/voice-chat/protocol";
import type { AssistantUiSpeechPlayer, AssistantUiVoiceHost } from "../../../contracts";
import { type Capture, type CaptureFrame, microphoneError, microphoneSupported, openCapture } from "./capture";
import { isEcho, spokenWords } from "./echo";
import { SentenceSplitter } from "./sentences";
import { type SpeechNotice, SpeechQueue } from "./speech-queue";
import { INITIAL_TURN, reduceTurn, type TurnEffect, type TurnEvent, type TurnState } from "./turn-machine";

const SUSTAINED_SPEECH_MS = 150;
// Playback is held as soon as speech is likely and only cancelled once it is sustained, so a noise costs a repeat, not the reply.
const LIKELY_SPEECH_MS = 60;
// Syllables and stop consonants dip below the threshold; a shorter dip does not restart the count.
const MAX_SPEECH_GAP_MS = 150;
const MIN_SPEECH_RMS = 0.03;
const NOISE_FLOOR_RATIO = 3;
const NOISE_FLOOR_FALL = 0.05;
// Slow enough that the start of a sentence barely raises the floor, fast enough to learn a fan in seconds.
const NOISE_FLOOR_RISE = 0.005;

export interface VoiceSnapshot extends TurnState {
  muted: boolean;
  talking: boolean;
  notice: SpeechNotice | null;
  /** The message being played again on request. */
  replayId: string | null;
  /** Speech is being generated and nothing has been heard yet. */
  preparing: boolean;
}

export interface InputLevel { rms: number; speech: boolean }
type InputListener = (level: InputLevel, durationMs: number) => void;

const SILENCE: InputLevel = { rms: 0, speech: false };

type Thread = AssistantRuntime["thread"];
type ThreadMessages = ReturnType<Thread["getState"]>["messages"];
type ThreadMessage = ThreadMessages[number];

function replyText(message: ThreadMessage): string {
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
}

export class VoiceSession {
  private snapshot: VoiceSnapshot = { ...INITIAL_TURN, muted: false, talking: false, notice: null, replayId: null, preparing: false };
  private readonly listeners = new Set<() => void>();
  private readonly inputListeners = new Set<InputListener>();
  private controller: AbortController | null = null;
  private socket: WebSocket | null = null;
  private capture: Capture | null = null;
  private player: AssistantUiSpeechPlayer | null = null;
  private speech: SpeechQueue | null = null;
  private unsubscribeThread: (() => void) | null = null;
  private ready = false;
  private callout = false;
  private hearing = false;
  private loudMs = 0;
  private quietMs = 0;
  private held = false;
  private spoken: string[] = [];
  private radioOverlap = false;
  private noiseFloor = 0;
  private pendingText: string | null = null;
  private cancelling: Promise<void> | null = null;
  private reply: { id: string; splitter: SentenceSplitter } | null = null;
  private running = false;

  private readonly host: AssistantUiVoiceHost;
  private readonly thread: Thread;
  private readonly keyTerms: () => string[];
  private readonly cancelServerRun: () => Promise<void>;

  constructor(host: AssistantUiVoiceHost, thread: Thread, keyTerms: () => string[], cancelServerRun: () => Promise<void>) {
    this.host = host;
    this.thread = thread;
    this.keyTerms = keyTerms;
    this.cancelServerRun = cancelServerRun;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** Microphone level per captured frame, outside the snapshot so it never re-renders the chat. */
  subscribeInput(listener: InputListener): () => void {
    this.inputListeners.add(listener);
    return () => { this.inputListeners.delete(listener); };
  }

  getSnapshot = () => this.snapshot;

  get active(): boolean {
    return this.snapshot.phase !== "off" && this.snapshot.phase !== "error";
  }

  start(mode: VoiceChatMode): void {
    if (this.active) return;
    this.stopReplay();
    this.dispatch({ type: "start", mode });
    this.update({ muted: false, talking: false, notice: null });
    if (!microphoneSupported()) {
      this.dispatch({ type: "fail", error: "insecure" });
      return;
    }
    const controller = new AbortController();
    this.controller = controller;
    this.held = false;
    // Only replies that begin while listening are spoken; an earlier one could not be interrupted.
    this.openSpeech().cancel();
    this.quietMs = 0;
    this.running = this.thread.getState().isRunning;
    this.unsubscribeThread = this.thread.subscribe(() => this.readThread());
    void this.connect(mode, controller.signal);
  }

  stop(): void {
    this.dispatch({ type: "stop" });
    this.update({ notice: null });
  }

  /** Speaks a finished reply again, with or without voice mode. */
  replay(id: string, sentences: string[]): void {
    if (this.snapshot.phase === "loading" || this.pendingText !== null || this.thread.getState().isRunning) return;
    this.stopReplay();
    if (this.active) {
      this.dispatch({ type: "interrupt" });
      this.beginReply();
    } else {
      this.held = false;
      this.openSpeech();
      this.unsubscribeThread = this.thread.subscribe(() => this.guardReplay(id));
    }
    this.update({ replayId: id, notice: null });
    this.speak(sentences);
    this.speech?.finish();
  }

  stopReplay(): void {
    if (this.snapshot.replayId === null) return;
    if (this.active) this.dispatch({ type: "interrupt" });
    else this.release();
  }

  private guardReplay(id: string): void {
    const { isRunning, messages } = this.thread.getState();
    if (isRunning || !messages.some((message) => message.id === id)) this.stopReplay();
  }

  private openSpeech(): SpeechQueue {
    this.player = this.host.createPlayer();
    void this.player.unlock();
    this.speech = new SpeechQueue({
      synthesize: this.host.synthesize,
      player: this.player,
      onPreparing: (preparing) => this.update({ preparing }),
      onSpeaking: () => this.dispatch({ type: "reply-audio" }),
      onDrained: () => this.finishSpeech(),
      onNotice: (notice) => this.update({ notice }),
    });
    this.speech.setPaused(this.callout);
    return this.speech;
  }

  private finishSpeech(): void {
    if (!this.active) {
      this.release();
      return;
    }
    this.update({ replayId: null });
    if (!this.thread.getState().isRunning) this.dispatch({ type: "reply-done" });
  }

  setMode(mode: VoiceChatMode): void {
    if (mode === this.snapshot.mode) return;
    if (!this.active) {
      this.update({ mode });
      return;
    }
    this.stop();
    this.start(mode);
  }

  setMuted(muted: boolean): void {
    if (muted && this.snapshot.talking) this.setTalking(false);
    else if (muted && this.hearing) this.send({ type: "end" });
    this.loudMs = 0;
    this.holdSpeech(false);
    this.capture?.setEnabled(!muted);
    this.update({ muted });
  }

  setTalking(talking: boolean): void {
    if (this.snapshot.mode !== "push-to-talk" || talking === this.snapshot.talking || !this.ready) return;
    if (talking) this.dispatch({ type: "interrupt" });
    this.update({ talking });
    if (!talking) this.send({ type: "end" });
  }

  setCallout(active: boolean): void {
    this.callout = active;
    if (active) this.radioOverlap = true;
    this.speech?.setPaused(active || this.held);
  }

  private holdSpeech(held: boolean): void {
    this.held = held;
    this.speech?.setPaused(held || this.callout);
  }

  private async connect(mode: VoiceChatMode, signal: AbortSignal): Promise<void> {
    try {
      const capture = await openCapture({
        workletUrl: this.host.workletUrl,
        signal,
        onFrame: (frame) => this.readFrame(frame),
        onEnded: () => this.dispatch({ type: "fail", error: "mic-lost" }),
      });
      if (signal.aborted) return capture.close();
      this.capture = capture;
    } catch (error) {
      if (!signal.aborted) this.dispatch({ type: "fail", error: microphoneError(error) });
      return;
    }
    const socket = new WebSocket(this.host.listenUrl());
    this.socket = socket;
    socket.onopen = () => this.send({ type: "start", mode, keyTerms: [...new Set(this.keyTerms().filter(Boolean))].slice(0, VOICE_CHAT_MAX_KEY_TERMS) });
    socket.onmessage = ({ data }) => this.readMessage(JSON.parse(String(data)) as VoiceChatServerMessage);
    socket.onclose = () => this.dispatch({ type: "fail", error: "connection" });
  }

  private send(message: VoiceChatClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private readFrame({ pcm, rms, durationMs }: CaptureFrame): void {
    const { mode, muted, talking } = this.snapshot;
    if (!this.ready || muted || (mode === "push-to-talk" && !talking)) {
      this.reportInput(SILENCE, durationMs);
      return;
    }
    this.sendAudio(pcm);
    const speech = mode === "push-to-talk" || this.detectSpeech(rms, durationMs);
    this.reportInput({ rms, speech }, durationMs);
  }

  private reportInput(level: InputLevel, durationMs: number): void {
    for (const listener of this.inputListeners) listener(level, durationMs);
  }

  private sendAudio(pcm: CaptureFrame["pcm"]): void {
    if (pcm.length && this.socket?.readyState === WebSocket.OPEN) this.socket.send(pcm);
  }

  private detectSpeech(rms: number, durationMs: number): boolean {
    const quiet = rms < Math.max(MIN_SPEECH_RMS, this.noiseFloor * NOISE_FLOOR_RATIO);
    this.trackNoiseFloor(rms, quiet);
    if (quiet) this.hearQuiet(durationMs);
    else this.hearLoud(durationMs);
    return !quiet;
  }

  private trackNoiseFloor(rms: number, quiet: boolean): void {
    if (this.snapshot.phase === "listening" && (quiet || !this.hearing)) {
      this.noiseFloor += (rms - this.noiseFloor) * (quiet ? NOISE_FLOOR_FALL : NOISE_FLOOR_RISE);
    }
  }

  private hearQuiet(durationMs: number): void {
    this.quietMs += durationMs;
    if (this.quietMs > MAX_SPEECH_GAP_MS) {
      this.loudMs = 0;
      this.holdSpeech(false);
    }
  }

  private hearLoud(durationMs: number): void {
    this.quietMs = 0;
    this.loudMs += durationMs;
    if (this.callout) return;
    const { phase } = this.snapshot;
    if (this.loudMs >= SUSTAINED_SPEECH_MS && (phase === "speaking" || (phase === "thinking" && this.hearing))) {
      this.dispatch({ type: "interrupt" });
      this.holdSpeech(false);
    } else if (this.loudMs >= LIKELY_SPEECH_MS && phase === "speaking") {
      this.holdSpeech(true);
    }
  }

  private readMessage(message: VoiceChatServerMessage): void {
    switch (message.type) {
      case "ready":
        this.ready = true;
        this.dispatch({ type: "ready" });
        return;
      case "error":
        this.dispatch({ type: "fail", error: message.code });
        return;
      case "speech-start":
        this.hearing = true;
        this.radioOverlap = this.callout;
        this.dispatch(message);
        return;
      case "final":
        this.hearing = false;
        this.interruptWithWords(message, 1);
        this.dispatch(message);
        return;
      case "partial":
        this.interruptWithWords(message, 2);
        this.dispatch(message);
    }
  }

  /** Echo cancellation can duck speech over a reply below the loudness threshold, so recognised words interrupt as well. */
  private interruptWithWords({ utterance, text }: { utterance: number; text: string }, minWords: number): void {
    const { mode, utterance: current } = this.snapshot;
    if (mode !== "auto" || this.radioOverlap || current?.id !== utterance || current.heard) return;
    const words = spokenWords(text);
    if (words.length < minWords || isEcho(words, this.spoken)) return;
    this.dispatch({ type: "interrupt" });
    this.holdSpeech(false);
  }

  private readThread(): void {
    const { isRunning, messages } = this.thread.getState();
    const wasRunning = this.running;
    this.running = isRunning;
    if (isRunning) this.followRun(messages, !wasRunning);
    else this.settleRun(messages, wasRunning);
  }

  private followRun(messages: ThreadMessages, started: boolean): void {
    if (this.pendingText !== null) return;
    if (started && this.snapshot.phase !== "loading") this.beginReply();
    this.speakReply(messages.at(-1), false);
  }

  private settleRun(messages: ThreadMessages, ended: boolean): void {
    if (this.pendingText !== null) {
      this.sendPending();
      return;
    }
    if (!ended) return;
    this.speakReply(messages.at(-1), true);
    this.speech?.finish();
  }

  private beginReply(): void {
    this.speech?.begin();
    this.spoken = [];
    this.update({ notice: null, replayId: null });
    this.dispatch({ type: "run-start" });
  }

  private speakReply(last: ThreadMessage | undefined, ended: boolean): void {
    if (last?.role !== "assistant") return;
    if (this.reply?.id !== last.id) this.reply = { id: last.id, splitter: new SentenceSplitter() };
    this.speak(this.reply.splitter.push(replyText(last), ended));
  }

  private speak(sentences: string[]): void {
    this.spoken.push(...sentences.flatMap(spokenWords));
    this.speech?.push(sentences);
  }

  private dispatch(event: TurnEvent): void {
    const { state, effects } = reduceTurn(this.snapshot, event);
    this.update(state);
    for (const effect of effects) this.apply(effect);
  }

  private apply(effect: TurnEffect): void {
    if (effect.type === "release") {
      this.release();
      return;
    }
    if (effect.type === "cancel") {
      this.speech?.cancel();
      this.update({ replayId: null });
      this.pendingText = null;
      if (this.thread.getState().isRunning) this.cancelRun();
      return;
    }
    this.pendingText = effect.text;
    this.sendPending();
  }

  private cancelRun(): void {
    this.thread.cancelRun();
    const cancelling = this.cancelServerRun().catch(() => {}).then(() => {
      if (this.cancelling !== cancelling) return;
      this.cancelling = null;
      this.sendPending();
    });
    this.cancelling = cancelling;
  }

  private sendPending(): void {
    if (this.pendingText === null || this.cancelling || this.thread.getState().isRunning) return;
    const text = this.pendingText;
    this.pendingText = null;
    this.thread.append(text);
  }

  private release(): void {
    this.controller?.abort();
    this.controller = null;
    this.unsubscribeThread?.();
    this.unsubscribeThread = null;
    if (this.socket) {
      this.socket.onopen = this.socket.onmessage = this.socket.onclose = null;
      this.socket.close();
      this.socket = null;
    }
    this.capture?.close();
    this.capture = null;
    this.speech?.cancel();
    this.speech = null;
    this.player?.dispose();
    this.player = null;
    this.ready = false;
    this.hearing = false;
    this.loudMs = 0;
    this.pendingText = null;
    this.cancelling = null;
    this.reply = null;
    this.update({ talking: false, replayId: null });
  }

  private update(patch: Partial<VoiceSnapshot>): void {
    const changed = (Object.keys(patch) as (keyof VoiceSnapshot)[]).some((key) => patch[key] !== this.snapshot[key]);
    if (!changed) return;
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}
