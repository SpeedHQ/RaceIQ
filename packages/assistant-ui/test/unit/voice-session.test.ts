import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import type { AssistantRuntime } from "@assistant-ui/react";
import { openCapture } from "@raceiq/voice-input";
import type { VoiceIo } from "../../ui/ai-chat/voice/voice-io";
import { VoiceSession } from "../../ui/ai-chat/voice/voice-session";
import { installVoiceDevices, type VoiceDevices } from "../support/voice-devices";

let devices: VoiceDevices;
const receive = (message: object) => devices.receive(message);
const noise = (seconds: number, rms: number) => devices.noise(seconds, rms);

beforeEach(() => { devices = installVoiceDevices(); });
afterEach(() => devices.restore());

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
  const playedOut = Promise.withResolvers<void>();
  const engine = { status: 200, reason: "executable-missing", started: Promise.resolve(), received: Promise.resolve(), stops: 0 };
  const io = {
    workletUrl: "",
    listenUrl: () => "",
    createPlayer: () => ({ unlock: async () => {}, stop() { engine.stops++; }, dispose() {}, play: () => ({ received: engine.received, started: engine.started, ended: playedOut.promise, cancel() {} }) }),
    synthesize: async (text: string) => { spoken.push(text); return engine.status === 200 ? new Response("wav") : Response.json({ reason: engine.reason }, { status: engine.status }); },
  } as unknown as VoiceIo;
  const session = new VoiceSession(io, thread as unknown as AssistantRuntime["thread"], () => [], cancelServerRun);
  return { session, thread, spoken, playedOut, engine };
}

async function settle() {
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
}

async function listening(session: VoiceSession, mode: "auto" | "push-to-talk" = "auto") {
  session.start(mode);
  await settle();
  devices.ready();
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

  async function replying() {
    const context = chat();
    await listening(context.session);
    context.thread.reply("1", "Brake later at turn three. You lose time on the exit. More");
    await settle();
    expect(context.session.getSnapshot().phase).toBe("speaking");
    return context;
  }

  test("quiet speech over a reply interrupts once words are recognised", async () => {
    const { thread } = await replying();
    noise(1, 0.02);
    expect(thread.cancels).toBe(0);
    receive({ type: "speech-start", utterance: 2 });
    receive({ type: "partial", utterance: 2, text: "Wait" });
    expect(thread.cancels).toBe(0);
    receive({ type: "partial", utterance: 2, text: "Wait what about" });
    expect(thread.cancels).toBe(1);
    receive({ type: "final", utterance: 2, text: "Wait, what about sector two?" });
    await settle();
    expect(thread.sent).toEqual(["Wait, what about sector two?"]);
    expect(thread.cancels).toBe(1);
  });

  test("a single quiet word interrupts when it ends", async () => {
    const { thread } = await replying();
    receive({ type: "speech-start", utterance: 2 });
    receive({ type: "final", utterance: 2, text: "Stop." });
    await settle();
    expect(thread.cancels).toBe(1);
    expect(thread.sent).toEqual(["Stop."]);
  });

  test("the reply heard through the speakers does not interrupt itself", async () => {
    const { session, thread } = await replying();
    receive({ type: "speech-start", utterance: 2 });
    receive({ type: "partial", utterance: 2, text: "break later at turn three" });
    receive({ type: "final", utterance: 2, text: "Break later at turn three, you lose time." });
    await settle();
    expect(thread.cancels).toBe(0);
    expect(thread.sent).toEqual([]);
    expect(session.getSnapshot().phase).toBe("speaking");
  });

  test("a radio callout heard by the microphone does not interrupt", async () => {
    const { session, thread } = await replying();
    session.setCallout(true);
    receive({ type: "speech-start", utterance: 2 });
    session.setCallout(false);
    receive({ type: "final", utterance: 2, text: "Yellow flag in sector one." });
    await settle();
    expect(thread.cancels).toBe(0);
    expect(thread.sent).toEqual([]);
  });

  test("quiet words begun over a reply are still sent when the reply ends first", async () => {
    const { session, thread, playedOut } = await replying();
    receive({ type: "speech-start", utterance: 2 });
    thread.change({ isRunning: false });
    playedOut.resolve();
    await settle();
    expect(session.getSnapshot().phase).toBe("listening");
    receive({ type: "final", utterance: 2, text: "What about sector two?" });
    await settle();
    expect(thread.sent).toEqual(["What about sector two?"]);
    expect(thread.cancels).toBe(0);
  });

  test("the waveform hears speech but stays flat for quiet, muted and unpressed input", async () => {
    const { session } = chat();
    await listening(session);
    const levels: { rms: number; speech: boolean }[] = [];
    const unsubscribe = session.subscribeInput((level) => levels.push(level));
    const heard = (rms: number) => { levels.length = 0; noise(0.1, rms); return { loud: levels.at(-1)!.rms > 0, speech: levels.at(-1)!.speech }; };
    expect(heard(0.2)).toEqual({ loud: true, speech: true });
    expect(heard(0.005)).toEqual({ loud: true, speech: false });
    session.setMuted(true);
    expect(heard(0.2)).toEqual({ loud: false, speech: false });
    session.stop();
    await listening(session, "push-to-talk");
    expect(heard(0.2)).toEqual({ loud: false, speech: false });
    session.setTalking(true);
    expect(heard(0.2)).toEqual({ loud: true, speech: true });
    unsubscribe();
    levels.length = 0;
    noise(0.1, 0.2);
    expect(levels).toEqual([]);
  });

  test("muting while holding Talk releases it", async () => {
    const { session } = chat();
    await listening(session, "push-to-talk");
    session.setTalking(true);
    session.setMuted(true);
    session.setMuted(false);
    expect(session.getSnapshot().talking).toBe(false);
    expect(devices.sockets.at(-1)?.sent.filter((message) => Bun.deepEquals(message, { type: "end" }))).toHaveLength(1);
  });

  const finished = { isRunning: false, messages: [{ id: "1", role: "assistant", content: [{ type: "text", text: "One. Two." }] }] };

  test("a finished reply plays again without voice mode and ends by itself", async () => {
    const { session, thread, spoken, playedOut } = chat();
    thread.change(finished);
    session.replay("1", ["One.", "Two."]);
    expect(session.getSnapshot()).toMatchObject({ replayId: "1", phase: "off" });
    await settle();
    expect(spoken).toEqual(["One.", "Two."]);
    playedOut.resolve();
    await settle();
    expect(session.getSnapshot().replayId).toBeNull();
    expect(devices.sockets).toHaveLength(0);
  });

  test("a replay ends when a new run starts or its message goes away", () => {
    for (const change of [{ isRunning: true }, { messages: [] }]) {
      const { session, thread } = chat();
      thread.change(finished);
      session.replay("1", ["One."]);
      thread.change(change);
      expect(session.getSnapshot().replayId).toBeNull();
      expect(thread.cancels).toBe(0);
    }
  });

  test("a replay in voice mode can be interrupted by speech and leaves the chat untouched", async () => {
    const { session, thread, spoken } = chat();
    await listening(session);
    thread.change(finished);
    session.replay("1", ["One.", "Two."]);
    await settle();
    expect(session.getSnapshot()).toMatchObject({ replayId: "1", phase: "speaking" });
    noise(0.5, 0.2);
    expect(session.getSnapshot()).toMatchObject({ replayId: null, phase: "listening" });
    session.replay("1", ["Again."]);
    await settle();
    expect(spoken.at(-1)).toBe("Again.");
    expect(thread.cancels).toBe(0);
  });

  test("starting voice mode ends a replay", async () => {
    const { session, thread } = chat();
    thread.change(finished);
    session.replay("1", ["One."]);
    await listening(session);
    expect(session.getSnapshot()).toMatchObject({ replayId: null, phase: "listening" });
  });

  test("a replay waits for a radio callout", async () => {
    const { session, thread, spoken } = chat();
    thread.change(finished);
    session.setCallout(true);
    session.replay("1", ["One."]);
    await settle();
    expect(spoken).toEqual([]);
    session.setCallout(false);
    await settle();
    expect(spoken).toEqual(["One."]);
  });

  test("audio is preparing until the first sentence is heard, and again after a callout", async () => {
    const { session, thread, engine } = chat();
    const first = Promise.withResolvers<void>();
    engine.started = first.promise;
    thread.change(finished);
    session.replay("1", ["One.", "Two."]);
    await settle();
    expect(session.getSnapshot()).toMatchObject({ replayId: "1", preparing: true });
    first.resolve();
    await settle();
    expect(session.getSnapshot()).toMatchObject({ replayId: "1", preparing: false });
    engine.started = new Promise(() => {});
    session.setCallout(true);
    expect(session.getSnapshot().preparing).toBe(false);
    session.setCallout(false);
    expect(session.getSnapshot().preparing).toBe(true);
    session.stopReplay();
    expect(session.getSnapshot()).toMatchObject({ replayId: null, preparing: false });
  });

  test("a spoken reply in voice mode is preparing only once it has text to speak", async () => {
    const { session, thread, engine } = chat();
    const first = Promise.withResolvers<void>();
    engine.started = first.promise;
    await listening(session);
    thread.reply("1", "");
    expect(session.getSnapshot()).toMatchObject({ phase: "thinking", preparing: false });
    thread.reply("1", "Brake later into turn one. Then");
    expect(session.getSnapshot()).toMatchObject({ phase: "thinking", preparing: true });
    first.resolve();
    await settle();
    expect(session.getSnapshot()).toMatchObject({ phase: "speaking", preparing: false });
  });

  test("a replay without the speech engine reports it until dismissed", async () => {
    const { session, thread, engine } = chat();
    engine.status = 503;
    thread.change(finished);
    session.replay("1", ["One."]);
    await settle();
    expect(session.getSnapshot()).toMatchObject({ replayId: null, preparing: false, notice: "tts-missing" });
    session.stop();
    expect(session.getSnapshot().notice).toBeNull();
  });

  test("a callout over a reply restarts the cut sentence", async () => {
    const { session, thread, spoken } = chat();
    thread.change(finished);
    session.replay("1", ["One.", "Two."]);
    await settle();
    expect(spoken).toEqual(["One.", "Two."]);
    session.setCallout(true);
    await settle();
    expect(spoken).toHaveLength(2);
    session.setCallout(false);
    await settle();
    expect(spoken).toEqual(["One.", "Two.", "One.", "Two."]);
  });

  test("starting voice elsewhere stops this one", async () => {
    const first = chat().session;
    const second = chat().session;
    await listening(first);
    await listening(second);
    expect(first.getSnapshot()).toMatchObject({ phase: "off", error: null });
    expect(second.getSnapshot().phase).toBe("listening");
    await listening(first);
    expect(second.getSnapshot().phase).toBe("off");
    expect(first.getSnapshot().phase).toBe("listening");
  });

  test("another feature opening the microphone stops voice, and is told when voice takes it back", async () => {
    const { session } = chat();
    await listening(session);
    const controller = new AbortController();
    let taken = 0;
    const open = () => openCapture({ workletUrl: "", signal: controller.signal, onFrame() {}, onEnded() {}, onTaken() { taken++; } });
    const closed = await open();
    expect(session.getSnapshot().phase).toBe("off");
    closed.close();
    await listening(session);
    expect(taken).toBe(0);
    await open();
    await listening(session);
    expect(taken).toBe(1);
    expect(session.getSnapshot().phase).toBe("listening");
  });

  test("changing mode while the microphone is still opening keeps voice on", async () => {
    const { session } = chat();
    session.start("auto");
    session.setMode("push-to-talk");
    await settle();
    devices.ready();
    expect(devices.sockets).toHaveLength(1);
    expect(session.getSnapshot()).toMatchObject({ phase: "listening", mode: "push-to-talk" });
  });

  test("a reply falls silent within 300 ms of the driver speaking over it", async () => {
    const { engine } = await replying();
    const before = engine.stops;
    let elapsedMs = 0;
    while (engine.stops === before && elapsedMs < 1000) {
      noise(0.02, 0.3);
      elapsedMs += 20;
    }
    expect(elapsedMs).toBeLessThanOrEqual(300);
  });

  test("speaking while he is still thinking drops that reply and sends the new question", async () => {
    const { session, thread, spoken } = chat();
    await listening(session);
    receive({ type: "speech-start", utterance: 1 });
    receive({ type: "final", utterance: 1, text: "Where do I lose time?" });
    await settle();
    thread.reply("1", "");
    expect(session.getSnapshot().phase).toBe("thinking");
    receive({ type: "speech-start", utterance: 2 });
    noise(0.3, 0.3);
    expect(thread.cancels).toBe(1);
    receive({ type: "final", utterance: 2, text: "Which gear in the slow corner?" });
    await settle();
    expect(thread.sent).toEqual(["Where do I lose time?", "Which gear in the slow corner?"]);
    thread.reply("2", "Third gear. More");
    await settle();
    expect(spoken).toEqual(["Third gear."]);
    expect(session.getSnapshot()).toMatchObject({ error: null, notice: null });
  });

  test("a speech engine that dies during a reply is reported, and voice keeps listening", async () => {
    vi.useFakeTimers();
    try {
      const { session, thread, spoken, engine } = chat();
      await listening(session);
      const broken = Promise.withResolvers<void>();
      engine.received = broken.promise;
      thread.reply("1", "Sentence one. Sentence two. Sentence three. More");
      await settle();
      expect(session.getSnapshot().phase).toBe("speaking");
      engine.status = 503;
      engine.reason = "crashed";
      broken.reject(new Error("stream broke"));
      await settle();
      vi.advanceTimersByTime(500);
      await settle();
      expect(session.getSnapshot().notice).toBe("tts-crashed");
      expect(spoken).toEqual(["Sentence one.", "Sentence one."]);
      thread.change({ isRunning: false });
      await settle();
      expect(session.getSnapshot()).toMatchObject({ phase: "listening", error: null, notice: "tts-crashed" });
    } finally {
      vi.useRealTimers();
    }
  });
});
