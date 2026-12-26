import { afterEach, beforeEach, expect, test } from "bun:test";
import { EngineerMic } from "../../../ui/radio/engineer-mic";

const FRAME = 1024;
const saved = new Map<string, PropertyDescriptor | undefined>();
const define = (name: string, value: unknown) => {
  if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
};

const sockets: FakeSocket[] = [];
let microphone: { onmessage: ((event: { data: Float32Array }) => void) | null };
let track: { stopped: boolean; onended: (() => void) | null };
let microphoneFailure: Error | null = null;
let mics: EngineerMic[] = [];

class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() { sockets.push(this); }
  send(data: unknown) { this.sent.push(typeof data === "string" ? JSON.parse(data) : data); }
  close() { this.readyState = 3; this.onclose?.(); }
}

beforeEach(() => {
  microphoneFailure = null;
  define("window", { isSecureContext: true });
  define("navigator", { mediaDevices: { getUserMedia: async () => {
    if (microphoneFailure) throw microphoneFailure;
    const current: NonNullable<typeof track> = { stopped: false, onended: null };
    track = current;
    const opened = Object.assign(current, { stop: () => { current.stopped = true; } });
    return { getTracks: () => [opened], getAudioTracks: () => [opened] };
  } } });
  define("AudioContext", class {
    sampleRate = 48_000;
    state = "running";
    destination = {};
    audioWorklet = { addModule: async () => {} };
    resume = async () => {};
    close = async () => {};
    createMediaStreamSource = () => ({ connect() {} });
  });
  define("AudioWorkletNode", class {
    port = { onmessage: null };
    constructor() { microphone = this.port; }
    connect() {}
  });
  define("WebSocket", FakeSocket);
});

afterEach(() => {
  for (const mic of mics) mic.stop();
  mics = [];
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  saved.clear();
  sockets.length = 0;
});

async function settle() {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}
const receive = (message: object) => sockets.at(-1)!.onmessage?.({ data: JSON.stringify(message) });
const speak = () => { for (let frame = 0; frame < 4; frame += 1) microphone.onmessage?.({ data: new Float32Array(FRAME).fill(0.2) }); };
const audioSent = () => sockets.at(-1)!.sent.filter((entry) => entry instanceof Int16Array).length;

async function listening(mode: "auto" | "push-to-talk") {
  const mic = new EngineerMic({ listenUrl: () => "", workletUrl: "" });
  mics.push(mic);
  mic.setMode(mode);
  mic.start();
  await settle();
  sockets.at(-1)!.onopen?.();
  receive({ type: "ready" });
  return mic;
}

test("hands-free marks the socket for the Race Engineer and sends audio while voice is on", async () => {
  const mic = await listening("auto");
  expect(sockets[0]!.sent[0]).toMatchObject({ type: "start", mode: "auto", purpose: "race-engineer" });
  speak();
  expect(audioSent()).toBeGreaterThan(0);
  receive({ type: "partial", utterance: 1, text: "how far" });
  expect(mic.getSnapshot().partial).toBe("how far");
  receive({ type: "final", utterance: 1, text: "how far ahead" });
  expect(mic.getSnapshot().partial).toBe("");
});

test("the server's talk key holds and releases exactly like the button", async () => {
  const mic = await listening("push-to-talk");
  speak();
  expect(audioSent()).toBe(0);
  receive({ type: "talk", held: true });
  expect(mic.getSnapshot().talking).toBe(true);
  speak();
  const sent = audioSent();
  expect(sent).toBeGreaterThan(0);
  receive({ type: "talk", held: false });
  expect(sockets[0]!.sent.at(-1)).toEqual({ type: "end" });
  speak();
  expect(audioSent()).toBe(sent);
});

test("a second microphone is refused with the server's reason and this one is released", async () => {
  const mic = await listening("auto");
  receive({ type: "error", code: "busy" });
  expect(mic.getSnapshot()).toMatchObject({ phase: "off", error: "busy" });
  expect(track.stopped).toBe(true);
});

test("a refused, unplugged or disconnected microphone is reported", async () => {
  microphoneFailure = new DOMException("no", "NotAllowedError");
  const refused = new EngineerMic({ listenUrl: () => "", workletUrl: "" });
  refused.start();
  await settle();
  expect(refused.getSnapshot()).toMatchObject({ phase: "off", error: "denied" });

  microphoneFailure = null;
  const unplugged = await listening("auto");
  track.onended?.();
  expect(unplugged.getSnapshot().error).toBe("mic-lost");

  const disconnected = await listening("auto");
  sockets.at(-1)!.close();
  expect(disconnected.getSnapshot().error).toBe("connection");
});

test("stopping releases the microphone without an error, even while it is still opening", async () => {
  const mic = await listening("auto");
  mic.stop();
  expect(track.stopped).toBe(true);
  expect(mic.getSnapshot()).toMatchObject({ phase: "off", error: null });
  mic.start();
  mic.stop();
  await settle();
  expect(track.stopped).toBe(true);
  expect(sockets).toHaveLength(1);
});

test("a new mode reconnects a running microphone", async () => {
  const mic = await listening("auto");
  mic.setMode("push-to-talk");
  await settle();
  sockets.at(-1)!.onopen?.();
  expect(sockets).toHaveLength(2);
  expect(sockets[1]!.sent[0]).toMatchObject({ mode: "push-to-talk" });
});
