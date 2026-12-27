import { expect } from "bun:test";
import { z } from "zod";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import { BaselineResponseSchema, PitEstimatePageSchema, StintsResponseSchema } from "@raceiq/shared/racing/strategy/strategy-schemas";
import type { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { ingestNativeRun, type NativeLap, type NativeRun } from "../e2e/native-source";
import { apiRequest, eventually } from "./server";

const sessionList = z.array(z.object({ id: z.number().int(), carId: z.string() }));
const REBUILD_TIMEOUT_MS = 60_000;

export const measuredLap: NativeLap = { fuelUsed: 0.02, wear: [0.008, 0.01, 0.006, 0.004] };

/** Reads one game's strategy data from a running server and checks each reply against its contract. */
export function strategyApi({ apiURL }: Pick<IsolatedServer, "apiURL">, gameId: GameId = "fm-2023") {
  const headers = { "X-Game-Id": gameId };
  const send = (path: string, options: { method?: string; json?: unknown; timeoutMs?: number } = {}) => apiRequest(apiURL, path, { ...options, headers });
  const read = async (path: string, options?: Parameters<typeof send>[1]): Promise<unknown> => {
    const response = await send(path, options);
    expect(response.ok, response.text).toBe(true);
    return JSON.parse(response.text);
  };
  const sessions = async () => sessionList.parse(await read(`/api/sessions?gameId=${gameId}`)).sort((a, b) => a.id - b.id);
  const stints = async (id: number) => StintsResponseSchema.parse(await read(`/api/sessions/${id}/stints`)).stints;
  return {
    send, read, sessions, stints,
    /** The latest session, of one car when given; waits until it is saved. */
    async newestSession(carId?: number) {
      let newest: z.infer<typeof sessionList>[number] | undefined;
      await eventually(async () => {
        newest = (await sessions()).filter((session) => carId === undefined || session.carId === String(carId)).at(-1);
      }, () => expect(newest).toBeDefined());
      return newest!;
    },
    completedLaps: async (id: number) => (await stints(id)).reduce((sum, stint) => sum + stint.completedLaps, 0),
    estimates: async (id: number) => PitEstimatePageSchema.parse(await read(`/api/sessions/${id}/pit-estimates`)).estimates,
    baseline: async (id: number, stintId: string) =>
      BaselineResponseSchema.parse(await read(`/api/sessions/${id}/strategy-baseline?stintId=${encodeURIComponent(stintId)}`)).baseline,
    clearEstimates: (id: number, driverKey = "local-player") => read(`/api/sessions/${id}/pit-estimates`, { method: "DELETE", json: { driverKey } }),
    reprocess: (id: number) => send(`/api/sessions/${id}/reprocess`, { method: "POST", timeoutMs: REBUILD_TIMEOUT_MS }),
  };
}

export async function waitForCompletedLaps(api: ReturnType<typeof strategyApi>, sessionId: number, count: number): Promise<void> {
  await eventually(() => api.completedLaps(sessionId), (laps) => expect(laps).toBe(count));
}

export interface LiveMessage { type: string; sequence?: number; revision?: number; snapshot?: unknown; context?: { pit?: LivePitData | null }; observedAt?: { milliseconds: number } }

/** Every message a client receives while `run` is active. */
export async function withLiveMessages(apiURL: string, run: (messages: LiveMessage[]) => Promise<void>): Promise<void> {
  const messages: LiveMessage[] = [];
  const socket = new WebSocket(`${apiURL.replace("http:", "ws:")}/ws`);
  socket.addEventListener("message", ({ data }) => { if (typeof data === "string") messages.push(JSON.parse(data) as LiveMessage); });
  try {
    await new Promise<void>((accept, reject) => {
      socket.addEventListener("open", () => accept(), { once: true });
      socket.addEventListener("error", () => reject(new Error("WebSocket connection failed")), { once: true });
    });
    await run(messages);
  } finally {
    socket.close();
  }
}

export const livePits = (messages: readonly LiveMessage[]) => messages.flatMap(({ type, context }) => type === "telemetry-frame" && context?.pit ? [context.pit] : []);

/** Session time of the newest telemetry frame the server sent to its clients. */
export const processedMs = (messages: readonly LiveMessage[]) => messages.findLast(({ type }) => type === "telemetry-frame")?.observedAt?.milliseconds ?? null;

/** Keeps the car standing at one point while asynchronous storage results reach the next live frame. */
export async function holdPosition(run: Omit<NativeRun, "laps">, udpPort: number, pulses = 12): Promise<void> {
  for (let pulse = 0; pulse < pulses; pulse++) await ingestNativeRun({ ...run, timestampMs: (run.timestampMs ?? 1_000) + pulse * 250, laps: [] }, udpPort);
}
