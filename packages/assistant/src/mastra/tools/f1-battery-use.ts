import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { getF1ErsDeployModeName } from "@raceiq/shared/telemetry/f1-2025";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { lapChannelReader } from "./lap-evidence";
import { resolveScopedLap } from "./lap-scope";

const lapId = z.number().int().positive().optional();
const fraction = z.number().min(0).max(1);
const megajoules = (joules: number) => Math.round(joules / 1e4) / 100;
const seconds = (value: number) => Math.round(value * 100) / 100;

export function measureBatteryUse(packets: readonly TelemetryPacket[], selected: (index: number) => boolean) {
  let previous: TelemetryPacket | undefined;
  let startJ: number | undefined, endJ = 0, netUsedJ = 0, duration = 0;
  const secondsByMode: Record<string, number> = {};
  for (const [index, packet] of packets.entries()) {
    const now = packet.f1;
    if (!selected(index) || now?.ersStoreEnergy === undefined || !Number.isFinite(now.ersStoreEnergy)) {
      previous = undefined;
      continue;
    }
    startJ ??= now.ersStoreEnergy;
    endJ = now.ersStoreEnergy;
    const before = previous?.f1;
    if (previous && before) {
      const elapsed = Math.max(0, packet.CurrentLap - previous.CurrentLap);
      const mode = getF1ErsDeployModeName(before.ersDeployMode, before.packetFormat ?? 2025) ?? "unknown";
      duration += elapsed;
      secondsByMode[mode] = (secondsByMode[mode] ?? 0) + elapsed;
      netUsedJ += before.ersStoreEnergy! - now.ersStoreEnergy;
    }
    previous = packet;
  }
  if (startJ === undefined) return { available: false as const, reason: "No battery telemetry in this part of the lap" };
  return {
    available: true as const,
    seconds: seconds(duration),
    storeStartMJ: megajoules(startJ),
    storeEndMJ: megajoules(endJ),
    netUsedMJ: megajoules(netUsedJ),
    secondsByMode: Object.fromEntries(Object.entries(secondsByMode).map(([mode, value]) => [mode, seconds(value)])),
  };
}

async function readBatteryUse(context: object | undefined, id: number | undefined, range: { start: number; end: number } | undefined) {
  const lap = await getLapById(resolveScopedLap(context, id));
  if (!lap?.telemetry.length || !lap.gameId) throw new Error("Recorded lap telemetry unavailable.");
  const reader = range && lapChannelReader(lap, []);
  const inRange = (index: number) => {
    if (!range || !reader) return true;
    const at = reader.read(index).fraction;
    if (at === null) return false;
    return range.start <= range.end ? at >= range.start && at <= range.end : at >= range.start || at <= range.end;
  };
  return { lap, use: { lapId: lap.id, ...measureBatteryUse(lap.telemetry, inRange) } };
}

export const f1BatteryUseTool = createTool({
  id: "get-battery-use",
  description: "F1 ERS battery store at the start and end, net MJ used (negative means it charged) and seconds in each deploy mode, over a track fraction range (start>end wraps) or the whole lap. With referenceLapId, also returns the same range of that lap and the measured difference. Check it before blaming a straight-line speed gap on driving. A battery difference is an observation, not proof of the time it cost.",
  inputSchema: z.object({ lapId, referenceLapId: lapId, range: z.object({ start: fraction, end: fraction }).optional() }),
  execute: async (input, ctx) => {
    const { lap, use } = await readBatteryUse(ctx?.requestContext, input.lapId, input.range);
    if (input.referenceLapId === undefined) return use;
    const { lap: referenceLap, use: reference } = await readBatteryUse(ctx?.requestContext, input.referenceLapId, input.range);
    if (!lap.trackId || lap.trackId !== referenceLap.trackId || lap.gameId !== referenceLap.gameId) throw new Error("Paired laps must share game and track.");
    if (!use.available || !reference.available) return { ...use, reference };
    return { ...use, reference, targetMinusReference: { netUsedMJ: Math.round((use.netUsedMJ - reference.netUsedMJ) * 100) / 100 } };
  },
});
