import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AssistantRuntime } from "@assistant-ui/react";
import type { AssistantUiVoiceHost } from "../../contracts";
import { VoiceSession } from "../../ui/ai-chat/voice/voice-session";

const SAMPLE_RATE = 48_000;
const FRAME = 1024;
const saved = new Map<string, PropertyDescriptor | undefined>();
const define = (name: string, value: unknown) => {
  if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
};

const sockets: FakeSocket[] = [];
let microphone: { onmessage: ((event: { data: Float32Array }) => void) | null };

class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() { sockets.push(this); }
  send(data: unknown) { this.sent.push(typeof data === "string" ? JSON.parse(data) : data); }
  close() {}
}

beforeEach(() => {
  define("window", { isSecureContext: true });
  define("navigator", { mediaDevices: { getUserMedia: async () => {
    const track = { addEventListener() {}, removeEventListener() {}, stop() {}, enabled: true, onended: null };
    return { getTracks: () => [track], getAudioTracks: () => [track] };
  } } });
  define("AudioContext", class {
    sampleRate = SAMPLE_RATE;
    state = "running";
    destination = {};
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
  });
  define("AudioWorkletNode", class {
    port = { onmessage: null, postMessage() {}, close() {} };
    constructor() { microphone = this.port; }
    connect() {}
    disconnect() {}
  });
  define("WebSocket", FakeSocket);
});

afterEach(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  saved.clear();
});

function chat(cancelServerRun: () => Promise<void> = async () => {}) {
  const thread = {
    state: { isRunning: false, messages: [] as { id: string; role: string; content: { type: string; text: string }[] }[] },
    listeners: new Set<() => void>(),
    sent: [] as string[],
    cancels: 0,
    getState() { return this.state; },
    subscribe(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); },
    append(text: string) { this.sent.push(text); },
    cancelRun() { this.cancels++; this.change({ isRunning: false }); },
    change(patch: Partial<typeof this.state>) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); },
    reply(id: string, text: string) { this.change({ isRunning: true, messages: [{ id, role: "assistant", content: [{ type: "text", text }] }] }); },
  };
  const spoken: string[] = [];
  const pending = new Promise<void>(() => {});
  const host = {
    workletUrl: "",
    listenUrl: () => "",
    createPlayer: () => ({ unlock: async () => {}, stop() {}, dispose() {}, play: () => ({ received: Promise.resolve(), started: Promise.resolve(), ended: pending, cancel() {} }) }),
    synthesize: async (text: string) => { spoken.push(text); return new Response("wav"); },
  } as unknown as AssistantUiVoiceHost;
  const session = new VoiceSession(host, thread as unknown as AssistantRuntime["thread"], () => [], cancelServerRun);
  return { session, thread, spoken };
}

async function settle() {
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
}
const receive = (message: object) => sockets.at(-1)?.onmessage?.({ data: JSON.stringify(message) });

async function listening(session: VoiceSession, mode: "auto" | "push-to-talk" = "auto") {
  session.start(mode);
  await settle();
  sockets.at(-1)?.onopen?.();
  receive({ type: "ready" });
}

function noise(seconds: number, rms: number) {
  for (let frame = 0; frame < (seconds * SAMPLE_RATE) / FRAME; frame++) microphone.onmessage?.({ data: new Float32Array(FRAME).fill(rms) });
}

describe("voice session", () => {
  test("a new turn waits until the server has stopped the interrupted run", async () => {
    const stopped = Promise.withResolvers<void>();
    const { session, thread } = chat(() => stopped.promise);
    await listening(session, "push-to-talk");
    thread.reply("1", "First sentence. Second");
    await settle();
    session.setTalking(true);
    expect(thread.cancels).toBe(1);
    receive({ type: "speech-start", utterance: 1 });
    receive({ type: "final", utterance: 1, text: "Stop" });
    await settle();
    expect(thread.sent).toEqual([]);
    stopped.resolve();
    await settle();
    expect(thread.sent).toEqual(["Stop"]);
  });

  test("a turn is still sent when stopping the server run fails", async () => {
    const { session, thread } = chat(() => Promise.reject(new Error("offline")));
    await listening(session, "push-to-talk");
    thread.reply("1", "First sentence. Second");
    await settle();
    session.setTalking(true);
    receive({ type: "final", utterance: 1, text: "Stop" });
    await settle();
    expect(thread.sent).toEqual(["Stop"]);
  });

  test("a reply already running when voice starts is not spoken, the next one is", async () => {
    const { session, thread, spoken } = chat();
    thread.reply("1", "Old sentence. More");
    await listening(session);
    thread.reply("1", "Old sentence. More old text. And");
    thread.change({ isRunning: false });
    await settle();
    expect(spoken).toEqual([]);
    expect(session.getSnapshot().phase).toBe("listening");
    thread.reply("2", "New sentence. More");
    await settle();
    expect(spoken).toEqual(["New sentence."]);
    expect(session.getSnapshot().phase).toBe("speaking");
  });

  test("steady noise does not cancel a reply but speech over it does", async () => {
    const { session, thread } = chat();
    await listening(session);
    noise(10, 0.04);
    thread.reply("1", "First sentence. Second");
    await settle();
    noise(2, 0.04);
    expect(thread.cancels).toBe(0);
    noise(0.3, 0.3);
    expect(thread.cancels).toBe(1);
  });

  test("the start of a sentence does not make the next interruption deaf", async () => {
    const { session, thread } = chat();
    await listening(session);
    noise(0.4, 0.15);
    thread.reply("1", "First sentence. Second");
    await settle();
    noise(0.2, 0.001);
    noise(0.3, 0.08);
    expect(thread.cancels).toBe(1);
  });

  test("muting while holding Talk releases it", async () => {
    const { session } = chat();
    await listening(session, "push-to-talk");
    session.setTalking(true);
    session.setMuted(true);
    session.setMuted(false);
    expect(session.getSnapshot().talking).toBe(false);
    expect(sockets.at(-1)?.sent.filter((message) => Bun.deepEquals(message, { type: "end" }))).toHaveLength(1);
  });
});
