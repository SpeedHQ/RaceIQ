import { afterAll, describe, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { VoiceChatModelStatus, VoiceChatServerMessage } from "@raceiq/shared/platform/voice-chat/protocol";
import { createListenSocketHandlers, type ListenSocket } from "../../server/listen-socket";
import { createSpeechModelService } from "../../server/model-installer";
import { SPEECH_MODEL_FILES, SPEECH_MODELS, SPEECH_RUNTIME_VERSION, speechRuntimeFor } from "../../server/models";
import { createRecognizer, type RecognitionWorker } from "../../server/recognizer";
import type { RecognitionCommand } from "../../server/recognition-protocol";
import { assertLoadable } from "../../server/speech-files";

const root = mkdtempSync(join(tmpdir(), "raceiq-voice-chat-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("speech model install", () => {
  for (const [name, respond] of [
    ["a dropped connection", () => new Response(new ReadableStream({ start: (c) => c.error(new Error("connection reset")) }))],
    ["a corrupt download", () => new Response("not the model")],
  ] as const) {
    test(`${name} stays missing, reports why, and can be retried`, async () => {
      let requests = 0;
      const models = createSpeechModelService({ root, language: () => "en", fetchImpl: async () => { requests++; return respond(); } });
      for (let attempt = 1; attempt <= 2; attempt++) {
        expect(models.install().state).toBe("installing");
        await models.settled();
        expect(models.status()).toMatchObject({ state: "missing", model: "parakeet-110m", error: expect.any(String) });
        expect(requests).toBe(attempt);
      }
      expect(models.installed()).toBeNull();
      expect(existsSync(join(root, "parakeet-110m"))).toBe(false);
      expect(readdirSync(root)).toEqual([]);
    });
  }

  test("non-English callouts need the multilingual model, never the English one", () => {
    const models = createSpeechModelService({ root, language: () => "fr" });
    expect(models.status()).toMatchObject({ language: "fr", model: "parakeet-0.6b-v3", state: "missing" });
  });
});

test("an install reports one rising progress through downloading and unpacking", async () => {
  const work = mkdtempSync(join(root, "progress-"));
  const pack = (name: string, folder: string, files: readonly string[]) => {
    mkdirSync(join(work, folder), { recursive: true });
    for (const file of files) writeFileSync(join(work, folder, file), crypto.getRandomValues(new Uint8Array(60_000)));
    expect(Bun.spawnSync(["tar", "-czf", join(work, name), "-C", work, folder]).exitCode).toBe(0);
    const bytes = readFileSync(join(work, name));
    return { bytes, asset: { name, bytes: bytes.length, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") } };
  };
  const runtime = pack("engine.tgz", "package", ["engine.node"]);
  const model = pack("model.tgz", "model", SPEECH_MODEL_FILES);
  const vad = pack("vad.tgz", "vad", ["vad"]);
  const directory = join(work, "installed");
  const seen: NonNullable<VoiceChatModelStatus["progress"]>[] = [];
  const models = createSpeechModelService({
    root: directory,
    language: () => "en",
    runtime: [{ package: "engine", sha256: runtime.asset.sha256, bytes: runtime.asset.bytes }],
    vad: vad.asset,
    models: { ...SPEECH_MODELS, "parakeet-110m": { ...SPEECH_MODELS["parakeet-110m"], ...model.asset, directory: "model" } },
    fetchImpl: async (url) => {
      seen.push(models.status().progress!);
      const { bytes } = String(url).includes("engine") ? runtime : String(url).includes("vad") ? vad : model;
      return new Response(new Uint8Array(bytes));
    },
  });
  expect(models.install().progress).toEqual({ stage: "downloading", percent: 0 });
  const watch = setInterval(() => { const { progress } = models.status(); if (progress) seen.push(progress); }, 0);
  await models.settled();
  clearInterval(watch);
  expect(models.status()).toMatchObject({ state: "installed", downloadBytes: 0 });
  const percents = seen.map((item) => item.percent);
  expect(percents).toEqual(percents.toSorted((a, b) => a - b));
  expect(seen.some((item) => item.stage === "unpacking" && item.percent > 50)).toBe(true);
});

test("a stalled download fails and can be retried", async () => {
  const directory = mkdtempSync(join(root, "stall-"));
  let requests = 0;
  const models = createSpeechModelService({
    root: directory,
    language: () => "en",
    stallTimeoutMs: 50,
    fetchImpl: async () => {
      requests++;
      return new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(8)) }));
    },
  });
  for (let attempt = 1; attempt <= 2; attempt++) {
    expect(models.install().state).toBe("installing");
    await models.settled();
    expect(models.status()).toMatchObject({ state: "missing", error: expect.stringContaining("stalled") });
    expect(requests).toBe(attempt);
  }
});

describe("damaged speech files", () => {
  const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");
  const runtimeName = `runtime/${SPEECH_RUNTIME_VERSION}-${process.platform}-${process.arch}`;

  function install() {
    const directory = mkdtempSync(join(root, "repair-"));
    for (const [folder, names] of [["parakeet-110m", SPEECH_MODEL_FILES], [runtimeName, ["addon.node"]]] as const) {
      mkdirSync(join(directory, folder), { recursive: true });
      for (const name of names) writeFileSync(join(directory, folder, name), name);
      writeFileSync(join(directory, folder, "manifest.json"), JSON.stringify(Object.fromEntries(names.map((name) => [name, { bytes: name.length, sha256: sha256(name) }]))));
    }
    writeFileSync(join(directory, "silero_vad.onnx"), "vad");
    const models = createSpeechModelService({ root: directory, language: () => "en", vad: { name: "silero_vad.onnx", bytes: 3, sha256: sha256("vad") } });
    return { directory, models };
  }

  for (const file of ["parakeet-110m/encoder.int8.onnx", `${runtimeName}/addon.node`, "silero_vad.onnx"]) {
    test(`a same-size corruption of ${file} removes only that file`, async () => {
      const { directory, models } = install();
      const size = statSync(join(directory, file)).size;
      writeFileSync(join(directory, file), "x".repeat(size));
      expect(models.status().state).toBe("installed");
      await models.repair();
      expect(models.status()).toMatchObject({ state: "missing", error: expect.stringContaining("damaged") });
      expect(existsSync(join(directory, file))).toBe(false);
      expect(existsSync(join(directory, "parakeet-110m/tokens.txt"))).toBe(true);
    });
  }

  test("damaged files are rejected before they reach the engine", () => {
    const { directory } = install();
    const paths = { directory: join(directory, "parakeet-110m"), vad: join(directory, "silero_vad.onnx"), runtime: join(directory, runtimeName) };
    expect(() => assertLoadable(paths, sha256("vad"))).not.toThrow();
    writeFileSync(join(paths.directory, "tokens.txt"), "x".repeat("tokens.txt".length));
    expect(() => assertLoadable(paths, sha256("vad"))).toThrow("tokens.txt");
  });

  test("a failure with intact files removes nothing", async () => {
    const { models } = install();
    await models.repair();
    expect(models.status().state).toBe("installed");
    expect(models.installed()).not.toBeNull();
  });
});

describe("audio pacing", () => {
  const start = JSON.stringify({ type: "start", mode: "auto", keyTerms: [] });
  function connect() {
    let clock = 0;
    const worker: RecognitionWorker = { postMessage() {}, terminate() {}, onmessage: null, onerror: null };
    const recognizer = createRecognizer({ spawn: () => worker });
    const handlers = createListenSocketHandlers(recognizer, { installed: () => ({ directory: "m", vad: "v", runtime: "r" }) } as never, () => clock);
    const client = socket();
    handlers.open(client.value);
    handlers.message(client.value, start);
    return {
      client,
      recognizer,
      send: (seconds: number) => handlers.message(client.value, new Uint8Array(seconds * 32_000)),
      ready: () => worker.onmessage!({ data: { type: "message", id: 1, message: { type: "ready" } } } as never),
      advance: (seconds: number) => { clock += seconds * 1000; },
    };
  }

  test("audio before ready is refused", () => {
    const { client, send, recognizer } = connect();
    send(0.02);
    expect(client.closed()).toBe(true);
    recognizer.dispose();
  });

  test("bursts after a stall are accepted, a flood is cut off", () => {
    const { client, send, ready, advance, recognizer } = connect();
    ready();
    send(10);
    for (let turn = 0; turn < 60; turn++) {
      advance(1);
      send(1);
    }
    advance(15);
    for (let chunk = 0; chunk < 15; chunk++) send(1);
    expect(client.closed()).toBe(false);
    for (let chunk = 0; chunk < 400 && !client.closed(); chunk++) send(1);
    expect(client.closed()).toBe(true);
    recognizer.dispose();
  });
});

test("a runtime left by an earlier app version is downloaded again", () => {
  const stale = mkdtempSync(join(root, "stale-"));
  for (const file of ["silero_vad.onnx", ...SPEECH_MODEL_FILES.map((name) => join("parakeet-110m", name)), join("runtime", `1.0.0-${process.platform}-${process.arch}`, "load.js")]) {
    mkdirSync(dirname(join(stale, file)), { recursive: true });
    writeFileSync(join(stale, file), "");
  }
  writeFileSync(join(stale, "parakeet-110m", "manifest.json"), JSON.stringify(Object.fromEntries(SPEECH_MODEL_FILES.map((name) => [name, { bytes: 0, sha256: "" }]))));
  const models = createSpeechModelService({ root: stale, language: () => "en", vad: { name: "silero_vad.onnx", bytes: 0, sha256: "" } });
  const runtimeBytes = speechRuntimeFor()!.reduce((total, item) => total + item.bytes, 0);
  expect(models.status()).toMatchObject({ state: "missing", downloadBytes: runtimeBytes });
  expect(models.installed()).toBeNull();
});

function socket() {
  const messages: VoiceChatServerMessage[] = [];
  let closed = false;
  const value: ListenSocket = { send: (data) => messages.push(JSON.parse(data)), close: () => { closed = true; } };
  return { value, messages, closed: () => closed };
}

describe("listen socket", () => {
  const commands: RecognitionCommand[] = [];
  const worker: RecognitionWorker = { postMessage: (command) => commands.push(command), terminate() {}, onmessage: null, onerror: null };
  const recognizer = createRecognizer({ spawn: () => worker });
  const installed = { directory: "model", vad: "vad", runtime: "runtime" };
  let model: typeof installed | null = installed;
  const handlers = createListenSocketHandlers(recognizer, { installed: () => model } as never);
  const start = JSON.stringify({ type: "start", mode: "auto", keyTerms: [] });
  afterAll(() => recognizer.dispose());

  test("a second session is refused and a disconnect frees the slot", () => {
    const first = socket();
    handlers.open(first.value);
    handlers.message(first.value, start);
    const second = socket();
    handlers.open(second.value);
    expect(second.messages).toEqual([{ type: "error", code: "busy" }]);
    expect(second.closed()).toBe(true);
    handlers.close(second.value);
    handlers.close(first.value);
    expect(commands.at(-1)?.type).toBe("stop");
    const third = socket();
    handlers.open(third.value);
    expect(third.messages).toEqual([]);
    handlers.close(third.value);
  });

  test("a missing model is reported before close", () => {
    model = null;
    const client = socket();
    handlers.open(client.value);
    handlers.message(client.value, start);
    expect(client.messages).toEqual([{ type: "error", code: "model-missing" }]);
    expect(client.closed()).toBe(true);
    model = installed;
  });

  test("an engine crash is reported and frees the slot", async () => {
    const client = socket();
    handlers.open(client.value);
    handlers.message(client.value, start);
    worker.onerror?.({ message: "boom", preventDefault() {} } as ErrorEvent);
    await Bun.sleep(0);
    expect(client.messages).toEqual([{ type: "error", code: "engine-failed" }]);
    expect(client.closed()).toBe(true);
  });
});

test("a race engineer socket asks in the context it was opened in and follows the talk key", () => {
  const worker: RecognitionWorker = { postMessage() {}, terminate() {}, onmessage: null, onerror: null };
  let session = 0;
  worker.postMessage = (command) => { if (command.type === "start") session = command.id; };
  const recognizer = createRecognizer({ spawn: () => worker });
  const access = new AsyncLocalStorage<string>();
  const heard: unknown[] = [];
  const listening: boolean[] = [];
  let wakes = 0;
  const talkKey = new Set<(held: boolean) => void>();
  let clock = 0;
  const handlers = createListenSocketHandlers(recognizer, { installed: () => ({ directory: "m", vad: "v", runtime: "r" }) } as never, () => clock, {
    heard: (speech) => heard.push({ ...speech, access: access.getStore() }),
    subscribeTalkKey: (listener) => { talkKey.add(listener); return () => { talkKey.delete(listener); }; },
    listening: (active) => listening.push(active),
    wake: () => { wakes += 1; },
  });
  const deliver = (message: VoiceChatServerMessage) => worker.onmessage?.({ data: { type: "message", id: session, message } } as never);
  const speak = () => {
    deliver({ type: "speech-start", utterance: 1 });
    clock += 700;
    deliver({ type: "final", utterance: 1, text: "gap ahead" });
  };

  const engineer = socket();
  access.run("local", () => handlers.open(engineer.value));
  handlers.message(engineer.value, JSON.stringify({ type: "start", mode: "push-to-talk", keyTerms: [], purpose: "race-engineer" }));
  speak();
  expect(heard).toEqual([{ text: "gap ahead", startedAgoMs: 700, mode: "push-to-talk", access: "local" }]);
  for (const listener of talkKey) listener(true);
  expect(engineer.messages.at(-1)).toEqual({ type: "talk", held: true });
  handlers.close(engineer.value);
  expect(talkKey.size).toBe(0);
  expect(listening).toEqual([true, false]);
  expect(wakes).toBe(0);

  const handsFree = socket();
  handlers.open(handsFree.value);
  handlers.message(handsFree.value, JSON.stringify({ type: "start", mode: "auto", keyTerms: [], purpose: "race-engineer" }));
  for (const held of [true, false]) for (const listener of talkKey) listener(held);
  expect(wakes).toBe(1);
  handlers.close(handsFree.value);

  const chat = socket();
  handlers.open(chat.value);
  handlers.message(chat.value, JSON.stringify({ type: "start", mode: "push-to-talk", keyTerms: [] }));
  speak();
  expect(heard).toHaveLength(1);
  expect(talkKey.size).toBe(0);
  handlers.close(chat.value);
  recognizer.dispose();
});

test("voice the driver starts takes recognition from the Race Engineer, which gets it back afterwards", () => {
  const recognizer = createRecognizer({ spawn: () => ({ postMessage() {}, terminate() {}, onmessage: null, onerror: null }) });
  const listening: boolean[] = [];
  const handlers = createListenSocketHandlers(recognizer, { installed: () => ({ directory: "m", vad: "v", runtime: "r" }) } as never, () => 0, {
    heard() {}, subscribeTalkKey: () => () => {}, listening: (active) => listening.push(active), wake() {},
  });
  const listen = (purpose?: "race-engineer") => {
    const client = socket();
    handlers.open(client.value);
    if (!client.closed()) handlers.message(client.value, JSON.stringify({ type: "start", mode: "auto", keyTerms: [], purpose }));
    return client;
  };
  const busy = [{ type: "error", code: "busy" }];

  const engineer = listen("race-engineer");
  expect(listen("race-engineer").messages).toEqual(busy as never);
  expect(engineer.closed()).toBe(false);

  const chat = listen();
  expect(engineer.messages).toEqual(busy as never);
  expect(engineer.closed()).toBe(true);
  expect(chat.messages).toEqual([]);
  expect(listening).toEqual([true, false]);
  expect(listen("race-engineer").messages).toEqual(busy as never);
  expect(listen().messages).toEqual(busy as never);

  handlers.close(chat.value);
  expect(listen("race-engineer").messages).toEqual([]);
  expect(listening).toEqual([true, false, true]);
  recognizer.dispose();
});

test("a question cut off by a new mode is never asked, and the next one is asked in the new mode", () => {
  let session = 0;
  const worker: RecognitionWorker = { postMessage: (command) => { if (command.type === "start") session = command.id; }, terminate() {}, onmessage: null, onerror: null };
  const recognizer = createRecognizer({ spawn: () => worker });
  const heard: [text: string, mode: string][] = [];
  const handlers = createListenSocketHandlers(recognizer, { installed: () => ({ directory: "m", vad: "v", runtime: "r" }) } as never, () => 0, {
    heard: ({ text, mode }) => heard.push([text, mode]),
    subscribeTalkKey: () => () => {},
    listening() {},
    wake() {},
  });
  const deliver = (id: number, message: VoiceChatServerMessage) => worker.onmessage?.({ data: { type: "message", id, message } } as never);
  const listen = (mode: string) => {
    const client = socket();
    handlers.open(client.value);
    handlers.message(client.value, JSON.stringify({ type: "start", mode, keyTerms: [], purpose: "race-engineer" }));
    return { client, id: session };
  };

  const handsFree = listen("auto");
  deliver(handsFree.id, { type: "speech-start", utterance: 1 });
  deliver(handsFree.id, { type: "partial", utterance: 1, text: "which gear" });
  handlers.close(handsFree.client.value);
  const pushToTalk = listen("push-to-talk");
  deliver(handsFree.id, { type: "final", utterance: 1, text: "which gear should I use" });
  expect(heard).toEqual([]);
  deliver(pushToTalk.id, { type: "final", utterance: 1, text: "how is my pace" });
  expect(heard).toEqual([["how is my pace", "push-to-talk"]]);
  handlers.close(pushToTalk.client.value);
  recognizer.dispose();
});

test("listening with an installed model downloads nothing and hands recognition the files on this computer", async () => {
  const directory = mkdtempSync(join(root, "offline-"));
  const complete = (folder: string, names: string[]) => {
    mkdirSync(join(directory, folder), { recursive: true });
    for (const name of names) writeFileSync(join(directory, folder, name), "");
    writeFileSync(join(directory, folder, "manifest.json"), JSON.stringify(Object.fromEntries(names.map((name) => [name, { bytes: 0, sha256: "" }]))));
  };
  complete("parakeet-110m", SPEECH_MODEL_FILES);
  complete(`runtime/${SPEECH_RUNTIME_VERSION}-${process.platform}-${process.arch}`, ["load.js"]);
  writeFileSync(join(directory, "silero_vad.onnx"), "");
  let requests = 0;
  const models = createSpeechModelService({
    root: directory, language: () => "en", vad: { name: "silero_vad.onnx", bytes: 0, sha256: "" },
    fetchImpl: async () => { requests++; return new Response(null, { status: 502 }); },
  });
  const commands: RecognitionCommand[] = [];
  const recognizer = createRecognizer({ spawn: () => ({ postMessage: (command) => commands.push(command), terminate() {}, onmessage: null, onerror: null }) });
  const handlers = createListenSocketHandlers(recognizer, models);
  const client = socket();
  handlers.open(client.value);
  handlers.message(client.value, JSON.stringify({ type: "start", mode: "auto", keyTerms: [] }));
  expect(commands).toMatchObject([{ type: "start", model: { directory: join(directory, "parakeet-110m"), vad: join(directory, "silero_vad.onnx") } }]);
  handlers.close(client.value);
  recognizer.dispose();
  models.install();
  await models.settled();
  expect(requests).toBe(0);
});

test("recognition works on its own thread, so the server keeps handling telemetry meanwhile", async () => {
  const directory = mkdtempSync(join(root, "busy-"));
  const vad = join(directory, "silero_vad.onnx");
  // Checking this file keeps the recognition thread busy; its wrong contents then end the session.
  writeFileSync(vad, "");
  truncateSync(vad, 256 * 1024 * 1024);
  for (const folder of ["model", "runtime"]) {
    mkdirSync(join(directory, folder));
    writeFileSync(join(directory, folder, "manifest.json"), "{}");
  }
  const recognizer = createRecognizer();
  const failed = Promise.withResolvers<VoiceChatServerMessage>();
  const session = recognizer.open(failed.resolve)!;
  let handled = 0;
  const telemetry = setInterval(() => { handled++; }, 1);
  session.start({ model: { directory: join(directory, "model"), vad, runtime: join(directory, "runtime") }, mode: "auto", keyTerms: [] });
  expect(await failed.promise).toEqual({ type: "error", code: "engine-failed" });
  clearInterval(telemetry);
  expect(handled).toBeGreaterThan(2);
  recognizer.dispose();
});
