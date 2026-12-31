import { setTimeout as delay } from "node:timers/promises";
import type { ScreenRow, ScreenStandingsConfig, ScreenStandingsGame, ScreenStandingsRead, ScreenStandingsTestRequest } from "@raceiq/shared/telemetry/live/screen-standings";

const POLL_MS = 250;

export interface GameWindow { png: Buffer; rows: ScreenRow[] }

/** Stands in for the desktop app: it answers snapshot and test requests, and posts reads while the backend asks for them. */
export class FakeShell {
  readonly tested: ScreenStandingsTestRequest[] = [];
  config: ScreenStandingsConfig | null = null;
  reads = 0;
  private readonly api: string;
  private readonly windows: Record<ScreenStandingsGame, GameWindow>;
  private running = true;
  private failure: unknown = null;
  private readonly finished: Promise<void>;
  private answeredSnapshot: string | null = null;
  private answeredTest: string | null = null;

  private constructor(serverUrl: string, windows: Record<ScreenStandingsGame, GameWindow>) {
    this.api = `${serverUrl}/api/live/screen-standings`;
    this.windows = windows;
    this.finished = this.run().catch((error: unknown) => { this.failure = error; });
  }

  /** Returns once the backend has seen the desktop app. */
  static async start(serverUrl: string, windows: Record<ScreenStandingsGame, GameWindow>): Promise<FakeShell> {
    const shell = new FakeShell(serverUrl, windows);
    while (!shell.config && !shell.failure) await delay(20);
    if (shell.failure) throw shell.failure;
    return shell;
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.finished;
    if (this.failure) throw this.failure;
  }

  private async run(): Promise<void> {
    while (this.running) {
      const config = await (await this.request("GET", "/config")).json() as ScreenStandingsConfig;
      this.config = config;
      const { snapshot, test } = config;
      if (snapshot && snapshot.requestId !== this.answeredSnapshot) {
        await this.request("PUT", `/snapshot/${snapshot.requestId}`, "image/png", new Uint8Array(this.windows[snapshot.gameId].png));
        this.answeredSnapshot = snapshot.requestId;
      }
      if (test && test.testId !== this.answeredTest) {
        this.tested.push({ gameId: test.gameId, region: test.region });
        await this.request("PUT", `/tests/${test.testId}`, "application/json", JSON.stringify(this.read(test.gameId, 0)));
        this.answeredTest = test.testId;
      }
      if (config.capture && config.gameId) {
        await this.request("POST", "/reads", "application/json", JSON.stringify(this.read(config.gameId, this.reads)));
        this.reads++;
      }
      await delay(config.capture ? POLL_MS * 2 : POLL_MS);
    }
  }

  private read(gameId: ScreenStandingsGame, sequence: number): ScreenStandingsRead {
    return { version: 1, gameId, sequence, capturedAgoMs: 50, rows: this.windows[gameId].rows };
  }

  private async request(method: string, path: string, contentType?: string, body?: string | Uint8Array<ArrayBuffer>): Promise<Response> {
    const response = await fetch(`${this.api}${path}`, { method, headers: contentType ? { "Content-Type": contentType } : {}, body });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response;
  }
}
