import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import type { TelemetryVariableDefinition } from "@raceiq/shared/telemetry/catalog/contracts";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/query";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { channelIds, selectChannels } from "./lap-channels";
import { lapChannelReader } from "./lap-evidence";
import { resolveScopedLap } from "./lap-scope";

const lapId = z.number().int().positive().optional();
const fraction = z.number().min(0).max(1);

type Lap = NonNullable<Awaited<ReturnType<typeof getLapById>>>;
interface Total { sum: number; count: number; min: number; max: number }

const round = (value: number) => Number(value.toPrecision(4));

function measureChannels(lap: Lap, channels: readonly TelemetryVariableId[], range: { start: number; end: number } | undefined) {
  const reader = lapChannelReader(lap, channels);
  const totals: Total[][] = channels.map(() => []);
  let packets = 0;
  for (let index = 0; index < lap.telemetry.length; index++) {
    const { frame, fraction: at } = reader.read(index);
    if (range) {
      if (at === null) continue;
      if (range.start <= range.end ? at < range.start || at > range.end : at < range.start && at > range.end) continue;
    }
    packets++;
    for (const [channel, slot] of reader.slots.entries()) {
      const value = frame.readValue<unknown>(slot);
      const elements = Array.isArray(value) ? value : [value];
      for (const [element, raw] of elements.entries()) {
        const measured = typeof raw === "boolean" ? Number(raw) : raw;
        if (typeof measured !== "number" || !Number.isFinite(measured)) continue;
        const total = totals[channel]![element] ??= { sum: 0, count: 0, min: Infinity, max: -Infinity };
        total.sum += measured;
        total.count++;
        total.min = Math.min(total.min, measured);
        total.max = Math.max(total.max, measured);
      }
    }
  }
  return { packets, totals };
}

function summary(totals: readonly Total[], definition: TelemetryVariableDefinition) {
  if (!totals.some(Boolean)) return null;
  const pick = (read: (total: Total) => number) => {
    const values = Array.from(totals, (total) => total ? round(read(total)) : null);
    return definition.shape === "scalar" ? values[0]! : values;
  };
  const mean = pick((total) => total.sum / total.count);
  return definition.valueType === "boolean" ? { shareOfPacketsOn: mean } : { mean, min: pick((total) => total.min), max: pick((total) => total.max) };
}

function meanDifference(target: readonly Total[], reference: readonly Total[], definition: TelemetryVariableDefinition) {
  const values = Array.from(target, (total, element) => {
    const other = reference[element];
    return total && other ? round(total.sum / total.count - other.sum / other.count) : null;
  });
  return definition.shape === "scalar" ? values[0] ?? null : values;
}

async function loadLap(context: object | undefined, id: number | undefined) {
  const lap = await getLapById(resolveScopedLap(context, id));
  if (!lap?.telemetry.length || !lap.gameId) throw new Error("Recorded lap telemetry unavailable.");
  return lap;
}

export const compareChannelsTool = createTool({
  id: "compare-channels",
  description: "Mean, min and max of up to 12 channels from list_channels, over a track fraction range (start>end wraps) or the whole lap. With referenceLapId, also the same range of that lap and the difference in means (target minus reference). Useful for tyre and brake temperature, wheel slip, suspension, acceleration, DRS and fuel. Slip and acceleration are signed, so read min and max too. null means not measured. A difference is an observation, not proof of the time it cost.",
  inputSchema: z.object({
    lapId,
    referenceLapId: lapId,
    range: z.object({ start: fraction, end: fraction }).optional(),
    channels: channelIds.min(1),
  }),
  execute: async (input, ctx) => {
    const lap = await loadLap(ctx?.requestContext, input.lapId);
    const definitions = selectChannels(lap.gameId!, input.channels);
    const ids = definitions.map((definition) => definition.id);
    const target = measureChannels(lap, ids, input.range);
    let reference: ReturnType<typeof measureChannels> | undefined;
    if (input.referenceLapId !== undefined) {
      const referenceLap = await loadLap(ctx?.requestContext, input.referenceLapId);
      if (!lap.trackId || lap.trackId !== referenceLap.trackId || lap.gameId !== referenceLap.gameId) throw new Error("Paired laps must share game and track.");
      reference = measureChannels(referenceLap, ids, input.range);
    }
    if (!target.packets || reference?.packets === 0) return { available: false, reason: "No measured positions in this part of the lap" };
    return {
      available: true,
      lapId: lap.id,
      referenceLapId: input.referenceLapId,
      channels: definitions.map((definition, index) => {
        const link = definition.games[lap.gameId!];
        const limitations = [...definition.limitations, ...(link.kind === "unavailable" ? [] : link.limitations)];
        return {
          id: definition.id,
          unit: definition.canonicalUnit,
          order: definition.shape === "scalar" ? undefined : definition.ordering,
          target: summary(target.totals[index]!, definition),
          reference: reference && summary(reference.totals[index]!, definition),
          meanDifference: reference && meanDifference(target.totals[index]!, reference.totals[index]!, definition),
          limitations: limitations.length ? limitations : undefined,
        };
      }),
    };
  },
});
