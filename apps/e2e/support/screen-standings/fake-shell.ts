import { setTimeout as delay } from "node:timers/promises";
import type { NormalizedRect, ScreenRow, ScreenStandingsConfig, ScreenStandingsEditReport, ScreenStandingsGame, ScreenStandingsRead } from "@raceiq/shared/telemetry/live/screen-standings";

const POLL_MS = 250;

/** Stands in for the desktop app: it answers edits of the board area, and posts reads while the backend asks for them. */
export class FakeShell {
  config: ScreenStandingsConfig | null = null;
  reads = 0;
  hasGameWindow = false;
  /** The edit whose box is shown over the game. */
  openEditId: string | null = null;
  private readonly api: string;
  private readonly boards: Record<ScreenStandingsGame, ScreenRow[]>;
  private running = true;
  private failure: unknown = null;
  private readonly finished: Promise<void>;
  private answeredEditId: string | null = null;

  private constructor(serverUrl: string, boards: Record<ScreenStandingsGame, ScreenRow[]>) {
    this.api = `${serverUrl}/api/live/screen-standings`;
    this.boards = boards;
    this.finished = this.run().catch((error: unknown) => { this.failure = error; });
  }

  /** Returns once the backend has seen the desktop app. */
  static async start(serverUrl: string, boards: Record<ScreenStandingsGame, ScreenRow[]>): Promise<FakeShell> {
    const shell = new FakeShell(serverUrl, boards);
    while (!shell.config && !shell.failure) await delay(20);
    if (shell.failure) throw shell.failure;
    return shell;
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.finished;
    if (this.failure) throw this.failure;
  }

  /** The driver selects Save beside the box. */
  async save(region: NormalizedRect): Promise<void> {
    if (!this.openEditId) throw new Error("No box is open");
    await this.report(this.openEditId, { state: "saved", region });
    this.openEditId = null;
  }

  private async run(): Promise<void> {
    while (this.running) {
      const config = await (await this.request("GET", "/config")).json() as ScreenStandingsConfig;
      this.config = config;
      await this.followEdit(config.edit?.editId ?? null);
      if (config.capture && config.gameId) {
        const read: ScreenStandingsRead = { version: 1, gameId: config.gameId, sequence: this.reads, capturedAgoMs: 50, rows: this.boards[config.gameId], lapCount: null, tire: null };
        await this.request("POST", "/reads", read);
        this.reads++;
      }
      await delay(config.capture ? POLL_MS * 2 : POLL_MS);
    }
  }

  private async followEdit(editId: string | null): Promise<void> {
    if (editId !== this.openEditId) this.openEditId = null;
    if (editId === null || editId === this.answeredEditId) return;
    this.answeredEditId = editId;
    await this.report(editId, this.hasGameWindow ? { state: "open" } : { state: "failed", problem: "window-not-found" });
    if (this.hasGameWindow) this.openEditId = editId;
  }

  private async report(editId: string, report: ScreenStandingsEditReport): Promise<void> {
    await this.request("PUT", `/edit/${editId}`, report);
  }

  private async request(method: string, path: string, body?: object): Promise<Response> {
    const response = await fetch(`${this.api}${path}`, body ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { method });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response;
  }
}
