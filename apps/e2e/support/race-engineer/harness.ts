import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { delimiter, join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { EngineerConversationV1, EngineerToolArgs, EngineerToolData, EngineerToolName, EngineerToolResult } from "@raceiq/shared/racing/live/engineer-questions";
import { lastUserText, startFakeModel, toolResults, type FakeModel, type ModelCall, type Reply, type ToolCall } from "../fake-model";
import { startIsolatedServer, type IsolatedServer } from "../server/isolated-server";
import { type AudioPacket, recordAudio } from "./radio-audio";

/** One WebSocket message the page received, in order. */
interface RadioFrame {
  at: number;
  message: { type: string; [key: string]: unknown };
}

/** Records what the app tells this page about questions. */
function recordRadio(page: Page): RadioFrame[] {
  const frames: RadioFrame[] = [];
  page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => {
    if (typeof payload !== "string" || !payload.includes("race-engineer-conversation")) return;
    frames.push({ at: Date.now(), message: JSON.parse(payload) as RadioFrame["message"] });
  }));
  return frames;
}

export function conversations(frames: readonly RadioFrame[]): EngineerConversationV1[] {
  return frames.flatMap(({ message }) => message.type === "race-engineer-conversation" ? [message as unknown as EngineerConversationV1] : []);
}

async function freePort(): Promise<number> {
  const server = createServer();
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", listening.resolve);
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  const closed = Promise.withResolvers<void>();
  server.close(() => closed.resolve());
  await closed.promise;
  return port;
}

/** Puts the scripted speech engine where the app looks for one on the PATH. */
function installSpeechEngine(dir: string, log: string): void {
  mkdirSync(dir, { recursive: true });
  const script = resolve(import.meta.dirname, "speech-engine.ts");
  if (process.platform === "win32") writeFileSync(join(dir, "pocket-tts.cmd"), `@bun "${script}" "${log}" %*\r\n`);
  else writeFileSync(join(dir, "pocket-tts"), `#!/bin/sh\nexec bun "${script}" "${log}" "$@"\n`, { mode: 0o755 });
}

interface ModelScript {
  reply: (call: ModelCall) => Reply;
}

export class EngineerApp {
  readonly server: IsolatedServer;
  readonly model: FakeModel;
  /** What the scripted voice said, and at which pitch. */
  readonly speechLog: string;
  private readonly script: ModelScript;

  private constructor(server: IsolatedServer, model: FakeModel, script: ModelScript, speechLog: string) {
    this.speechLog = speechLog;
    this.server = server;
    this.model = model;
    this.script = script;
  }

  static async start(name: string, dir: string, env: Record<string, string> = {}): Promise<EngineerApp> {
    const bin = join(dir, "bin");
    const speechLog = join(dir, "speech.jsonl");
    installSpeechEngine(bin, speechLog);
    const server = await startIsolatedServer({
      name, port: await freePort(), udpPort: await freePort(), dataDir: join(dir, "test-data"), logPath: join(dir, "server.log"),
      // The seeded suite reads games on the main thread; questions must go through the live worker as they do for drivers.
      env: { RACEIQ_LIVE_WORKER: "1", RACEIQ_LIVE_ENGINEER_DIR: join(dir, "no-engine"), PATH: `${bin}${delimiter}${process.env.PATH}`, RACEIQ_VOICE_CHAT_MODEL_DIR: join(dir, "speech-models"), ...env },
    });
    const script: ModelScript = { reply: () => ({ text: "No question was scripted." }) };
    const model = await startFakeModel((_turn, call) => script.reply(call));
    const app = new EngineerApp(server, model, script, speechLog);
    await app.saveSettings({
      language: "en", aiProvider: "openai-compatible", aiModel: "analyst", chatProvider: "openai-compatible", chatModel: "chat", localEndpoint: model.url,
    });
    return app;
  }

  async saveSettings(settings: Record<string, unknown>): Promise<void> {
    const response = await fetch(`${this.server.url}/api/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(settings) });
    expect(response.ok, await response.text()).toBe(true);
  }

  /** How the model answers from now on. */
  reply(reply: ModelScript["reply"]): void {
    this.script.reply = reply;
  }

  async stop(): Promise<void> {
    await this.server.stop();
    await this.model.close();
  }
}

/** The dashboard with the radio dialog open at the question panel. */
export class AskPanel {
  readonly page: Page;
  readonly frames: RadioFrame[];
  readonly audio: AudioPacket[];
  private readonly app: Pick<EngineerApp, "server" | "reply">;
  private asked = 0;

  constructor(app: Pick<EngineerApp, "server" | "reply">, page: Page) {
    this.app = app;
    this.page = page;
    this.frames = recordRadio(page);
    this.audio = recordAudio(page);
  }

  get panel() { return this.page.getByRole("region", { name: "Ask the Race Engineer" }); }
  get question() { return this.panel.getByRole("textbox", { name: "Your question" }); }
  get status() { return this.panel.getByRole("status").first(); }
  get alert() { return this.panel.getByRole("alert"); }
  get answer() { return this.panel.locator("dd").nth(1); }

  async open(path = "/live"): Promise<void> {
    await this.page.goto(`${this.app.server.url}${path}`, { waitUntil: "domcontentloaded" });
    await this.page.getByRole("button", { name: "Radio", exact: true }).click();
    await expect(this.question).toBeEditable();
  }

  /** Leaves the radio and opens the settings tab for questions. */
  async openSettings(): Promise<void> {
    await this.page.keyboard.press("Escape");
    await this.page.getByRole("button", { name: "Settings", exact: true }).click();
    await this.page.getByRole("button", { name: "Race Engineer", exact: true }).click();
    await this.page.getByRole("tab", { name: "Questions" }).click();
  }

  async type(text: string): Promise<void> {
    await this.question.fill(text);
    await this.panel.getByRole("button", { name: "Ask", exact: true }).click();
  }

  /** Asks, lets the scripted model call these tools once, and returns what the app gave the model. */
  async askTools(text: string, toolCalls: readonly ToolCall[], answer: string): Promise<unknown[]> {
    let results: unknown[] = [];
    this.app.reply((call) => {
      if (lastUserText(call) !== text) return { errorStatus: 400 };
      const received = toolResults(call);
      if (received.length === 0) return { toolCalls };
      results = received;
      return { text: answer, chunkMs: 1 };
    });
    await this.type(text);
    await expect(this.answer).toHaveText(answer, { timeout: 15_000 });
    expect(results).toHaveLength(toolCalls.length);
    return results;
  }

  async askTool<Name extends EngineerToolName>(name: Name, args: Partial<EngineerToolArgs[Name]> = {}): Promise<EngineerToolResult<EngineerToolData[Name]>> {
    const number = ++this.asked;
    const [result] = await this.askTools(`Question ${number}: ${name}`, [{ name, args }], `Answer ${number}.`);
    return result as EngineerToolResult<EngineerToolData[Name]>;
  }
}

/** Lines the engineer has besides his answers, as spoken in English. */
export const CHECKING_LINES = ["Checking.", "Let me check.", "Stand by, checking now."];
export const TIMEOUT_LINE = "That took too long. Ask me again.";

/** Waits until the app has worked through everything it was sent. */
export async function caughtUp(panel: AskPanel, { lap, currentLapS }: { lap: number; currentLapS: number }): Promise<void> {
  await expect(async () => {
    const data = okData(await panel.askTool("get_session_data", { channels: ["timing.lap-number", "timing.current-lap"] }));
    expect(data.values.map(({ value }) => value)).toEqual([lap, expect.closeTo(currentLapS, 2)]);
  }).toPass({ timeout: 60_000, intervals: [250] });
}

/** The data of a tool result that must be there. */
export function okData<Data>(result: EngineerToolResult<Data>): Data {
  if (result.status !== "ok") throw new Error(`Expected data, got ${JSON.stringify(result)}`);
  return result.data;
}
