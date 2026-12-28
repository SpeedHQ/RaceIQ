import { afterEach, beforeEach, expect, test } from "bun:test";
import { EngineerMic } from "../../../ui/radio/engineer-mic";
import { type FakeMicrophone, installFakeMicrophone } from "../../support/fake-microphone";

let microphone: FakeMicrophone;
let mics: EngineerMic[] = [];

beforeEach(() => { microphone = installFakeMicrophone(); });

afterEach(() => {
  for (const mic of mics) mic.stop();
  mics = [];
  microphone.restore();
});

async function settle() {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}
const receive = (message: object) => microphone.receive(message);
const speak = () => microphone.speak();
const audioSent = () => microphone.audioSent();

async function listening(mode: "auto" | "push-to-talk") {
  const mic = new EngineerMic({ listenUrl: () => "", workletUrl: "" });
  mics.push(mic);
  mic.setMode(mode);
  mic.start();
  await settle();
  microphone.ready();
  return mic;
}

test("hands-free marks the socket for the Race Engineer and sends audio while voice is on", async () => {
  const mic = await listening("auto");
  expect(microphone.sockets[0]!.sent[0]).toMatchObject({ type: "start", mode: "auto", purpose: "race-engineer" });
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
  expect(microphone.sockets[0]!.sent.at(-1)).toEqual({ type: "end" });
  speak();
  expect(audioSent()).toBe(sent);
});

test("a second microphone is refused with the server's reason and this one is released", async () => {
  const mic = await listening("auto");
  receive({ type: "error", code: "busy" });
  expect(mic.getSnapshot()).toMatchObject({ phase: "off", error: "busy" });
  expect(microphone.tracks.at(-1)!.stopped).toBe(true);
});

test("a refused, unplugged or disconnected microphone is reported", async () => {
  microphone.settings.failure = new DOMException("no", "NotAllowedError");
  const refused = new EngineerMic({ listenUrl: () => "", workletUrl: "" });
  refused.start();
  await settle();
  expect(refused.getSnapshot()).toMatchObject({ phase: "off", error: "denied" });

  microphone.settings.failure = null;
  const unplugged = await listening("auto");
  microphone.tracks.at(-1)!.onended?.();
  expect(unplugged.getSnapshot().error).toBe("mic-lost");

  const disconnected = await listening("auto");
  microphone.sockets.at(-1)!.close();
  expect(disconnected.getSnapshot().error).toBe("connection");
});

test("stopping releases the microphone without an error, even while it is still opening", async () => {
  const mic = await listening("auto");
  mic.stop();
  expect(microphone.tracks.at(-1)!.stopped).toBe(true);
  expect(mic.getSnapshot()).toMatchObject({ phase: "off", error: null });
  mic.start();
  mic.stop();
  await settle();
  expect(microphone.tracks.at(-1)!.stopped).toBe(true);
  expect(microphone.sockets).toHaveLength(1);
});

test("a new mode reconnects a running microphone", async () => {
  const mic = await listening("auto");
  mic.setMode("push-to-talk");
  await settle();
  microphone.sockets.at(-1)!.onopen?.();
  expect(microphone.sockets).toHaveLength(2);
  expect(microphone.sockets[1]!.sent[0]).toMatchObject({ mode: "push-to-talk" });
});
