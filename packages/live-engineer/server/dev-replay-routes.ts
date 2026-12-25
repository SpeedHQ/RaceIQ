import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { runLiveEngineerSessionReplay, type LiveEngineerSessionReplayInput } from "@raceiq/live-engineer-core/live-engineer-replay";
import { ENGINEER_REPLAY_PRESETS } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";

export interface LiveEngineerReplaySources {
  readRecording(gameId: GameId, path: string): { packets: readonly TelemetryPacket[] };
  /** Loads a persisted session; throws `LiveEngineerReplaySourceError` for missing or unreplayable sessions. */
  loadSession(gameId: GameId, sessionId: number): Promise<Omit<LiveEngineerSessionReplayInput, "scenario" | "compactTimeline">>;
  trackCorridor?(gameId: GameId, trackId: string | undefined): LiveEngineerSessionReplayInput["trackCorridor"];
}

const Query = z.object({ gameId: GameIdSchema, sessionId: z.coerce.number().int().positive().optional(), scenario: z.enum(["fuel-warning-escalation", "critical-fuel-pit-sequence", "sufficient-fuel-control", "scheduled-pit-sequence", "f1-opponent-lap-pace", "recorded-multi-lap"]).optional() });
async function replaySource(sources: LiveEngineerReplaySources, { gameId, sessionId, scenario }: z.infer<typeof Query>): Promise<LiveEngineerSessionReplayInput> {
  const selector = scenario === "sufficient-fuel-control" ? "critical-fuel-pit-sequence" : scenario;
  const preset = ENGINEER_REPLAY_PRESETS.find(item => item.recordingGameId === gameId && item.backendScenario === selector);
  if (preset) {
    const path = resolve(process.env.RACEIQ_APP_ROOT ?? process.cwd(), preset.recordingBin);
    if (!existsSync(path)) throw new LiveEngineerReplaySourceError(`Recording not found: ${preset.recordingBin}. Run: bun run fixtures:pull && bun run fixtures:raw`, 404);
    const { packets } = sources.readRecording(gameId, path);
    if (!packets.length) throw new LiveEngineerReplaySourceError(`No replayable packets: ${preset.recordingBin}`, 422);
    const compactTimeline = scenario === "recorded-multi-lap" || scenario === "f1-opponent-lap-pace";
    return { session: { id: 0, gameId, trackId: packets[0]?.trackId, carId: packets[0]?.carId }, packets, laps: [], compactTimeline, scenario: scenario === "recorded-multi-lap" ? undefined : scenario,
      trackCorridor: sources.trackCorridor?.(gameId, packets[0]?.trackId),
      sourceProfile: { gameId, captureKind: "recording", limitations: compactTimeline ? ["All packets evaluated. Timeline retains periodic snapshots, lap crossings, availability transitions, and event frames."] : [], retainedPrefix: true, nativeSessionInfo: false, sourceClockCaptured: true, segmentCount: 1 + packets.reduce((count, packet, i) => count + Number(i > 0 && packet.sessionUID !== packets[i - 1]?.sessionUID), 0), skippedMalformedFrames: 0, opponentSourceCapture: null } };
  }
  if (scenario === "recorded-multi-lap") throw new LiveEngineerReplaySourceError(`No recorded multi-lap preset for ${gameId}`, 400);
  if (sessionId === undefined) throw new LiveEngineerReplaySourceError("Session ID required for persisted replay", 400);
  const loaded = await sources.loadSession(gameId, sessionId);
  return { ...loaded, scenario, trackCorridor: loaded.trackCorridor ?? sources.trackCorridor?.(gameId, loaded.session.trackId) };
}

export class LiveEngineerReplaySourceError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 422;
  constructor(message: string, status: LiveEngineerReplaySourceError["status"]) {
    super(message);
    this.status = status;
  }
}

export function createLiveEngineerReplayRoutes(sources: LiveEngineerReplaySources) {
  return new Hono().get("/api/dev/live-engineer/session-replay", zValidator("query", Query), async (c) => {
    try {
      return c.json(runLiveEngineerSessionReplay(await replaySource(sources, c.req.valid("query"))));
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Unable to replay session" }, error instanceof LiveEngineerReplaySourceError ? error.status : 422);
    }
  }).get("/api/dev/live-engineer/session-replay-stream", zValidator("query", Query), async (c) => {
  const query = c.req.valid("query");
  const encoder = new TextEncoder();
  const write = (controller: ReadableStreamDefaultController<Uint8Array>, event: unknown) => {
    try { controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); } catch {}
  };
  const readable = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        write(controller, { type: "progress", phase: "loading", processed: 0, total: 0, message: "Loading captured lap…" });
        const source = await replaySource(sources, query);
        write(controller, { type: "progress", phase: "replaying", processed: 0, total: source.packets.length, message: `Building timeline from ${source.packets.length.toLocaleString()} frames…` });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        const replay = runLiveEngineerSessionReplay(source);
        write(controller, { type: "result", replay });
      } catch (error) {
        write(controller, { type: "error", message: error instanceof Error ? error.message : "Unable to replay session" });
      } finally {
        try { controller.close(); } catch {}
      }
    },
  });
  return new Response(readable, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache", "Transfer-Encoding": "chunked" } });
  });
}
