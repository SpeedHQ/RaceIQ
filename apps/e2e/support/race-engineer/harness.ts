import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { availablePorts } from "@raceiq/e2e-support/server/available-ports";
import { startFakeModel, type FakeModel, type ModelCall, type Reply } from "../fake-model";
import { startIsolatedServer, type IsolatedServer } from "../server/isolated-server";

interface ModelScript {
  reply: (call: ModelCall) => Reply;
}

export class EngineerApp {
  readonly server: IsolatedServer;
  readonly model: FakeModel;
  private readonly script: ModelScript;

  private constructor(server: IsolatedServer, model: FakeModel, script: ModelScript) {
    this.server = server;
    this.model = model;
    this.script = script;
  }

  static async start(name: string, dir: string): Promise<EngineerApp> {
    const [port, udpPort] = await availablePorts("tcp", "udp");
    const server = await startIsolatedServer({
      name, port, udpPort, dataDir: join(dir, "test-data"), logPath: join(dir, "server.log"),
      // The seeded suite reads games on the main thread; questions must go through the live worker as they do for drivers.
      env: { RACEIQ_LIVE_WORKER: "1", RACEIQ_LIVE_ENGINEER_DIR: join(dir, "no-engine"), RACEIQ_VOICE_CHAT_MODEL_DIR: join(dir, "speech-models") },
    });
    const script: ModelScript = { reply: () => ({ text: "No question was scripted." }) };
    const model = await startFakeModel((_turn, call) => script.reply(call));
    const app = new EngineerApp(server, model, script);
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
  private readonly app: EngineerApp;

  constructor(app: EngineerApp, page: Page) {
    this.app = app;
    this.page = page;
  }

  get panel() { return this.page.getByRole("region", { name: "Ask the Race Engineer" }); }
  get question() { return this.panel.getByRole("textbox", { name: "Your question" }); }
  get status() { return this.panel.getByRole("status").first(); }
  get answer() { return this.panel.locator("dd").nth(1); }

  async open(path = "/live"): Promise<void> {
    await this.page.goto(`${this.app.server.url}${path}`, { waitUntil: "domcontentloaded" });
    await this.page.getByRole("button", { name: "Radio", exact: true }).click();
    await expect(this.question).toBeEditable();
  }

  async type(text: string): Promise<void> {
    await this.question.fill(text);
    await this.panel.getByRole("button", { name: "Ask", exact: true }).click();
  }
}
